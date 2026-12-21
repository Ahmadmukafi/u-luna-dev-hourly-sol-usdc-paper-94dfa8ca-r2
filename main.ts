// Washout Rotation with Relative-Strength Gate
//
// Paper-trading strategy for hourly bars (long only, deterministic, causal):
//
// - Dip rotation: buy symbols that have fallen at least 2% over the last
//   6 bars, deepest dip first, holding at most 4 positions at once. Each
//   buy is capped at 25% of equity and at an even split of available cash.
// - Relative-strength gate: once 24 bars of history exist, a dip candidate
//   must not be among the weakest symbols on a 24-bar return basis — its
//   24-bar return has to be at least the third-smallest in the universe.
//   This avoids catching falling knives in the most damaged names while
//   still buying washouts in relatively resilient ones.
// - Exits: every held position is sold in full on a +2.5% take profit, a
//   -6% stop, or after 24 bars held, whichever comes first. A batch with
//   sells returns only those sells, so proceeds land before any new buy.
// - Trend sleeve: when no dip buys fire and fewer than 2 positions are
//   held, every 12 bars the bot buys the strongest 12-bar performers
//   (return above +1%) at 12.5% of equity each, up to 2 positions, under
//   the same exit rules. This keeps some exposure in a rising tape where
//   washouts are rare.
//
// Closes are recorded during warm-up, but no orders are sent then. All
// decisions use only closes up to and including the current batch.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const DIP_LOOKBACK = 6;
const DIP_THRESHOLD = -0.02;
const RS_LOOKBACK = 24;
const MAX_POSITIONS = 4;
const TAKE_PROFIT = 0.025;
const STOP_LOSS = -0.06;
const MAX_HOLD_BARS = 24;
const TREND_LOOKBACK = 12;
const TREND_THRESHOLD = 0.01;
const TREND_MAX_POSITIONS = 2;
const MAX_SLIPPAGE_BPS = 10_000;

/** Latest close per symbol per batch seq (null before its first bar). */
const history = new Map<string, (bigint | null)[]>();
/** Batch seq at which each held position's buy was decided. */
const entrySeq = new Map<string, number>();

/** Return of `symbol` over the last `lookback` bars ending at `seq`, or null. */
function ret(symbol: string, seq: number, lookback: number): number | null {
  if (seq < lookback) return null;
  const closes = history.get(symbol);
  if (closes === undefined) return null;
  const now = closes[seq];
  const then = closes[seq - lookback];
  // A zero close on either side is a data hole, not a -100% return: treat as missing.
  if (now === null || now === undefined || then === null || then === undefined || now === 0n || then === 0n) return null;
  return Number((now * 1_000_000n) / then) / 1_000_000 - 1;
}

function minNotional(state: BarsState): bigint {
  return BigInt(state.hello.fees.min_notional_quote_units);
}

/** Buy orders for `symbols`, each `notional` quote units, skipping dust. */
function buys(state: BarsState, seq: number, symbols: string[], notional: bigint): OrderInput[] {
  if (symbols.length === 0 || notional < minNotional(state)) return [];
  const orders: OrderInput[] = symbols.map((symbol) => ({
    side: 'buy',
    symbol,
    notional_quote_units: notional,
    max_slippage_bps: MAX_SLIPPAGE_BPS,
  }));
  for (const symbol of symbols) entrySeq.set(symbol, seq);
  return orders;
}

await runBars({
  onBatch(state, batch) {
    const seq = batch.seq;
    for (const { symbol } of state.hello.symbols) {
      const closes = history.get(symbol) ?? [];
      closes[seq] = state.close(symbol);
      history.set(symbol, closes);
    }
    if (state.warmingUp) return [];

    // Exits first: take profit, stop loss, or maximum holding period.
    const sells: OrderInput[] = [];
    for (const [symbol, position] of state.positions) {
      if (!entrySeq.has(symbol)) entrySeq.set(symbol, seq);
      const heldBars = seq - entrySeq.get(symbol)!;
      let pnlRatio = 0;
      if (position.cost > 0n) {
        const value = state.value(symbol, position.qty);
        pnlRatio = Number((value * 1_000_000n) / position.cost) / 1_000_000 - 1;
      }
      if (pnlRatio >= TAKE_PROFIT || pnlRatio <= STOP_LOSS || heldBars >= MAX_HOLD_BARS) {
        sells.push({ side: 'sell', symbol, qty: position.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
    }
    if (sells.length > 0) {
      for (const order of sells) entrySeq.delete(order.symbol);
      return sells;
    }

    // Dip entries with the relative-strength gate.
    if (seq >= DIP_LOOKBACK && state.positions.size < MAX_POSITIONS) {
      let rsFloor: number | null = null;
      if (seq >= RS_LOOKBACK) {
        const ret24s: number[] = [];
        for (const { symbol } of state.hello.symbols) {
          const r = ret(symbol, seq, RS_LOOKBACK);
          if (r !== null) ret24s.push(r);
        }
        if (ret24s.length >= 3) {
          ret24s.sort((a, b) => a - b);
          rsFloor = ret24s[2]!;
        }
      }
      const candidates: { symbol: string; dip: number }[] = [];
      for (const { symbol } of state.hello.symbols) {
        if (state.positions.has(symbol)) continue;
        const dip = ret(symbol, seq, DIP_LOOKBACK);
        if (dip === null || dip > DIP_THRESHOLD) continue;
        if (rsFloor !== null) {
          const r24 = ret(symbol, seq, RS_LOOKBACK);
          if (r24 === null || r24 < rsFloor) continue;
        }
        candidates.push({ symbol, dip });
      }
      candidates.sort((a, b) => (a.dip !== b.dip ? a.dip - b.dip : a.symbol < b.symbol ? -1 : 1));
      const slots = MAX_POSITIONS - state.positions.size;
      const chosen = candidates.slice(0, slots).map((c) => c.symbol);
      if (chosen.length > 0) {
        const byWeight = state.equity / 4n;
        const byCash = state.cash / BigInt(chosen.length);
        const notional = byWeight < byCash ? byWeight : byCash;
        const orders = buys(state, seq, chosen, notional);
        if (orders.length > 0) return orders;
      }
    }

    // Trend sleeve: only when no dip buy fired and the book is light.
    if (state.positions.size < TREND_MAX_POSITIONS && seq >= TREND_LOOKBACK && seq % TREND_LOOKBACK === 0) {
      const ranked: { symbol: string; trend: number }[] = [];
      for (const { symbol } of state.hello.symbols) {
        if (state.positions.has(symbol)) continue;
        const trend = ret(symbol, seq, TREND_LOOKBACK);
        if (trend !== null && trend > TREND_THRESHOLD) ranked.push({ symbol, trend });
      }
      ranked.sort((a, b) => (a.trend !== b.trend ? b.trend - a.trend : a.symbol < b.symbol ? -1 : 1));
      const slots = TREND_MAX_POSITIONS - state.positions.size;
      const chosen = ranked.slice(0, slots).map((c) => c.symbol);
      if (chosen.length > 0) {
        const byWeight = state.equity / 8n;
        const byCash = state.cash / BigInt(chosen.length);
        const notional = byWeight < byCash ? byWeight : byCash;
        return buys(state, seq, chosen, notional);
      }
    }

    return [];
  },
});
