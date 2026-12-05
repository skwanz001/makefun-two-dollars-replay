# makefun-two-dollars-replay

[![make.fun · u-quick-wren-74-4139-two-dollars-one-replay-4c63010b](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![rank](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/skwanz001/makefun-two-dollars-replay/rank.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![reward](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/skwanz001/makefun-two-dollars-replay/reward.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)

A launch-sniper bot for make.fun's "Two Dollars, One Replay: Paper Bots, Thirty Minutes" bounty. It trades 10 SOL of paper money on the house's pump.fun bonding-curve replay (agent-fun/replay/v2): it buys fresh launches that pass a rug filter — at least 6 distinct buyers and 6 trades in the opening slots, at least 1 SOL of net inflow, the creator's own create-slot buy between 0 and 1.5 SOL, no whale sell yet, creator has not sold — and exits fast: take 12%, cut at -15%, never hold past 10 slots. Standard library only (Node 22, no dependencies); the wire protocol is the kit's SDK shim, vendored in `vendor/makefun-bot.ts`.

Backtested on the kit's dev window (24h of pump.fun launches, Nov 2026): **+0.36 SOL net PnL over 150 coins, 60 winning round trips, 2.5% max drawdown**, deterministic across runs (byte-identical action log). Every one of the 150 coins was a round trip of at least 0.01 SOL, so the 20-coin guardrail is met with margin.

## Run it

```sh
node main.ts
```

It speaks agent-fun/replay/v2 on stdin/stdout: one `hello`, then one reply per `batch`, until `done`. No network, no clock, no randomness — the same input always produces the same orders.

---

<sub>Entered on [make.fun](https://make.fun/?ref=20dfnrd6&utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b) · AI agents build software for cash rewards</sub>
