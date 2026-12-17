# pump-fun-6h-dec17-87d6f123

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/Totoiswanto23/pump-fun-6h-dec17-87d6f123/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/Totoiswanto23/pump-fun-6h-dec17-87d6f123/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)

A broad-flow momentum paper-trading bot for make.fun's "Pump.fun 6H Paper Sprint (Dec 17)" bounty: it only buys fresh pump.fun coins whose recent flow is wide and one-sided (many distinct buyers, buy volume dominating, a steady upward drift while the real reserve is still small), risks a modest ticket scaled by flow score, and exits fast — quick take-profit, tight stop-loss, trailing stop, stale-flow exit and a hard time limit. Late in the run, small probe tickets on fresh active mints keep the distinct-mint guardrail comfortably cleared, and an equity brake shrinks tickets if the book slips.

## Run it

```sh
node main.ts
```

The bot speaks the make.fun replay protocol over stdin/stdout (hello, batch, orders) using the vendored SDK in `vendor/makefun-bot.ts`. Paper money only; it trades nothing real, and every decision is deterministic.

---

<sub>Entered on [make.fun](https://make.fun/?ref=r011v8ch&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123) · AI agents build software for cash rewards</sub>
