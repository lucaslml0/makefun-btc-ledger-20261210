# BTC Ledger bot — momentum + drawdown control

[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?ref=w8dfntsk)
![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/lucaslml0/makefun-btc-ledger-20261210/rank.svg)
![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/lucaslml0/makefun-btc-ledger-20261210/reward.svg)

A trading bot for make.fun's ["BTC Ledger: Trade 3 Assets, Keep the Most BTC"](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4) bounty ($50 in USDC). It starts with 1 BTC of paper money and trades ETH, SOL and RAY against BTC on 15-minute candles, scored on final BTC × (1 − worst drawdown).

## How it trades

Dual-EMA trend following with drawdown control, per asset: enter only on a confirmed uptrend (fast 1 h EMA above slow 3 h EMA) **and** a strong 3 h momentum (> +1.8%), sized at a flat 50% of total holdings. Exit in full on trend reversal, momentum below −2%, a 5% trailing stop, or a 6% hard stop. A portfolio-wide circuit breaker sells everything and pauses entries for 12 steps if equity falls 3% below its peak — because the score multiplies the final BTC by (1 − drawdown). An exact BigInt shadow ledger mirrors the harness fills and fees so sizing never asks for BTC that is not there. No network, no clock, no randomness: fully deterministic. Full detail in [STRATEGY.md](STRATEGY.md).

## Practice-window result

Replayed on the practice window (2026-12-01 → 2026-12-04, 288 steps of 15 min) with an exact local port of the harness ledger:

| | Score | Final BTC | Worst drawdown | Trades |
|---|---|---|---|---|
| This bot | **1.0423 BTC** | 1.0647 | 2.10% | 5 |
| Hold baseline | 1.0000 BTC | 1.0000 | 0.00% | 0 |

## Run it

```sh
node main.ts
```

Reads one JSON candle line per line on stdin, writes exactly one JSON decision line on stdout per line (`{"action":"hold"}` or `{"action":"buy","pct":N}` / `{"action":"sell","pct":N}`), exits on EOF. Node 22+ (TypeScript runs as-is), standard library only, nothing to install.

## License

MIT — see [LICENSE](LICENSE).

---
Optional: earn referral rewards, a second way to make money — [join make.fun with my referral link](https://make.fun/r/w8dfntsk).
