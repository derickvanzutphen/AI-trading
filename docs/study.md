# Study: a second source of profit

This plan was committed before any test in it had run. Results are added below it, and the git history shows which came first.

## Question

The desk lives on one idea, crypto trends. It made 16% a year since 2022, and about half of its money sits idle. Can other ideas use that money to raise the return at the same risk?

## Ideas

Each idea is tested with the settings its authors published, or with settings the desk already uses. Nothing is tuned on the results.

| | Idea | Rule | Source |
| --- | --- | --- | --- |
| 1 | Day trade the Nasdaq-100 | The noise-area rules already in [`intraday.ts`](../src/core/intraday.ts), on QQQ, with TQQQ or SQQQ | Zarattini, Aziz and Barbon, 2024 |
| 2 | Day trade chip stocks | The same rules on SOXX, with SOXL or SOXS | Same |
| 3 | Day trade Bitcoin and Ether in US hours | The same rules on the coins, through leveraged funds that cost no commission | Same |
| 4 | Opening range breakout | Follow the first five-minute candle of QQQ. Stop at 5% of the average daily range, risk 1% | Zarattini and Aziz, 2023 |
| 5 | Nasdaq trend | Hold TQQQ while QQQ is above its 200-day average | Gayed and Bilello, 2016 |
| 6 | Buy the dip | Hold TQQQ after the two-day RSI of QQQ falls under 10, if QQQ is above its 200-day average. Sell above the five-day average | Connors and Alvarez, 2009 |
| 7 | One rule, every market | The desk's own crypto rules, unchanged, on 11 leveraged funds for stocks, bonds, metals, oil and gas | This repository |
| 8 | Cheaper crypto orders | Wait up to 15 minutes with a limit order before paying the full fee | Alpaca's fee table |
| 9 | Crypto outside US hours only | Sell the coins while the US stock market is open | Often reported since the 2024 Bitcoin funds |
| 10 | Bet on falling crypto | The crypto rules in mirror image, through inverse funds | This repository |
| 11 | Buy the strongest stocks | Each month, take the 1,000 most traded US companies and hold the 20 that rose most over 12 months, leaving out the last month. Hold nothing while SPY is under its 200-day average | Jegadeesh and Titman, 1993 |

**Idea 11 was added later the same day**, before any result on single stocks was known. It was first left out because a list of today's companies hides the ones that failed. Alpaca turns out to keep the prices of delisted companies, so the test can include them. It is also run on the 100, 500 and 2,000 most traded companies, to see whether a wider choice helps.

**Why ideas 1 and 2 might work.** Leveraged funds have to buy after a rise and sell after a fall, close to the end of the day. That pushes prices further in the direction they already took. Chip and Nasdaq funds are the biggest. If this is the reason, those two should beat the same rules on small caps, bonds, gold and oil, and do better since 2020 than before. Those other markets are tested as a control.

## How an idea is judged

- **Prices** are Alpaca's for the whole US market since 2016, and Binance's for coins since 2018.
- **Costs** are 0.03% per trade for the big leveraged funds, 0.08% for small ones, 0.10% for single stocks and 0.27% to 0.30% for coins.
- **Delay.** A day trade fills one minute after its signal.
- **Two periods.** Up to the end of 2022, and from 2023 to November 2026.

Ideas 1 to 7 and 11 join the desk only if all of this is true:

1. It makes money after costs in both periods.
2. Its Sharpe ratio is at least 0.5 over all years.
3. It still makes money when costs double.
4. It keeps at least half of its Sharpe ratio when its main setting is a quarter smaller or larger.
5. Given the same risk as the crypto pod, it raises the desk's Sharpe ratio in both periods.

Ideas 8 to 10 change the crypto pod itself. They are used only if they raise its return in both periods.

**Extra hurdles for the ideas that pass.** These were added after the first results were in and before any of them was measured. They can take an idea out, but never let one in.

- **Real spreads.** Half the bid-ask spread of each fund is measured from historical quotes, year by year, and 0.01% is added for slippage. At that cost, marks 1 and 2 must still hold.
- **Real funds.** Idea 3 uses made-up funds, because the real ones only started in 2023 and 2024. From the day that all of them trade, the real funds must make money with a Sharpe ratio of at least 0.5, with Alpaca's own coin prices as the signal, because those are what the live desk sees. Of two funds that do the same job, the one with the smaller spread is used.
- **Live prices.** On the free plan, the desk sees today's price of a fund on one exchange, IEX, and not on the whole market. Idea 1 is tested again with IEX's own prices for the day it trades, from the first day that Alpaca has them. It must make money with a Sharpe ratio of at least 0.5. This hurdle was added last, when idea 1 had passed all the others.
- **Settled cash.** Alpaca sells coins only for settled money, and the money from a fund sale settles on the next trading day. The combined desk is simulated with that rule.

Every accepted idea then gets the same amount of risk. The total is set so that the desk swings as much as it does today, without borrowing. If that desk doesn't beat the current one in both periods, nothing changes. Every version counts in the luck test.

## Known beforehand

- The crypto results are known for all years, so they are not a fresh test.
- Others have re-tested ideas [1](https://github.com/PazSheimy/spy-intraday-momentum-oos) and [4](https://kruegeralgorithms.com/en/research/opening-range-breakout-paper-replication) and found little or no profit since they were published.
- [Bloomberg reported in August 2026](https://www.advisorperspectives.com/articles/2026/08/10/leveraged-etf-boom-new-ways-profit-bursts-volatility) that day trading chip stocks had done very well since 2024. That is partly why idea 2 is here, so its last three years are not a fresh test either.

## Left out on purpose

- **Betting against market fear with VIX funds.** On one evening in February 2018 such funds lost about 90%. No stop can prevent that.
- **Day trading the most active single stocks.** The best-known version needs live volume from the whole market in the first five minutes. That feed costs $99 a month, and the free one covers a small part of the volume.

## Results

**One idea of the eleven joined the desk: day trading the Nasdaq-100.** Everything below comes from the [backtest workflow](../.github/workflows/backtest.yml) on 22 December 2026.

| | Idea | A year to 2022 | A year since 2023 | Sharpe ratio | A year at double costs | Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Day trade the Nasdaq-100 | 8.7% | 9.5% | 0.72 | 0.1% | **Joined the desk** |
| 2 | Day trade chip stocks | −0.8% | 9.6% | 0.29 | 3.7% | Failed mark 5, and lost money before 2023 at real spreads |
| 3 | Day trade Bitcoin and Ether in US hours | 3.2% | 10.1% | 0.59 | 8.1% | Failed with the real funds |
| 4 | Opening range breakout | −2.8% | 1.6% | 0.03 | −15.0% | Failed all five marks |
| 5 | Nasdaq trend | 25.9% | 28.4% | 0.91 | 26.7% | Failed mark 5 |
| 6 | Buy the dip | 4.9% | 12.9% | 0.59 | 7.6% | Failed mark 5 |
| 7 | One rule, every market | 14.3% | 12.7% | 0.63 | 12.7% | Failed mark 5 |
| 8 | Cheaper crypto orders | +0.4 points | +0.9 points | | | Passed, but not used |
| 9 | Crypto outside US hours only | −16.0 points | −2.6 points | | | Failed |
| 10 | Bet on falling crypto | −11.0 points | −36.0 points | | | Failed |
| 11 | Buy the strongest stocks | −1.5% | −7.3% | 0.11 | −4.7% | Failed marks 1, 2, 3 and 5 |

Ideas 1 to 3 are shown at the spreads that were really quoted. Ideas 8 to 10 show how much the crypto pod's yearly return would change.

### Why the Nasdaq, and hardly anything else

The same rules were run on twelve markets, with 0.03% per trade.

| Market | A year after costs | Sharpe ratio before costs |
| --- | --- | --- |
| Nasdaq-100 | 9.6% | 1.43 |
| Chip stocks | 9.6% | 1.22 |
| S&P 500 | 0.9% | 1.00 |
| Oil | −4.3% | 0.12 |
| Small companies | −6.7% | 0.21 |
| Emerging markets | −6.8% | 0.16 |
| Silver | −7.3% | −0.11 |
| China | −7.4% | −0.19 |
| Gold | −8.3% | 0.17 |
| Gas | −9.4% | −0.58 |
| Energy stocks | −9.7% | −0.18 |
| US bonds | −10.3% | 0.08 |

That fits the explanation in the plan. The rules work where leveraged funds are big enough to push the market at the end of the day. If they only worked by luck, the winners would be scattered at random.

### Speed hardly matters

| Filled this long after the signal | At once | 1 minute | 2 | 3 | 5 | 10 |
| --- | --- | --- | --- | --- | --- | --- |
| Nasdaq-100, a year | 11.4% | 9.0% | 8.0% | 6.7% | 7.5% | 8.2% |

The desk trades within seconds of its signal, and even ten minutes would leave most of the profit. A faster and more expensive price feed wouldn't change the result.

### The free price feed is good enough

The live desk sees today's prices on one exchange, IEX. Alpaca has those prices since July 2020. From then on, the day trades made 10.4% a year with a Sharpe ratio of 0.83 on IEX's prices, against 10.7% and 0.86 on prices from the whole market.

### The near miss

Day trading Bitcoin and Ether looked like the best idea in the first round, with 12.1% a year and a Sharpe ratio of 1.08. Then came the extra hurdles.

- Real spreads are wide. Half the spread of the fund that gains when Ether falls was 0.11% to 0.14%, not the 0.03% assumed. That cut the return to 6.2%.
- From June 2024, when all four real funds existed, it made 2.2% a year with a Sharpe ratio of 0.26. The plan asks for 0.5.
- One year, 2023, made most of the profit.

### More stocks to choose from made it worse

Idea 11 looked at every US company that traded since 2016, 6,210 in total. That includes 966 that were later delisted.

| Hold the 20 strongest of the | 100 most traded | 500 | 1,000 | 2,000 | 4,000 |
| --- | --- | --- | --- | --- | --- |
| Return a year | 5.9% | 1.8% | −3.8% | −4.0% | −12.5% |

The S&P 500 made 14.3% a year over the same time. The test itself looks sound: owning all 1,000 made 11.0% a year and owning the 100 most traded 13.1%, both close to the market, and the biggest one-day moves match real news.

### The desk with the winner on board

The plan gives each source of profit the same risk, and sets the total so that the desk swings as much as before. That gave the crypto pod 95% of the account and doubled the size of the day trades. Equal risk would have asked for even bigger ones, but one position may not pass 70% of the account, so it would hardly have mattered.

| | Before | After |
| --- | --- | --- |
| Return a year, 2019 to 2022 | 85.6% | 101.7% |
| Return a year, 2023 to 2026 | 26.0% | 35.2% |
| Yearly volatility | 37% | 37% |
| Deepest fall | 39% | 38% |

| | 2019 | 2020 | 2021 | 2022 | 2023 | 2024 | 2025 | 2026 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Before | 67% | 168% | 229% | −20% | 111% | 43% | −11% | −8% |
| After | 42% | 221% | 275% | −4% | 124% | 36% | −2% | 9% |

The size isn't a lucky pick. Every neighbour does better than the old desk's 53% a year, or takes much less risk:

| Share of the crypto pod | Day trades at the tested size | Twice | Three times |
| --- | --- | --- | --- |
| 100% | 61%, falls 39% | 66%, falls 40% | 67%, falls 40% |
| 75% | 51%, falls 31% | 55%, falls 32% | 56%, falls 32% |
| 50% | 38%, falls 23% | 43%, falls 23% | 44%, falls 23% |

### What could still be wrong

- **The day trades are public knowledge.** The rules were published in 2024. In the desk they made 4% in 2024, 1% in 2025 and 19% in 2026, so most of the profit since then comes from one year.
- **The best of eleven looks good by luck.** All versions count in the luck test, which gives 97% for all years and 27% since 2022.
- **The backtest sees a day trade only when it ends.** The live desk can sell earlier, when the daily loss limit is hit.
- **Mark 5 was hard on ideas 2 and 5 to 7.** Crypto did so well until 2021 that almost anything else dilutes it. The Nasdaq trend came closest, and would be the next idea to look at if crypto keeps fading.
