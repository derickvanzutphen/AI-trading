/** Two sources of profit in US funds: owning the Nasdaq at night (ideas 16 and 22), and trends in every market (7 and 23). */

import { config } from "../src/config.ts";
import { type CryptoRules, flat, outlook, step, weigh } from "../src/core/crypto.ts";
import { mean, std } from "../src/core/stats.ts";
import type { Leg } from "../src/core/trend.ts";
import { newYorkTime } from "../src/live/alpaca.ts";
import type { Session } from "./alpaca.ts";
import { type Market, simulate } from "./engine.ts";
import type { Series } from "./judge.ts";

/** Trades happen this many minutes before the close and after the open. */
const EDGE = 5;

/**
 * Hold TQQQ from 15:55 to 09:35 while QQQ is above its average of this many days, or always for 0.
 * The return is written down for the morning of the sale.
 */
export function nasdaqNights(
  signal: readonly Session[], fund: readonly Session[], average: number, cost: (day: string) => number,
): Required<Series> {
  const held = new Map(fund.map((s) => [s.day, s]));
  const closes = signal.map((s) => s.close.at(-1)!);
  const out: Required<Series> = { days: [], returns: [], exposure: [] };
  for (let d = 260; d + 1 < signal.length; d++) {
    const s = signal[d]!;
    const price = s.close[s.length - EDGE - 1]!;
    const [today, next] = [held.get(s.day)!, held.get(signal[d + 1]!.day)!];
    const recent = [...closes.slice(d - 20, d), price];
    const daily = std(recent.slice(1).map((c, i) => c / recent[i]! - 1));
    const on = !average || price > (mean(closes.slice(d - average + 1, d)) * (average - 1) + price) / average;
    const weight = on ? Math.min(1, 0.02 / 3 / daily) : 0;
    const move = next.close[EDGE]! / today.close[today.length - EDGE]!;
    out.days.push(next.day);
    out.returns.push(weight * (move * (1 - cost(next.day)) - 1 - cost(s.day)));
    out.exposure.push(weight);
  }
  return out;
}

/** The fund that is watched, the leveraged fund that is held, and what a trade in it was assumed to cost. */
export const MARKETS = [["QQQ", "TQQQ", 0.0003], ["IWM", "TNA", 0.0003], ["SOXX", "SOXL", 0.0003], ["XLE", "ERX", 0.0008],
  ["EEM", "EDC", 0.0008], ["FXI", "YINN", 0.0008], ["TLT", "TMF", 0.0008], ["GLD", "UGL", 0.0008],
  ["SLV", "AGQ", 0.0008], ["USO", "UCO", 0.0008], ["UNG", "BOIL", 0.0008]] as const;

/** The desk's crypto rules, unchanged, on leveraged funds. `daily` holds the closes of all of them. */
export function everyMarket(
  daily: ReadonlyMap<string, ReadonlyMap<string, number>>,
  { scale = 1, only = MARKETS.map((_, i) => i), cost = (i: number) => MARKETS[i]![2] as number } = {},
) {
  const days = [...daily.get("QQQ")!.keys()];
  const filled = (symbol: string) => {
    let last = NaN;
    return days.map((d) => (last = daily.get(symbol)!.get(d) ?? last));
  };
  const signals = MARKETS.map(([s]) => filled(s));
  const rules: CryptoRules = {
    ...config.crypto, lookbacks: config.crypto.lookbacks.map((n) => Math.round(n * scale)),
    // The shared code counts 365 days in a year. Funds trade on 252.
    volatility: config.crypto.volatility * Math.sqrt(365 / 252),
  };
  const market: Market = {
    symbols: only.map((i) => MARKETS[i]![1]), time: days.map((d) => newYorkTime(d, "16:00")),
    price: only.map((i) => Float64Array.from(filled(MARKETS[i]![1]))), cost: only.map(cost),
  };
  let legs: Leg[][] = only.map(() => flat(rules));
  return simulate(market, (t) => {
    const views = only.map((i) => outlook(signals[i]!.slice(Math.max(0, t - 460), t), rules));
    // Size by the fund that is held, not by the index it follows.
    const sizes = market.price.map((p) => outlook(Array.from(p.subarray(Math.max(0, t - 100), t)), rules));
    legs = legs.map((l, i) => step(l, views[i]!, signals[only[i]!]![t]!));
    return weigh(legs.map((l, i) => ({ legs: l, view: sizes[i]! })), rules);
  }, { from: 360, bands: config.bands });
}
