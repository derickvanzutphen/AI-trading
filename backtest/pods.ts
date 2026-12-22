/** The desk with more than one source of profit, in the same simulator as the live rules. */

import { config } from "../src/config.ts";
import { std } from "../src/core/stats.ts";
import { newYorkTime } from "../src/live/alpaca.ts";
import type { Hourly } from "./binance.ts";
import * as crypto from "./crypto.ts";
import { type Result, simulate } from "./engine.ts";

export interface Pod { name: string; days: string[]; returns: number[]; exposure?: number[] }

const HOUR = 3_600_000;
const FROM = 365 * 24;

/**
 * Adds finished pods to the crypto market as funds that trade once a day, at the US close. Their
 * own trading costs are already inside their returns.
 */
export function together(
  hourly: Hourly, pods: readonly Pod[], shares: readonly number[], calendar: ReadonlyMap<string, number>,
): Result {
  const base = crypto.market(hourly);
  const trend = crypto.trend(hourly, config.crypto);
  const closing = pods.map((pod) => new Map(pod.days.map((day, i) => {
    const close = newYorkTime(day, calendar.get(day) === 210 ? "13:00" : "16:00");
    return [(close - base.time[0]!) / HOUR, i];
  })));
  const prices = pods.map((pod, k) => {
    let value = 1;
    return Float64Array.from(base.time, (_, t) => {
      const i = closing[k]!.get(t);
      if (i !== undefined) {
        const used = pod.exposure ? Math.max(pod.exposure[i]!, pod.exposure[i - 1] ?? 0) : 1;
        if (used > 0) value *= 1 + pod.returns[i]! / used;
      }
      return value;
    });
  });
  const coins = base.symbols.length;
  return simulate({
    symbols: [...base.symbols, ...pods.map((p) => p.name)], time: base.time,
    price: [...base.price, ...prices], cost: [...base.cost, ...pods.map(() => 0)],
    open: (symbol, step) => symbol < coins || closing[symbol - coins]!.has(step),
  }, (t, price) => [
    ...trend(t, price.slice(0, coins)).map((w) =>
      w === null ? null : Math.min(config.limits.single, w * shares[0]!)),
    ...pods.map((pod, k) => {
      const i = closing[k]!.get(t);
      return i === undefined ? null : shares[k + 1]! * (pod.exposure?.[i] ?? 1);
    }),
    // The limit on one position is for single coins. A pod holds many things.
  ], { from: FROM, bands: config.bands, limits: { ...config.limits, single: 1 } });
}

export const volatility = (r: { returns: number[] }, perYear: number) => std(r.returns) * Math.sqrt(perYear);

/** Give every pod the same risk, and size them so the desk swings as much as `target` a year. */
export function size(hourly: Hourly, pods: readonly Pod[], target: number, calendar: ReadonlyMap<string, number>) {
  const alone = [volatility(together(hourly, [], [1], calendar), 365), ...pods.map((p) => volatility(p, 252))];
  let scale = target / Math.sqrt(alone.length);
  for (let i = 0; ; i++) {
    const shares = alone.map((v) => Math.min(1, scale / v));
    const result = together(hourly, pods, shares, calendar);
    const got = volatility(result, 365);
    if (i === 7 || Math.abs(got / target - 1) < 0.01) return { shares, result };
    scale *= target / got;
  }
}
