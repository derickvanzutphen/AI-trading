/** The day-trading rules on real minutes, for any market and its pair of leveraged funds. */

import type { Side } from "../src/core/intraday.ts";
import { choose, type DayRules, prepare } from "../src/core/daytrade.ts";
import { halfHours, type Session } from "./alpaca.ts";

/** Half the usual spread, slippage and regulatory fees. Alpaca charges no commission on funds. */
export const COST = 0.0003;
/** The bot sells this many minutes before the close. */
const EXIT = 5;

/** Price of the fund to own for a side, at the end of a minute. */
export type Fund = (day: number, minute: number, side: Side) => number;

export interface DayResult {
  days: string[];
  returns: number[];
  /** Share of the money in a fund at some time of the day. */
  exposure: number[];
  /** Returns from rises and from falls apart. */
  up: number[];
  down: number[];
  trades: number;
}

/** The funds' own minute prices. */
export function realFunds(signal: Session[], up: Session[], down: Session[]): Fund {
  const [ups, downs] = [up, down].map((s) => new Map(s.map((x) => [x.day, x])));
  return (d, minute, side) => (side === 1 ? ups! : downs!).get(signal[d]!.day)?.close[minute] ?? NaN;
}

/** Funds that move `leverage` times as much as the signal since its last close, before fees. */
export const madeUpFunds = (signal: Session[], leverage: number): Fund => (d, minute, side) => {
  const before = signal[d - 1]!.close.at(-1)!;
  return 1 + side * leverage * (signal[d]!.close[minute]! / before - 1);
};

export function dayTrade(signal: Session[], fund: Fund, rules: DayRules, options: {
  /** Cost of one trade as a share of it, the same for every day or by day and side. */
  cost?: number | ((day: string, side: Side) => number);
  /** Width of the noise area. 1 is as published. */
  width?: number;
  /** Minutes between a signal and its fill. */
  delay?: number;
} = {}): DayResult {
  const { cost = COST, width = 1, delay = 1 } = options;
  const bars = signal.map(halfHours);
  const price = typeof cost === "number" ? () => cost : cost;
  const out: DayResult = { days: [], returns: [], exposure: [], up: [], down: [], trades: 0 };
  for (let d = rules.noiseDays + 1; d < signal.length; d++) {
    const setup = prepare(bars.slice(d - rules.noiseDays - 1, d).flat(), rules)!;
    for (const mark of Object.keys(setup.moves)) setup.moves[mark]! *= width;
    const today = bars[d]!;
    const end = signal[d]!.length - EXIT;
    const gains = { [-1]: 0, [1]: 0 } as Record<Side, number>;
    let side: Side = 0;
    let entry = 0;
    let used = 0;
    const leave = (minute: number) => {
      const fee = price(signal[d]!.day, side);
      if (side) gains[side] += setup.weight * (fund(d, minute, side) / entry * (1 - fee) - 1 - fee);
    };
    for (let i = 1; i < today.length; i++) {
      const minute = i * 30 - 1 + delay;
      const next = choose(side, today.slice(0, i), today[i - 1]!.close, setup);
      if (next === side) continue;
      leave(minute);
      side = next;
      if (side) {
        entry = fund(d, minute, side);
        used = setup.weight;
        out.trades++;
      }
    }
    leave(end);
    out.days.push(signal[d]!.day);
    out.up.push(gains[1]);
    out.down.push(gains[-1]);
    out.returns.push(gains[1] + gains[-1]);
    out.exposure.push(used);
  }
  return out;
}
