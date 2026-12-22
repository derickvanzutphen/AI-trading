/** The desk with more than one source of profit, in the same simulator as the live rules. */

import { config } from "../src/config.ts";
import { std } from "../src/core/stats.ts";
import { newYorkTime } from "../src/live/alpaca.ts";
import type { Hourly } from "./binance.ts";
import * as crypto from "./crypto.ts";
import { type Result, simulate } from "./engine.ts";

export interface Pod {
  name: string;
  days: string[];
  returns: number[];
  /** Share of the pod's own money that is invested at the end of each day, or during it. */
  exposure?: number[];
  /** Holds nothing overnight, and only uses money that the rest of the desk leaves idle. */
  intraday?: boolean;
}

const HOUR = 3_600_000;
const FROM = 365 * 24;

/**
 * Adds finished pods to the crypto market as funds of their own. Their trading costs are already
 * inside their returns. A pod trades at the US close. An intraday pod gets its money at 10:00 and
 * gives it back at the close. That money can't buy coins until `settled` on the next trading day.
 */
export function together(
  hourly: Hourly, pods: readonly Pod[], shares: readonly number[], calendar: ReadonlyMap<string, number>,
  settled = "09:00",
): Result {
  const base = crypto.market(hourly);
  const trend = crypto.trend(hourly, config.crypto);
  const step = (day: string, time: string) => (newYorkTime(day, time) - base.time[0]!) / HOUR;
  const at = (pod: Pod, time: (day: string) => string) =>
    new Map(pod.days.map((day, i) => [step(day, time(day)), i]));
  const close = (day: string) => (calendar.get(day) === 210 ? "13:00" : "16:00");
  const closes = pods.map((p) => at(p, close));
  const sessions = [...calendar.keys()];
  const settles = new Map(sessions.map((day, i) =>
    [step(day, close(day)), sessions[i + 1] ? step(sessions[i + 1]!, settled) : Infinity]));
  const opens = pods.map((p) => (p.intraday ? at(p, () => "10:00") : new Map<number, number>()));
  const used = (pod: Pod, i: number) => pod.exposure?.[i] ?? 1;
  const prices = pods.map((pod, k) => {
    let value = 1;
    return Float64Array.from(base.time, (_, t) => {
      const i = closes[k]!.get(t);
      if (i !== undefined) {
        const invested = pod.intraday || !i ? used(pod, i) : Math.max(used(pod, i), used(pod, i - 1));
        if (invested > 0) value *= 1 + pod.returns[i]! / invested;
      }
      return value;
    });
  });
  const coins = base.symbols.length;
  return simulate({
    symbols: [...base.symbols, ...pods.map((p) => p.name)], time: base.time,
    price: [...base.price, ...prices], cost: [...base.cost, ...pods.map(() => 0)],
    open: (symbol, t) => symbol < coins || closes[symbol - coins]!.has(t) || opens[symbol - coins]!.has(t),
    settled: (symbol, t) => (symbol < coins ? t : settles.get(t) ?? t),
    strict: (symbol) => symbol < coins,
  }, (t, price) => [
    ...trend(t, price.slice(0, coins)).map((w) =>
      w === null ? null : Math.min(config.limits.single, w * shares[0]!)),
    ...pods.map((pod, k) => {
      const [open, close] = [opens[k]!.get(t), closes[k]!.get(t)];
      if (open !== undefined) return Math.min(config.limits.single, shares[k + 1]! * used(pod, open));
      if (close === undefined) return null;
      return pod.intraday ? 0 : shares[k + 1]! * used(pod, close);
    }),
    // The limit on one position is for single coins and funds. A pod of stocks holds many things.
  ], {
    from: FROM, bands: config.bands, limits: { ...config.limits, single: 1 },
    turn: (symbol) => Number(pods.some((p) => p.intraday && p.name === symbol)),
  });
}

export const volatility = (r: { returns: number[] }, perYear: number) => std(r.returns) * Math.sqrt(perYear);

/** Give every pod the same risk, and size them so the desk swings as much as `target` a year. */
export function size(hourly: Hourly, pods: readonly Pod[], target: number, calendar: ReadonlyMap<string, number>) {
  const alone = [volatility(together(hourly, [], [1], calendar), 365), ...pods.map((p) => volatility(p, 252))];
  let scale = target / Math.sqrt(alone.length);
  for (let i = 0; ; i++) {
    const shares = alone.map((v, k) => Math.min(pods[k - 1]?.intraday ? 2 : 1, scale / v));
    const result = together(hourly, pods, shares, calendar);
    const got = volatility(result, 365);
    if (i === 7 || Math.abs(got / target - 1) < 0.01) return { shares, result };
    scale *= target / got;
  }
}
