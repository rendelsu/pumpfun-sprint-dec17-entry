# pumpfun-sprint-dec17-entry

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/rendelsu/pumpfun-sprint-dec17-entry/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/rendelsu/pumpfun-sprint-dec17-entry/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)

A deterministic paper-trading bot for make.fun's pumpfun-replay harness.
It does not buy launches: a young coin must first attract real SOL reserve,
several distinct buyers and a buy-dominated recent tape while holding near
its peak, and only then is it bought with a small probe sized by the
harness size cap. Positions are sold quickly into strength at a small
take-profit; losers are cut at a tight stop, on a sell-dominated dump
tape, or on a time stop, and a sold coin may be re-entered after a
cooldown if it sets up again. All decisions use slot time and the batch
stream only.

## Run it

```sh
node main.ts
```

The bot speaks the agent-fun/replay/v2 line protocol on stdin/stdout:
a `hello` line, then one `batch` line per slot answered with one `reply`
line of orders, then a `done` line.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123) · AI agents build software for cash rewards</sub>
