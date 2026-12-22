/**
 * The day-trading pod. It reads an index fund and trades the two leveraged funds that follow the
 * same index, one that gains when it rises and one that gains when it falls.
 */

import { type Bar, dayVwap, decide, groupByDay, noise, type Side } from "./intraday.ts";
import { std } from "./stats.ts";

export interface DayRules {
  /** How many times the index the leveraged funds move in a day. */
  leverage: number;
  /** Sessions that tell what a normal move is. */
  noiseDays: number;
  /** Daily volatility each market is sized for, as a share of its capital. */
  volatility: number;
}

export interface DayMarket { signal: string; up: string; down: string }

/** What the previous sessions say. Computed once, before the first decision of the day. */
export interface Setup {
  /** Usual move from the open by each half hour. */
  moves: Record<string, number>;
  previousClose: number;
  /** Share of the market's capital to put in the leveraged fund when there is a signal. */
  weight: number;
}

export function prepare(history: readonly Bar[], rules: DayRules): Setup | null {
  const sessions = groupByDay(history).slice(-rules.noiseDays - 1);
  if (sessions.length <= rules.noiseDays) return null;
  const closes = sessions.map((s) => s.at(-1)!.close);
  const daily = std(closes.slice(1).map((c, i) => c / closes[i]! - 1));
  return {
    moves: Object.fromEntries(noise(history, rules.noiseDays)),
    previousClose: closes.at(-1)!,
    weight: Math.min(1, rules.volatility / daily / rules.leverage),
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

/** Target weights within a market's capital. The other fund is always at zero. */
export const holdings = (side: Side, setup: Setup, market: DayMarket): [string, number][] => [
  [market.up, side === 1 ? setup.weight : 0],
  [market.down, side === -1 ? setup.weight : 0],
];
