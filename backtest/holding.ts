/**
 * Two questions about the crypto rules: what would simply holding the same coins have made, and
 * do the rules really get out, or do they just buy and wait?
 */

import { config } from "../src/config.ts";
import { median } from "../src/core/stats.ts";
import type { Hourly } from "./binance.ts";
import * as crypto from "./crypto.ts";

const HOUR = 3_600_000;

/**
 * Equal parts of each coin, bought once and never touched. A coin that wasn't listed yet on the
 * first day keeps its part in cash until it is. Returns one return per UTC day.
 */
export function holding(data: Hourly, from: string): { days: string[]; returns: number[] } {
  const { time, price, cost } = crypto.market(data);
  const units = data.coins.map(() => 0);
  const part = 1 / data.coins.length;
  let cash = 1;
  let previous = 1;
  const days: string[] = [];
  const returns: number[] = [];
  const day = (t: number) => new Date(time[t]! - 1).toISOString().slice(0, 10);
  for (let t = 0; t < time.length; t++) {
    if (day(t) < from) continue;
    price.forEach((p, i) => {
      if (units[i] || Number.isNaN(p[t]!)) return;
      units[i] = part / (p[t]! * (1 + cost[i]!));
      cash -= part;
    });
    if (t < time.length - 1 && day(t + 1) === day(t)) continue;
    const equity = price.reduce((sum, p, i) => sum + (units[i] ? units[i]! * p[t]! : 0), cash);
    days.push(day(t));
    returns.push(equity / previous - 1);
    previous = equity;
  }
  return { days, returns };
}

/** How often the rules get in and out of each coin, and how long they stay. */
export function behaviour(data: Hourly, from: number) {
  const strategy = crypto.trend(data, config.crypto);
  const { time, price } = crypto.market(data);
  const since = data.coins.map(() => -1);
  const held: number[] = [];
  let empty = 0;
  let exits = 0;
  for (let t = from; t < time.length; t++) {
    const weights = strategy(t, price.map((p) => p[t]!));
    weights.forEach((w, i) => {
      if (w && since[i]! < 0) since[i] = t;
      if (!w && since[i]! >= 0) {
        held.push(((t - since[i]!) * (data.step ?? HOUR)) / (24 * HOUR));
        since[i] = -1;
        exits++;
      }
    });
    if (weights.every((w) => !w)) empty++;
  }
  const years = (time.at(-1)! - time[from]!) / (365.25 * 24 * HOUR);
  return { exitsPerYear: exits / years, medianDays: median(held), longestDays: Math.max(...held), noCoins: empty / (time.length - from) };
}
