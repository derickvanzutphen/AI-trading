# Risk assessment

Numbers are from the backtest of 27 December 2026, on real prices from January 2019 to November 2026. The dashboard shows the latest ones.

## How much risk is accepted

The desk looks for high returns and accepts that a year can end in a loss and that the account can fall by about 40% from its peak. It accepts that most of the account can be in the Nasdaq while US markets are closed. It does not accept borrowed money overnight, short selling, a loss without a limit, or any path to real money.

## Limits

The risk manager checks the account every minute.

| Limit | Level | What happens | How often in the backtest |
| --- | --- | --- | --- |
| Loss in one day | 8% | Sell everything, stay in cash until midnight UTC | 10 days in eight years |
| Fall from the peak | 50% | Sell everything and stay closed until a person restarts it | Never |
| One position | 70% of the account | The position is cut back at the next hourly check | |
| All positions | Together they may tie up 100% of the account. A day trade ties up 75 cents of each dollar, and the rest is borrowed until the close. | Everything is scaled down | |

The backtest checks these limits once an hour. It sees a day trade only when it ends, and a night only in the morning. The live desk checks once a minute. In a sudden crash it sells at the price it can get, so a day can end worse than −8%. The worst day in the backtest was −14.0%.

## What to expect

| | All years | Since 2022 |
| --- | --- | --- |
| Return a year | 80% | 34% |
| Chance of a losing year | 7% | 21% |
| Chance of a fall of 30% or more within a year | 19% | 27% |
| Chance of a fall of 50% or more within a year | 0.4% | 1.2% |

The chances come from 5,000 possible years, made by reshuffling blocks of about ten days so that losing streaks stay together.

One day in 20 loses 2.9% or more, and those days lose 4.5% on average. One day in 100 loses 5.4% or more. About 35% of months lose money.

## Main risks

| Risk | Why it matters | What limits it | What is left |
| --- | --- | --- | --- |
| **The edge is fading** | Most of the profit came before 2022. On the years since then, the chance that the edge is more than luck is only 33%. | Live results are public and compared with Bitcoin, the S&P 500 and quant funds | High |
| **A few days make the profit** | Without its ten best days in eight years, the desk made 60% a year instead of 80%. Missing one of them by being offline would hurt. | The desk checks every minute and tries again when something fails | High |
| **All coins fall together** | The desk's daily returns have a 0.62 correlation with Bitcoin's | Trends that turn down are sold, and coins are never bought with borrowed money | High |
| **Everyone knows the day trades** | The rules were published in 2024. In the three years since then they made 4% in 2024, 1% in 2025 and 19% in 2026. | They passed at real spreads, and still worked with orders ten minutes late | High |
| **A bad night can't be stopped** | Up to 70% of the account is in a fund that moves three times as fast as the Nasdaq, and it can't be sold before the opening bell. If the Nasdaq opened 10% lower, the account would lose up to 21%, far beyond the daily limit. The worst night in the backtest cost 5.8%. | The position shrinks when the market gets wilder, and there is none while the Nasdaq-100 is below its 200-day average | High |
| **The nights had a second chance** | They missed one of five marks in [the second study](study-2.md) and passed [the third](study-3.md) after that mark had changed, on the same years | The live record from 23 December 2026 on is the fresh test. If they have lost money by the summer of 2027, they go. | High |
| **A day trade moves three times as fast as the Nasdaq** | Alone, the day trades lost 4.4% on their worst day | The position is checked every half hour and the daily limit every minute, and the trade ends before the close | Medium |
| **Day trades borrow for a few hours** | With coins and a day trade together, positions can add up to about 120% of the account | Only funds are bought this way, and they are sold before the close. If that sale fails, the desk tries again every minute. | Low |
| **Picking winners afterwards** | Solana was chosen knowing that it survived. Trading the three most traded coins of each month instead made 45% a year, against 55% for the desk's own three. | Shown next to the headline number | Medium |
| **Too many attempts** | The best of many versions looks good by luck | All 131 versions are published and counted in the luck test, which gives 98% | Medium |
| **Real fills are worse than paper fills** | Alpaca's paper account ignores the size of an order | Only coins with a spread under 0.12%. The site shows what each trade really cost. | Medium |
| **Money isn't free in time** | Alpaca only sells coins for settled money, and money from a fund settles on the next trading day. A coin that breaks out at night may have to wait. | The backtest follows the same rule, and coins get their money first whenever some is free | Low |
| **The desk sees one exchange, not the whole market** | Alpaca's free feed shows today's fund prices on IEX only | Tested on those prices since 2020: the day trades made 10.4% a year, against 10.7% with every exchange | Low |
| **Stale or missing prices** | A decision on an old price is a random trade | No trade when a price is over ten minutes old | Low |
| **A crash in the middle of an order** | An order could be sent twice | Each order has a fixed id that the broker accepts only once | Low |
| **Cloudflare or Alpaca is down** | Stops can't run while the desk is offline | The dashboard warns after five minutes without a check | Medium |

## The AI trader

A language model trades a second paper account. It never touches the money of the rules, and it doesn't count in any number above. There is no backtest of it, because a model may remember the past instead of working it out.

| What could go wrong | What stops it |
| --- | --- |
| It bets everything on one idea | One position is at most 35% of its account, and all of them together, long and short, at most 100%. An order that asks for more is cut. |
| It holds on to a loser | Every position has a stop, 8% if the model doesn't choose one. Plain code checks it every minute, also when the model is asleep or broken. |
| It has a terrible day | At −8% in a day everything is closed until midnight UTC. At −50% from the peak the account closes for good. |
| It trades something that can't be sold again | Only stocks above $5 with $50 million of trades a day, and nothing with a spread above 0.5% |
| A headline tells it what to do | It is told to read headlines as information only. If one fools it anyway, the limits above still hold, and it has no tool that reaches anything except its own paper account. |
| It makes up a ticker or a number | Every order is checked against Alpaca's list and the live price, and the model gets the reason when something is refused |
| It costs too much | Its budget is fixed. When the money for the day is spent, it waits. |
| It writes something it shouldn't | Links, amounts and prices are removed before its words reach the website |

## When to stop or change it

- Close the crypto pod if, after a year of live trading, it trails simply holding Bitcoin and has also had a deeper fall.
- Close the day-trading pod if it has lost money after a year of live trading.
- Close the night pod if it has lost money by the summer of 2027.
- Close the AI trader if it trails the rules after six months, or at once if it finds a way around a limit.
- Rewrite the rules only with a dated change to `src/config.ts`, so that the live record before and after can be told apart. The website lists every change with its reason. The last one was on 23 December 2026, the desk's second day, when idle money started to own the Nasdaq at night.
