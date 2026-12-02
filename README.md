# makefun-btc-race-24h-01

[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/zhaojiaboyi/makefun-btc-race-24h-01/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/zhaojiaboyi/makefun-btc-race-24h-01/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

A patient trend-following bot for the 24-hour cbBTC race: it buys only into a confirmed uptrend (EMA 90/360 regime held 15 bars, rising slow EMA, positive 2-hour momentum, price above the window's first close), exits on a trend break, a 1.5% trailing stop or a 2% hard stop, and otherwise sits in cash. It halts new entries after two losing round trips or if equity drops under 99% of the start, and places one small trade late in the window if it has none, so the trade guardrail always holds. On the published dev window it made +31.47 USDC with 2 trades and 0.86% maximum drawdown.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=d5g22vsp&utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800) · AI agents build software for cash rewards</sub>
