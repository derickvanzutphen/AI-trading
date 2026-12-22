/** The crypto pod and the versions of it that were tried, as strategies for the simulator. */

import { type CryptoRules, flat, type Outlook, outlook, step, weigh } from "../src/core/crypto.ts";
import { channels, type Leg, stepLeg } from "../src/core/trend.ts";
import { mean } from "../src/core/stats.ts";
import type { Hourly } from "./binance.ts";
import type { Market, Strategy } from "./engine.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Fee of 0.25% plus half the spread on Alpaca, measured on 22 December 2026. */
export const COSTS: Record<string, number> = {
  BTC: 0.0027, ETH: 0.0027, SOL: 0.003, UNI: 0.0033, AAVE: 0.0035, LINK: 0.0035, DOT: 0.0036,
  DOGE: 0.004, XRP: 0.0046, SHIB: 0.005, LTC: 0.0055, BCH: 0.0055, AVAX: 0.0055,
};

export const market = (data: Hourly, cost?: number): Market => ({
  symbols: data.coins, time: data.time.map((t) => t + (data.step ?? HOUR)), price: data.close,
  cost: data.coins.map((c) => cost ?? COSTS[c] ?? 0.006),
});

export function pick(data: Hourly, coins: readonly string[]): Hourly {
  const at = coins.map((c) => data.coins.indexOf(c));
  return {
    coins: [...coins], time: data.time,
    close: at.map((i) => data.close[i]!), volume: at.map((i) => data.volume[i]!),
  };
}

export interface TrendOptions {
  /** Hold only the most traded coins of the last month. */
  top?: number;
  /** Hours between checks. */
  every?: number;
}

export function trend(data: Hourly, rules: CryptoRules, options: TrendOptions = {}): Strategy {
  const { top = data.coins.length, every = 1 } = options;
  const perDay = DAY / (data.step ?? HOUR);
  const days = data.time.length / perDay;
  const closes = data.close.map((c) => Array.from({ length: days }, (_, d) => c[(d + 1) * perDay - 1]!));
  const longest = Math.max(...rules.lookbacks);
  let legs: Leg[][] = data.coins.map(() => flat(rules));
  let views: Outlook[] = [];
  let chosen: boolean[] = [];

  return (t, price) => {
    const day = Math.floor(t / perDay);
    if (t % perDay === 0 || !views.length) {
      views = closes.map((c) =>
        outlook(c.slice(Math.max(0, day - longest), day).filter((x) => !Number.isNaN(x)), rules));
      const traded = data.volume.map((v, i) =>
        views[i]!.volatility && !Number.isNaN(price[i]!)
          ? mean(Array.from(v.subarray(Math.max(0, t - 30 * perDay), t))) : -1);
      const cut = [...traded].sort((a, b) => b - a)[top - 1]!;
      chosen = traded.map((v) => v > 0 && v >= cut);
    }
    if (t % every) return data.coins.map(() => null);
    legs = legs.map((l, i) => Number.isNaN(price[i]!) ? flat(rules) : step(l, views[i]!, price[i]!));
    return weigh(legs.map((l, i) => chosen[i] ? { legs: l, view: views[i]! } : null), rules, top);
  };
}

/** The Nasdaq day-trading rules moved to crypto: UTC days, checked every hour, long only. */
export function dayTrade(data: Hourly, width: number): Strategy {
  const long = data.coins.map(() => false);
  return (t) => data.coins.map((_, i) => {
    const c = data.close[i]!;
    const v = data.volume[i]!;
    const hour = t % 24;
    const open = t - hour - 1;
    let move = 0;
    for (let d = 1; d <= 14; d++) move += Math.abs(c[t - d * 24]! / c[open - d * 24]! - 1) / 14;
    let value = 0;
    let volume = 0;
    for (let h = open + 1; h <= t; h++) {
      value += c[h]! * v[h]!;
      volume += v[h]!;
    }
    const entry = Math.max(c[open]! * (1 + width * move), volume ? value / volume : 0);
    const next = hour < 23 && c[t]! > entry;
    if (next === long[i]) return null;
    long[i] = next;
    return Number(next) / data.coins.length;
  });
}

/** One fast channel: buy a new high of the last `hours` hours, trail the middle. */
export function breakout(data: Hourly, hours: number): Strategy {
  const legs: Leg[] = data.coins.map(() => ({ long: false, stop: 0 }));
  return (t, price) => legs.map((leg, i) => {
    const [channel] = channels(Array.from(data.close[i]!.subarray(t - hours, t)), [hours]);
    legs[i] = stepLeg(leg, channel!, price[i]!);
    return legs[i]!.long === leg.long ? null : Number(legs[i]!.long) / data.coins.length;
  });
}

/** Buy once and never trade again. */
export function hold(data: Hourly): Strategy {
  let bought = false;
  return (_, price) => {
    if (bought || price.some(Number.isNaN)) return data.coins.map(() => null);
    bought = true;
    return data.coins.map(() => 1 / data.coins.length);
  };
}
