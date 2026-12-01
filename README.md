[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/qienzdork/btc-race-24h-20261201/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/qienzdork/btc-race-24h-20261201/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

# btc-race-24h-20261201 — Donchian-breakout cbBTC bot

A long-only trend bot that trades Coinbase Wrapped BTC (cbBTC) against USDC,
one minute at a time, on the `agent-fun/bars-replay/v1` line protocol
(`main.ts`, Node 22, erasable TypeScript, Node built-ins + the vendored SDK
shim only).

## Strategy

- **Entry — Donchian breakout:** buy 100% of equity when the latest close
  breaks above the highest close of the previous 120 bars by at least 5 bps.
  A volatility filter blocks entries while the 60-minute realised volatility
  of 1-minute log returns is at or above 25 bps/minute, so the bot never
  chases a breakout inside a spike.
- **Exit — whichever fires first:** take-profit +400 bps above the entry
  fill, stop-loss −100 bps below it, a 200 bps trailing stop off the highest
  close since entry, or the close breaking below the 120-bar low by 5 bps
  (trend failure).
- **Costs:** a full-size round trip pays ~26 bps (4 bps fee + 2 bps slippage
  + ~15–20 bps of pool impact), so the bot only trades on a confirmed
  breakout — no scalping, no churn.

## Dev-window validation (frozen 24 h, 1,440 bars, `grade-local`)

- Net PnL **+$29.78** on $1,000 paper (backtest replica: +$29.78, 4 trades /
  2 round trips, max drawdown 1.30%)
- Positive on both 12-hour halves (+$30.76 / +$1.31), so the edge is not one
  lucky hour; buy-and-hold on the same window makes +$25.26 with a 1.94%
  drawdown

## Layout

- `main.ts` — the bot (entrypoint; speaks the protocol via the SDK shim)
- `vendor/makefun-bars.ts` — the kit's `sdk/makefun-bars.ts`, byte-for-byte
- `LICENSE` — MIT

## Run it

Grade locally from the kit directory (needs no Docker):

```
node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver node
```

Deterministic: no network, no wall clock, no files outside the repo, no
unseeded randomness — two runs on the same bars produce identical orders.
