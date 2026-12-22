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
