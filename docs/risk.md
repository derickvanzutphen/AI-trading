# Risk assessment

Numbers are from the backtest of 22 December 2026, on real hourly prices from January 2019 to November 2026. The dashboard shows the latest ones.

## How much risk is accepted

The desk looks for high returns and accepts that a year can end in a loss and that the account can fall by about 40% from its peak. It does not accept borrowing, short selling, a loss without a limit, or any path to real money.

## Limits

The risk manager checks the account every minute.

| Limit | Level | What happens | How often in the backtest |
| --- | --- | --- | --- |
| Loss in one day | 8% | Sell everything, stay in cash until midnight UTC | 11 days in eight years |
| Fall from the peak | 50% | Sell everything and stay closed until a person restarts it | Never |
| One position | 70% of the account | The position is cut back at the next hourly check | |
| All positions | 100% of the account | Everything is scaled down | |

The backtest checks limits once an hour, and the live desk once a minute. In a sudden crash the desk sells at the price it can get, so a day can end worse than −8%.

## What to expect

| | All years | Since 2022 |
| --- | --- | --- |
| Return a year | 53% | 15% |
| Chance of a losing year | 15% | 37% |
| Chance of a fall of 30% or more within a year | 23% | 33% |
| Chance of a fall of 50% or more within a year | 0.5% | 1.5% |

The chances come from 5,000 possible years, made by reshuffling blocks of about ten days so that losing streaks stay together.

One day in 20 loses 2.6% or more, and those days lose 4.4% on average. One day in 100 loses 5.3% or more.

## Main risks

| Risk | Why it matters | What limits it | What is left |
| --- | --- | --- | --- |
| **The edge is fading** | Most of the profit came before 2022. On the years since then, the chance that the edge is more than luck is only 22%. | Live results are public and compared with Bitcoin, the S&P 500 and quant funds | High |
| **All coins fall together** | The desk's daily returns have a 0.68 correlation with Bitcoin's | Trends that turn down are sold, and there is no borrowing | High |
| **Picking winners afterwards** | Solana was chosen knowing that it survived. The three most traded coins of each month, chosen without that knowledge, made 45% a year. | Shown next to the headline number | Medium |
| **Too many attempts** | The best of many versions looks good by luck | All 30 versions are published and counted in the luck test, which gives 96% | Medium |
| **Real fills are worse than paper fills** | Alpaca's paper account ignores the size of an order | Only coins with a spread under 0.12%. Results are also tested at up to 1% per trade. | Medium |
| **Stale or missing prices** | A decision on an old price is a random trade | No trade when a price is over ten minutes old | Low |
| **A crash in the middle of an order** | An order could be sent twice | Each order has a fixed id that the broker accepts only once | Low |
| **Cloudflare or Alpaca is down** | Stops can't run while the desk is offline | The dashboard warns after five minutes without a check | Medium |

## When to stop or change it

Close the crypto pod if, after a year of live trading, it trails simply holding Bitcoin and has also had a deeper fall. Rewrite the rules only with a dated change to `src/config.ts`, so that the live record before and after can be told apart.
