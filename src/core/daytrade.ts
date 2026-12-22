/**
 * The day-trading pod. It reads a market and trades the two leveraged funds that follow it, one
 * that gains when it rises and one that gains when it falls.
 */

import { type Bar, dayVwap, decide, groupByDay, noise, type Side } from "./intraday.ts";
import { std } from "./stats.ts";

export interface DayMarket {
  /** Where the signal comes from. A coin is written as a pair, such as BTC/USD. */
  signal: string;
  /** The funds that gain when it rises and when it falls. */
  up: string;
  down: string;
  /** How many times the market's own move the funds make in a day. */
  leverage: number;
  /** Daily volatility a trade is sized for, as a share of the account. Higher is riskier. */
  volatility: number;
}

/** What the previous sessions say. Computed once, before the first decision of the day. */
export interface Setup {
  /** Usual move from the open by each half hour. */
  moves: Record<string, number>;
  previousClose: number;
  /** Share of the account to put in the leveraged fund when there is a signal. */
  weight: number;
}

/** `noiseDays` is the number of sessions that tell what a normal move is. */
export function prepare(
  history: readonly Bar[], noiseDays: number, market: Pick<DayMarket, "leverage" | "volatility">,
): Setup | null {
  const sessions = groupByDay(history).slice(-noiseDays - 1);
  if (sessions.length <= noiseDays) return null;
  const closes = sessions.map((s) => s.at(-1)!.close);
  const daily = std(closes.slice(1).map((c, i) => c / closes[i]! - 1));
  return {
    moves: Object.fromEntries(noise(history, noiseDays)),
    previousClose: closes.at(-1)!,
    weight: Math.min(1, market.volatility / daily / market.leverage),
  };
}

/** The side to be on at a half-hour mark. `today` holds the session's bars up to that mark. */
export function choose(side: Side, today: readonly Bar[], price: number, setup: Setup): Side {
  const last = today.at(-1);
  const move = last && setup.moves[last.mark];
  if (!last || move === undefined) return 0;
  return decide(side, price, dayVwap(today), move, {
    open: today[0]!.open, previousClose: setup.previousClose,
  });
}
