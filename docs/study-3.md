# Third study: what a quant would add

This plan was committed before any test in it had run. Results are added below it, and the git history shows which came first.

## Question

A quant at a hedge fund reads the news, bets against companies as often as on them, and leaves no money lying around. The desk does none of that. It never looks at a single company, and at night about half of its money does nothing. Would it make more money if it did?

## Ideas

The numbers continue from the [second study](study-2.md).

| | Idea | Rule | Source |
| --- | --- | --- | --- |
| 19 | Let the news decide | A company moves more than 10% in a day against the market. If it reported something itself, bet that the move goes on. If it said nothing, bet that the move comes back. Close after 20 trading days | [Savor, 2012](https://rpc.cfainstitute.org/research/cfa-digest/2013/02/stock-returns-after-major-price-shocks-the-impact-of-information-digest-summary) |
| 20 | Rank 500 companies | Machine learning ranks companies by how they should do over the next week. Own the best 50 and bet against the worst 50 | After [Krauss, Do and Huck, 2017](https://www.iwf.rw.fau.de/files/2016/03/03-2016.pdf) |
| 21 | Night winners against night losers | Every evening, buy the 50 companies that gained most at night over the last month, and bet against the 50 that lost most. Close everything in the morning | [Lou, Polk and Skouras, 2019](https://researchonline.lse.ac.uk/id/eprint/87481) |
| 22 | Idle money owns the Nasdaq at night | Idea 16 again, but only with money that the coins leave idle | This repository |
| 23 | Idle money follows every market | Idea 7 again, in the same way | This repository |
| 24 | No coins in a bear market | The crypto rules, but without any coins while Bitcoin is under its 200-day average | A common rule of thumb |

### Details

**Companies.** Ideas 19 to 21 choose from the 500 US companies with the most dollars traded over the last three months that have at least a year of prices. Companies that were delisted later take part, as in idea 11.

**News.** Alpaca's news archive only goes back to the spring of 2026, which is far too short for a test. The US regulator keeps every company filing with the second it came out. So "news" means that the company filed an 8-K, 6-K, 10-Q or 10-K since the last closing bell. Those cover results, deals, new managers, lawsuits and everything else that a company has to tell its owners at once. The same feed is free and live, so the desk could use it too.

**19.** Each position is 2% of the money, and all of them are scaled down when they would pass 100%. The S&P 500 fund SPY balances what is left between longs and shorts, so the direction of the market hardly matters. For comparison, two versions ignore the news: one always follows the move, and one always bets against it.

**20.** The model sees 23 numbers about each company: returns over one day to one year, returns at night and by day, volatility, volume, distance from the high of the year, how it moved with the market and its industry, and how it moved on days with and without news. It learns from the past only, starts trading in 2019 after two years of examples, and learns again every January. A fifth of the money is ranked anew every day. A company stays until it leaves the best or worst 100, which saves costs.

**21.** All positions are the same size.

**22 and 23.** The rules of ideas 16 and 7 don't change. Coins get their money first, then idea 23, and the day trades of the Nasdaq get what is left. Idea 22 buys after the day trades have closed and sells before new ones open.

## How an idea is judged

Prices, periods and double costs are the same as before. The cost of a trade in a company is half the spread that was quoted for companies of its size in that year, plus 0.01%. It is measured at 15:50, and at 09:35 for the mornings of idea 21.

**Ideas 19 to 21** are new sources of profit. They need all five marks:

1. A profit after costs in both periods.
2. A Sharpe ratio of at least 0.5 over all years.
3. A profit at double costs.
4. At least half of the Sharpe ratio when the main setting is a quarter smaller or larger. That is the size of the move in idea 19, and the number of companies in ideas 20 and 21.
5. Using only money that the desk leaves idle, it raises the desk's return in both periods without lowering its Sharpe ratio in either.

**Ideas 22 to 24** change what the desk does. They need the fifth mark at the spreads that were really quoted, and again with their main setting a quarter smaller and larger.

**The fifth mark has changed.** The first two studies gave every newcomer as much risk as the rest of the desk together. No fund would do that, and the desk doesn't either: its day trades only use idle money. Ideas 7 and 16 failed because of the old mark alone, so ideas 22 and 23 give them a second chance on years whose results are known. That is weaker evidence than a fresh test, and a pass will be reported that way.

**Extra hurdles** for ideas 19 to 21, if they pass:

- **No peeking at the close.** The first test decides and trades at the closing price, which is a little too kind. Marks 1 and 2 must still hold when the price at 15:30 decides.
- **Hard to borrow.** Alpaca only allows bets against companies whose shares are easy to borrow, and nobody publishes that list for past years. Marks 1 and 2 must still hold without bets against the 25 wildest companies.

If more than one idea passes, the desk with all of them must beat the desk with the best one. Every version counts in the luck test.

## Known beforehand

- All results of ideas 7 and 16 are known. At night the Nasdaq made 21.8% a year, and lost money in 2022 and 2026. Following every market made 13.5% a year.
- Idea 19 comes from the years 1995 to 2009, when it made 35% a year before costs. Many funds have known about it since.
- Idea 20 is an arms race. In the paper it comes from, boosted trees made 24% a year before costs from 2010 to 2015, and lost 25% a year after them.
- News pays mostly in small companies. [A study of 2000 to 2014](https://aeaweb.org/conference/2017/preliminary/paper/G46EGhsb) found 1.25% a month in the smallest third of companies and nothing reliable in the largest third, and the desk can only trade large ones without paying wide spreads.
- [Trading on headlines with language models](https://arxiv.org/html/2304.07619v6) had a Sharpe ratio of 6.5 before costs at the end of 2021 and 1.2 at the start of 2024.
- Night winners need two trades a day in every company. [A recent paper](https://arxiv.org/html/2507.04481v1) calls trading the gap between night and day impractical because of that.
- Betting on falling coins was idea 10. It would have cost the crypto rules 11 points a year to 2022 and 36 points since then, so it isn't tested again.

## Left out on purpose

- **Headlines read by a language model.** It may remember what happened next. The [AI trader](study-2.md) does this live instead.
- **News trading in seconds.** Funds with machines next to the exchange react within milliseconds. A bot that looks once a minute only gets what they leave.

# Results

**One idea of the six joined the desk: owning the Nasdaq at night with idle money.** Tested on 23 December 2026. Returns are per year.

| | Idea | To 2022 | Since 2023 | Sharpe ratio | Marks | Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| 19 | Let the news decide | −3.9% | −2.6% | −0.23 | ✗ ✗ ✗ ✗ ✗ | Dropped |
| 20 | Rank 500 companies | −1.6% | −4.7% | −0.19 | ✗ ✗ ✗ ✗ ✗ | Dropped |
| 21 | Night winners against night losers | −26.5% | −35.4% | −4.11 | ✗ ✗ ✗ ✗ ✗ | Dropped |
| 22 | Idle money owns the Nasdaq at night | +12.5 points | +12.7 points |  | ✓ ✓ ✓ ✓ | **Joined the desk** |
| 23 | Idle money follows every market | −20.8 points | +7.5 points |  | ✗ ✗ ✗ ✗ | Dropped |
| 24 | No coins in a bear market | −13.1 points | +0.6 points |  | ✗ ✗ ✗ ✗ | Dropped |

**19. The news didn't pay in companies that the desk can afford to trade.** It lost 3.4% a year, and 2.3% even before costs. After a move with news, following it made 0.8% a year. Betting that moves without news would come back lost 4.9%. In the paper this made 35% a year before costs, from 1995 to 2009, and many funds have read it since. A filing also says that something happened, not whether it was good. Judging that takes a reader, so it is left to the AI trader.

**20. The machine learned something, but not enough.** Its forecasts agreed with what happened next in every year, with a correlation between 0.01 and 0.05. Owning the best 50 companies and betting against the worst 50 still lost 1.4% a year before costs, and 3.1% after them.

**21. The night winners keep winning, and the costs keep more.** This made 4.5% a year before costs. It trades 100 companies twice a day, which costs 40% a year, so it lost 30.1%.

**22. Idle money earns the most at night.** Before, about half of the desk's money did nothing after the close. With that money in TQQQ until the morning, the desk made 79.8% a year instead of 67.0%, and 48.5% instead of 35.8% since 2023. Its deepest fall was 34.7% instead of 38.4%. The Sharpe ratio rose from 2.06 to 2.13 in the first period and from 1.03 to 1.23 in the second. An average of 150 or 250 days works as well as one of 200. It isn't free of bad years: the desk lost 11.0% in 2022 instead of 4.3%, and in 2026 it made nothing instead of 9.4%.

This is weaker evidence than the day trades had. The same rule missed one of five marks in the second study, on the same years, and passes now because that mark has changed. The second study promised another test in the summer of 2027, on prices that nobody has seen yet. That promise stands, and the live record will be that test: if the nights have lost money by then, they go.

**23. Money that follows every market is missing elsewhere.** By itself this made 13.8% a year at the spreads that were quoted. In the desk it added 7.5 points a year since 2023, but cost 20.8 points up to 2022. The funds made money in those years too, so the damage came from what they held up: a trend ties up money for weeks, and it wasn't there when coins and day trades could have used it. The deepest fall didn't get smaller either.

**24. Hiding from bear markets costs more than it saves.** Without coins while Bitcoin was under its 200-day average, the deepest fall was 30.6% instead of 38.4%. It would have turned the loss of 2022 into a gain, and it cost more than that in the years when coins rose: 13 points a year up to 2022. With an average of 250 days it cost return in both periods, so what little it gave after 2022 hangs on the choice of length.
