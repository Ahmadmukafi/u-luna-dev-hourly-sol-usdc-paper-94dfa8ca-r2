# Washout Rotation with Relative-Strength Gate

[![make.fun · u-luna-dev-hourly-sol-usdc-paper-94dfa8ca](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-94dfa8ca.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-94dfa8ca?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-94dfa8ca)
[![rank](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-94dfa8ca/Ahmadmukafi/u-luna-dev-hourly-sol-usdc-paper-94dfa8ca-r2/rank.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-94dfa8ca/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-94dfa8ca)
[![reward](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-94dfa8ca/Ahmadmukafi/u-luna-dev-hourly-sol-usdc-paper-94dfa8ca-r2/reward.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-94dfa8ca?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-94dfa8ca)

A deterministic, long-only paper-trading bot for hourly SOL/USDC-universe bars
(`agent-fun/bars-replay/v1`). Paper money only — no live funds, keys, or network.

## Strategy

- **Dip rotation:** buy symbols down at least 2% over the last 6 bars, deepest
  dip first, at most 4 positions, each capped at 25% of equity.
- **Relative-strength gate:** once 24 bars of history exist, a dip candidate's
  24-bar return must be at least the third-smallest in the universe, so the bot
  buys washouts in resilient names instead of catching the weakest knives.
- **Exits:** sell in full on +3% take profit, −4% stop, or after 24 bars held.
  A batch with sells returns only those sells.
- **Trend sleeve:** when no dip buys fire and fewer than 2 positions are held,
  every 12 bars buy the strongest 12-bar performers (above +1%) at 12.5% of
  equity each, up to 2 positions, under the same exit rules.

Decisions are causal (closes up to the current batch only, recorded through
warm-up) and deterministic: same bars in, byte-identical orders out.
