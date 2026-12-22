# Nightdesk

A trading bot that runs day and night on real prices with fake money. It takes big risks on purpose, inside hard limits, and publishes every loss.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/growth-dark.png">
  <img src="docs/growth.png" alt="Backtest growth of one dollar since 2019 on a log scale. Nightdesk ends above Bitcoin with much smaller falls, and has gone sideways since 2024.">
</picture>

> [!IMPORTANT]
> This is a backtest, not a live record. It made 53% a year since 2019 but only 15% a year since 2022, and it lost money in 2022, 2025 and 2026. Read [the risk assessment](docs/risk.md) before you believe the big number.

## How it works

Every minute a timer on Cloudflare wakes the desk. It runs on a free plan, needs no computer at home and calls no AI model, so it uses no tokens.

```mermaid
flowchart LR
  T[Timer, every minute] --> D[Desk]
  P[Live prices from Alpaca] --> D
  D --> C[Crypto pod<br>trends, 24/7]
  D --> N[Nasdaq pod<br>day trades]
  C --> R[Risk manager]
  N --> R
  R --> O[Paper orders at Alpaca]
  D --> W[Public dashboard]
```

| Part | What it does | Status |
| --- | --- | --- |
| **Crypto pod** | Checks Bitcoin, Ether and Solana every hour against nine trends, from 5 to 360 days long. It buys when a price breaks to a new high and raises a stop behind it. Calm coins get bigger positions. | Tested, on |
| **Nasdaq pod** | Checks the Nasdaq-100 every half hour. When a move leaves the range that is normal for that time of day, it buys a fund that moves three times as much, up or down. It always sells before the close. | Built, off until tested on real prices |
| **Risk manager** | Sits between the pods and the broker. It can shrink or close positions, never grow them. | On |

The crypto rules follow Zarattini, Pagani and Barbon, *Catching Crypto Trends* (2025). The Nasdaq rules follow Zarattini, Aziz and Barbon, *Beat the Market* (2024).

## What the tests showed

Prices are real and hourly, from January 2019 to November 2026. Every trade pays Alpaca's 0.25% fee plus half the bid-ask spread.

| | Return a year | Since 2022 | Deepest fall | Sharpe ratio |
| --- | --- | --- | --- | --- |
| **Nightdesk as configured** | 53% | 15% | 39% | 1.35 |
| Hold Bitcoin | 42% | 5% | 77% | 0.88 |
| Same rules, three most traded coins of each month | 45% | 12% | 40% | 1.13 |
| Same rules, four times the position size | 58% | −2% | 66% | 1.12 |
| Machine learning on its own, since 2020 | 14% | −4% | 84% | 0.55 |
| Day trading Bitcoin and Ether | −78% | −81% | 100% | −4.98 |

- **More risk stops paying.** Four times the position size left the long-run return almost unchanged, turned the return since 2022 negative and deepened the worst fall to 66%.
- **Day trading crypto fails on fees alone.** The same strategy goes from +31% a year to −78% once each trade costs 0.27%.
- **Machine learning didn't earn its place.** Boosted trees retrained every six months had a small amount of real skill, and trading on it cost more than it made.
- **A drawdown brake wasn't worth its price.** Shrinking positions from a 20% fall gave up about 4 points of return a year to make the deepest fall about 2 points smaller.

All 30 versions are in [`site/data/trials`](site/data/trials), including the bad ones.

## Run it

You need Node 22.18 or later. The backtest needs no account.

```sh
npm install
npm test            # rules, risk limits and a full desk against a pretend exchange
npm run trials      # every version that was tried, on real prices
npm run backtest    # the desk as configured
```

To run your own desk, follow [the setup guide](docs/setup.md). It takes about ten minutes and costs nothing.

## Where things are

| Path | Contents |
| --- | --- |
| [`src/config.ts`](src/config.ts) | Every setting. The backtest and the live desk read the same file. |
| [`src/core`](src/core) | Trading rules, order planning, risk manager and statistics |
| [`src/live`](src/live) | The desk itself, the Alpaca client and the Cloudflare entry point |
| [`backtest`](backtest) | Simulator, price history and every version that was tried |
| [`site`](site) | The dashboard, in plain HTML, CSS and JavaScript |
| [`test`](test) | Tests, including crashes, refused orders, stale prices and restarts |

## Fair warning

Nightdesk can only reach Alpaca's paper-trading address, which is written into the code. Nothing here is investment advice. Market data belongs to Alpaca and Binance and isn't republished. [MIT licence](LICENSE).
