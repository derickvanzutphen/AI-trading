# Nightdesk

[![Test](https://github.com/derickvanzutphen/AI-trading/actions/workflows/test.yml/badge.svg)](https://github.com/derickvanzutphen/AI-trading/actions/workflows/test.yml)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE)

**An autonomous trading desk that runs day and night on real prices with fake money.** It takes big risks on purpose, inside hard limits, and publishes every trade and every loss.

### [Open the live dashboard →](https://nightdesk.derickdvz2.workers.dev)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/growth-dark.png">
  <img src="docs/growth.png" alt="Backtest growth of one dollar since 2019 on a log scale, for Nightdesk, holding the same coins and the S&P 500.">
</picture>

> [!IMPORTANT]
> The chart and the table below are a **backtest**, not money that was made. The live record started on 22 December 2026 and is still far too short to prove anything. It is on the dashboard.

## Results

| Backtest, 2019 to November 2026 | Return a year | Since 2022 | Deepest fall | Sharpe ratio |
| --- | --- | --- | --- | --- |
| **Nightdesk, the whole desk** | 80% | 34% | 35% | 1.70 |
| Its coin rules alone | 52% | 15% | 38% | 1.37 |
| Holding the same three coins | 44% | −7% | 88% | 0.87 |
| Holding Bitcoin | 42% | 5% | 77% | 0.88 |
| Holding the S&P 500 | 16% | 11% | 34% | 0.89 |

After costs: coins pay Alpaca's 0.25% fee plus half the bid-ask spread, and funds pay the spread that was really quoted. Most of the profit came from 2020 and 2021, and the edge has been smaller since 2022 (34% a year against 80%). Read [the risk assessment](docs/risk.md) before you believe the big number.

**It trades, it doesn't just hold.** In the backtest the coin rules left a coin completely about 49 times a year. Half of those trips ended within 2 days, and it owned no coins at all 13% of the time. Holding the same coins means a third in each, bought once.

## What is in here

- **One set of rules for past and present.** The backtest and the live desk read the same settings and share the same order planning and risk code.
- **A risk manager that can only make things smaller.** It checks every minute, with a daily loss limit, a hard stop and position limits.
- **Honest testing.** Ideas are written down with pass marks before they are tested: 23 so far, 3 kept. All 131 versions tried are counted against the result.
- **Built to fail safely.** Orders carry fixed ids so they can't be sent twice, stale prices are never traded on, and it can only reach Alpaca's paper-trading address.
- **Runs for free.** A Cloudflare Worker, a few kilobytes of state and a website in plain HTML, CSS and JavaScript.
- **An AI challenger.** A language model can be given a second paper account, with news, charts and short selling, behind the same kind of limits.

## How it works

Every minute a timer on Cloudflare wakes the desk. It runs on a free plan and needs no computer at home. Its rules are fixed, so it calls no AI model and uses no tokens.

```mermaid
flowchart LR
  T[Timer, every minute] --> D[Desk]
  P[Live prices from Alpaca] --> D
  D --> C[Crypto pod<br>trends, 24/7]
  D --> N[Day-trading pod<br>Nasdaq, US hours]
  D --> E[Night pod<br>Nasdaq, close to open]
  C --> R[Risk manager]
  N --> R
  E --> R
  R --> O[Paper orders at Alpaca]
  D --> W[Public dashboard]
```

| Part | What it does |
| --- | --- |
| **Crypto pod** | Checks Bitcoin, Ether and Solana every hour against nine trends, from 5 to 360 days long. It buys when a price breaks to a new high and raises a stop behind it. Calm coins get bigger positions. |
| **Day-trading pod** | Checks the Nasdaq-100 every half hour. When a move leaves the range that is normal for that time of day, it buys a fund that moves three times as much, up or down. It uses money that the coins leave idle, may borrow up to a third more for a few hours, and always sells before the close. |
| **Night pod** | Puts the money that is idle after the close into the same fund until the next morning, as long as the Nasdaq-100 is above its 200-day average. It borrows nothing, and holds less when the market is wild. |
| **Risk manager** | Sits between the pods and the broker. It can shrink or close positions, never grow them. |

The crypto rules follow Zarattini, Pagani and Barbon, *Catching Crypto Trends* (2025). The day-trading rules follow Zarattini, Aziz and Barbon, *Beat the Market* (2024). The nights follow Cooper, Cliff and Gulen, *Like Night and Day* (2008).

## Rules against AI

Would an AI do better than fixed rules? The past can't tell, because a language model has read about it. So the AI trader in [`src/ai`](src/ai) is built to race the rules live, with a fake account of its own. The dashboard shows the race once it is switched on.

The AI gets what a human trader has: live prices, charts, headlines, any large US stock, fund or coin, and the choice to bet on a fall. It decides by itself what to do and when to look again. Plain code stands between it and the broker. It checks every order against the limits, watches the stops every minute while the model sleeps, and keeps the model within a budget of about a dollar a month.

## What the tests showed

- **More sources of profit helped more than any tuning.** Twenty-three ideas were written down with pass marks and then tested, and three passed. Day trading the Nasdaq-100 hardly moves with crypto, so it raised the return since 2022 from 15% to 26% a year at the same risk. Owning the Nasdaq at night with idle money raised it to 34%. That idea had missed a mark in an earlier study, so its evidence is weaker. Letting day trades borrow for a few hours added a little.
- **News, short selling and machine learning lost money.** Following the news of the 500 most traded US companies lost 3% a year, and so did a model that owned the best 50 and bet against the worst 50. What they earned before costs was already negative.
- **Famous strategies failed.** Following the busiest stocks of the morning made 84% a year before costs and lost 54% after them. The rules of two popular open-source bots lost 19% and 85% a year, mostly to fees. Owning the 20 strongest of the 1,000 most traded US companies lost money, and choosing from more of them did worse.
- **Reacting faster made less.** Checking coins every minute instead of every hour cut the return of the same rules from 54% to 39% a year.
- **More risk stops paying.** Four times the position size left the long-run return of the crypto pod almost unchanged, turned its return since 2022 negative and deepened the worst fall to 66%.
- **Day trading coins fails on fees alone.** The same strategy goes from +31% a year to −78% once each trade costs 0.27%.
- **Machine learning didn't earn its place.** Boosted trees retrained every six months had a small amount of real skill, and trading on it cost more than it made.

The [first](docs/study.md), [second](docs/study-2.md) and [third study](docs/study-3.md) have the plans, the pass marks and every result, good and bad.

## Run it

You need Node 22.18 or later. Prices of US funds need a free Alpaca account, with its keys in `ALPACA_KEY_ID` and `ALPACA_SECRET_KEY`. The first run downloads ten years of them, which takes about half an hour.

```sh
npm install
npm test            # rules, risk limits and a full desk against a pretend exchange
npm run trials      # every version of the crypto rules
npm run study       # the first eleven ideas for improving them
npm run study-2     # six more, which give the desk more freedom
npm run study-3     # and six that a quant would add, such as news and short selling
npm run backtest    # the desk as configured
npm run rehearse    # both live desks on real prices for an hour, with pretend accounts
```

To run your own desk, follow [the setup guide](docs/setup.md). It takes about ten minutes and costs nothing.

## Where things are

| Path | Contents |
| --- | --- |
| [`src/config.ts`](src/config.ts) | Every setting. The backtest and the live desk read the same file. |
| [`src/core`](src/core) | Trading rules, order planning, risk manager and statistics |
| [`src/live`](src/live) | The desk itself, the Alpaca client and the Cloudflare entry point |
| [`src/ai`](src/ai) | The AI trader: its instructions, its tools and the limits on its orders |
| [`backtest`](backtest) | Simulator, price history, and every version and idea that was tried |
| [`site`](site) | The dashboard, in plain HTML, CSS and JavaScript |
| [`test`](test) | Tests, including crashes, refused orders, late prices and restarts |

## Fair warning

Nightdesk can only reach Alpaca's paper-trading address, which is written into the code. Nothing here is investment advice. Market data belongs to Alpaca and Binance and isn't republished. [MIT licence](LICENSE).
