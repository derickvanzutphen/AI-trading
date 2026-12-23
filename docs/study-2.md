# Second study: more freedom

This plan was committed before any test in it had run. Results are added below it, and the git history shows which came first.

## Question

The desk is kept on a short lead. It looks at coins once an hour, never borrows, never bets against a single company and never reads the news. Would it make more money if it could do everything that a trader with the same account can do?

## Ideas

The numbers continue from the [first study](study.md). As before, each idea uses the settings its authors published.

| | Idea | Rule | Source |
| --- | --- | --- | --- |
| 12 | React at once | The crypto rules, checked every minute instead of every hour. Also every 5 and every 15 minutes | This repository |
| 13 | Copy the popular open-source bots | A grid, and a trailing stop. Details below | [OctoBot](https://github.com/Drakkar-Software/OctoBot), [binance-trading-bot](https://github.com/chrisleekr/binance-trading-bot) |
| 14 | Day trade the busiest stocks, up and down | Each morning, the 20 US companies with the most unusual volume. Follow their first five minutes | [Zarattini, Barbon and Aziz, 2024](https://alexandria.unisg.ch/handle/20.500.14171/122125) |
| 15 | Get paid for other people's fear | Bet against VIX futures while they cost more than they should, and on them when fear is real | [Zarattini, Mele and Aziz, 2025](https://concretumgroup.com/the-volatility-edge-a-dual-approach-for-vix-etns-trading/) |
| 16 | Own the Nasdaq at night | Hold TQQQ from 15:55 to 09:35 while QQQ is above its 200-day average | Cooper, Cliff and Gulen, 2008 |
| 17 | Borrow for a few hours | Day trades may use $1.33 for every idle dollar. That is Alpaca's limit for funds that move three times as much, and there is no interest on money returned the same day | [Alpaca's margin rules](https://docs.alpaca.markets/us/docs/margin-and-short-selling) |
| 18 | Let an AI trade the news | A language model with live news decides by itself | This repository |

### Details

**13, the grid.** Orders sit 1% apart, from 20% under to 20% over a middle price. Every time the price falls to the next line it buys an equal part, and every time it rises to the next line it sells one. When the price leaves the grid, the grid moves along, as OctoBot's does. Limit orders pay Alpaca's lower fee of 0.15%.

**13, the trailing stop.** The starting settings of binance-trading-bot: buy at once, sell 3% under the price paid, and after a gain of 5% sell when the price falls 2% from its high. Wait an hour after a loss.

**14, the busiest stocks.** A company takes part if it opens above $5, trades at least a million shares a day over 14 days, and moves more than $0.50 on an average day. Volume in the first five minutes is compared with the same five minutes of the last 14 days. The 20 highest take part, if they are over 100%. If the first five minutes went up, a buy order waits at their high. If they went down, a short sale waits at their low. The stop is 10% of the average daily range away, and everything is closed at the end of the day. Each stock gets a twentieth of the money, sized to lose 1% of that at the stop, with at most four times the account in total. Three versions show what the live price feed is worth:

- **The whole market, live.** This needs Alpaca's feed of $99 a month.
- **One exchange, live.** Volume and prices of the first five minutes come from IEX, which is free.
- **The whole market, 15 minutes late.** This is free too. Orders go out at 09:51 instead of 09:35.

**15, fear.** Each morning at 09:45, on the closing values of the day before. The premium is the VIX less the volatility of the S&P 500 over the last 10 days. While the VIX is under its three-month version, bet against VIX futures with a share of the account equal to the VIX in percent, or half of that if the premium is negative. If the VIX is above its three-month version and the premium is negative, bet on VIX futures instead. Otherwise hold nothing.

## How an idea is judged

Prices, periods and the delay of one minute are the same as in the first study.

- **Ideas 13 to 16** need the same five marks: a profit after costs in both periods, a Sharpe ratio of at least 0.5, a profit at double costs, at least half the Sharpe ratio when the main setting is a quarter smaller or larger, and a better Sharpe ratio for the desk in both periods.
- **Ideas 12 and 17** change something the desk already does. They must raise its return in both periods without lowering its Sharpe ratio in either.
- **Real spreads.** Ideas 14 to 16 are charged half the spread that was quoted at the time, plus 0.01%. For idea 14 it is measured in the minutes in which a sample of its trades happened.
- **Free prices.** Idea 14 can join on free data only if one of its two free versions passes by itself.
- **Idea 18 can't be tested on the past.** A language model has read about those years, so it may remember what happened instead of working it out. [One test](https://arxiv.org/abs/2510.07920) found that the profits of such traders fell by half or more once the model's memory ended. It can only trade live, with fake money of its own, next to the rules.

Ideas that pass get the same risk as the other sources of profit, and the total is set so that the desk swings as much as it does today. If that desk doesn't beat the current one in both periods, nothing changes. Every version counts in the luck test.

## Known beforehand

- The crypto results are known for all years. Checking once a day made 50% a year, and once an hour 55%.
- A [replication of the opening range rules on five stock indices](https://www.mql5.com/en/blogs/post/776235) found the published profit before costs, and nothing after them. [A version of idea 14 on QuantConnect](https://www.quantconnect.com/research/18444/opening-range-breakout-for-stocks-in-play/p1) did well in 2016 before costs. Idea 14 was published in February 2024, so the years since then are the fairest test.
- US stocks have earned [almost all of their return at night](https://www.advisorperspectives.com/articles/2025/03/11/working-night-shift-still) for 30 years. Two funds that bought every evening and sold every morning closed after about a year.
- On 5 February 2018, funds that bet against VIX futures lost about 90% in one evening. The first study left idea 15 out for that reason. This one includes that evening, and the size of the bet decides whether the desk survives it.
- In [the best-known live contest](https://www.traderank.ai/alpha-arena-leaderboard) of AI traders with real money, four of six models lost more than 40% in 17 days. In the next one, [6 of 32 accounts made a profit](https://www.business-standard.com/markets/news/ai-bots-auditioning-for-wall-street-trading-are-mostly-losing-money-126050701793_1.html).

## Left out on purpose

- **Options.** Alpaca's prices for them start in February 2024. That is too short to judge two periods.
- **Futures and funding rates.** Alpaca doesn't offer them.
- **Trading in fractions of a second.** That takes servers next to the exchange, not a better idea.

# Results

**One idea of the six joined the desk: borrowing for a few hours.** Tested on 22 and 23 December 2026. Returns are per year.

| | Idea | To 2022 | Since 2023 | Sharpe ratio | Marks | Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| 12 | React at once | −25.7 points | −5.6 points | | ✗ ✗ | Worse |
| 13 | OctoBot's grid | −30.3% | −5.5% | −0.35 | ✗ ✗ ✗ ✗ ✗ | Dropped |
| 13 | binance-trading-bot's trailing stop | −92.5% | −69.7% | −2.19 | ✗ ✗ ✗ ✗ ✗ | Dropped |
| 14 | Day trade the busiest stocks | −39.2% | −72.6% | −4.92 | ✗ ✗ ✗ ✗ ✗ | Dropped |
| 15 | Get paid for other people's fear | 12.8% | 2.8% | 0.57 | ✓ ✓ ✓ ✓ ✗ | Dropped |
| 16 | Own the Nasdaq at night | 22.5% | 21.0% | 1.16 | ✓ ✓ ✓ ✓ ✗ | Dropped |
| 17 | Borrow for a few hours | +2.3 points | +1.3 points | | ✓ ✓ | **Joined the desk** |
| 18 | Let an AI trade the news | | | | | Races the rules live |

**12. Reacting faster made less.** With the same three coins and rules, checking every hour made 53.7% a year, every 15 minutes 40.8%, every 5 minutes 41.0% and every minute 39.4%. The deepest fall grew from 38% to 47%. The faster desk makes more trades, and many of them follow a jump that is gone an hour later.

**13. The popular bots lose to fees.** The grid made 127,492 trades in eight years. Without costs it would have made 2.6% a year, and with them it lost 19.0% a year. The trailing stop made 15,271 trades and turned 2.1% a year without costs into a loss of 85.1%. Both have settings that a user can change, and both projects warn that profit isn't guaranteed. These are their rules with their own starting settings.

**14. The busiest stocks are a great idea until the bill comes.** Before costs this made 84% a year, so the published result is no accident. But these stocks are at their wildest just after the opening bell, and half the spread that was quoted then was between 0.05% and 0.32%. A trade moves about 0.2% the right way on average and costs more than that to open and close. With 16 trades a day and borrowed money, the profit turns into a loss of 54% a year. It loses 20% a year without borrowing. Prices for $99 a month don't save it either: since August 2020 it lost 66% a year on them, and 74% on the free ones.

**15. Fear pays, but not enough.** Betting against VIX futures made 9.1% a year at the spreads that were quoted. The small bets survived the evening of 5 February 2018 with a loss of 1.7%, but one day in March 2020 cost 23%, and the deepest fall was 40%. Since the start of 2024 it has lost money. It would have lowered the desk's Sharpe ratio in both periods, from 2.05 to 1.81 and from 1.01 to 0.97.

**16. The night is real, but it missed a mark.** Owning TQQQ only at night made 21.8% a year at the spreads that were quoted, with a deepest fall of 22%. It hardly moves with crypto (0.12). Adding it would have raised the desk's Sharpe ratio since 2023 from 1.01 to 1.26, but it would have lowered the one to 2022 from 2.05 to 2.02. The fifth mark asks for both, so it stays out. It lost money in 2022 and 2026. It will be tested again in the summer of 2027, on prices that nobody has seen yet.

**17. Borrowing for a few hours helps a little.** The day trades are often larger than the money that the coins leave idle. With $1.33 for each idle dollar the desk made 67.0% a year instead of 65.3%, with the same deepest fall of 38%.
