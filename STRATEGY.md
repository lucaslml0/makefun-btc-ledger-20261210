# Strategy — BTC Ledger bot

## Idea in one line

Ride confirmed uptrends in each asset's BTC ratio and get out fast when the
trend breaks — because the score is final BTC × (1 − worst drawdown), a
deep drawdown costs as much as a missed rally, so the bot is deliberately
slow to enter, quick to exit, and never lets one bad stretch compound.

## Signals (per asset, ETH / SOL / RAY)

All signals use the log of the close price quoted in BTC, so they are
scale-free across assets.

- **Trend:** a fast EMA (span 4 closes = 1 h) over a slow EMA (span 12
  closes = 3 h) of the log close.
- **Momentum:** the 3 h log return — log close now minus log close 12
  steps ago.

## Entry (flat only)

All of these must hold on a line:

1. At least 12 closes of history for the asset (warm-up).
2. Trend is up: fast EMA beats slow EMA by more than 0.001 in log terms.
3. Momentum is strong: the 3 h log return is above +1.8%.
4. No circuit breaker active, no sell cooldown running for this asset,
   and the step is not one of the last four (orders there can never fill).
5. Capital is available: the buy's spend plus what is already invested
   stays within total holdings, and the spend never exceeds the BTC
   balance minus buys still waiting to fill.

Size is a flat **50% of total holdings** per entry. Two entries can
therefore put the book fully invested; a third asset signalling at the
same time has to wait for a free slot, which is the exposure cap. There
is no pyramiding into a buy that has not filled yet.

Why the bar is high: in the practice window the three ratios spent most
of the 72 hours flat (±2%) and then surged 7–10% in the last 12 hours.
A low entry bar fires repeatedly in the flat stretch and each false
breakout pays the 0.3% fee twice plus the whipsaw. The +1.8% / 3 h bar
fires rarely in chop and reliably on a real breakout.

## Exit (holding)

A position is sold in full (100%) on the first of these that fires:

- **Trend reversal:** fast EMA falls below slow EMA.
- **Momentum gone:** the 3 h log return falls below −2%.
- **Trailing stop:** the close falls 5% below the highest close seen
  since the position filled.
- **Hard stop:** the close falls 6% below the fill price — this one
  fires even inside the minimum hold.
- **Circuit breaker:** see below.

Signal exits respect a 2-step minimum hold so a single noisy candle
cannot flip the bot straight back out of a fresh fill. After any sell
the asset is blocked from re-entering for 4 steps (1 h), to avoid
buy-sell churn on the same wiggle.

## Drawdown control — the circuit breaker

The score multiplies the final BTC by (1 − worst drawdown), so
protecting the equity peak is worth as much as gaining. The bot keeps a
running peak of its own equity (BTC balance + positions at latest
close). If equity falls more than **3% below its peak**, the breaker
trips: every held position is sold on its next line and no new entries
are taken for 12 steps. A position's own trailing stop (5%) and hard
stop (6%) are the first line of defence; the breaker is the second,
portfolio-wide one.

## Shadow ledger

The bot does not guess its balance. It keeps an exact BigInt mirror of
the harness ledger: fills happen at the next candle's open with the
0.3% fee, amounts are integers in pBTC, pending orders are tracked
until their fill. Sizing is computed from that mirror, so a buy is
never sized above the BTC the engine will actually have for it. The
mirror is deterministic — no clock, no network, no randomness — so two
runs on the same candles give identical decisions on every line.

## What it does not do

- No leverage, no shorting (the protocol has none), no use of high/low
  (they are information only; fills and marks use open/close).
- No trading in the last four steps: a buy decided there never fills.
- No position is ever held just to "have traded" — the one-trade
  minimum is met by real signals, and a window with no breakout would
  simply stay in BTC.

## Practice-window result (2026-12-01 → 2026-12-04, 288 steps)

Replayed with an exact local port of the harness ledger:

| | Score (BTC) | Final BTC | Worst drawdown | Trades |
|---|---|---|---|---|
| This bot | **1.0423** | 1.0647 | 2.10% | 5 |
| Hold (never trades) | 1.0000 | 1.0000 | 0.00% | 0 |

The bot sat out the flat first 60 hours (one small false breakout in
RAY, −0.13%), then bought ETH and SOL together on the breakout at step
231 and rode the surge to the end, selling ETH near the top at step
280 and holding SOL into the close. The result is not tuned to a
knife-edge: neighbouring entry bars (+1.6% to +2.2% 3 h momentum) and
wider/narrower trailing stops all land within 1.03–1.04, and the exit
rules barely matter on this window because the entries do the work.
