/** Idea 13: the rules that popular open-source crypto bots start with, on the price of every minute. */

import type { CoinMinutes } from "./minutes.ts";

/** What one coin's share of the money did, day by day. */
export interface BotResult { days: string[]; returns: number[]; trades: number }

const DAY = 1440;

/** Walks through the minutes and keeps the value of an account at the end of each day. */
function replay(m: CoinMinutes, from: number, act: (price: number, minute: number) => { value: number; trades: number }): BotResult {
  const out: BotResult = { days: [], returns: [], trades: 0 };
  let previous = 1;
  for (let i = from; i < m.close.length; i++) {
    const price = m.close[i]!;
    if (Number.isNaN(price)) continue;
    const { value, trades } = act(price, i);
    if ((i + 1) % DAY) continue;
    out.days.push(new Date(m.start + i * 60_000).toISOString().slice(0, 10));
    out.returns.push(value / previous - 1);
    out.trades = trades;
    previous = value;
  }
  return out;
}

/**
 * OctoBot's grid. Limit orders `step` apart buy an equal part on every line down and sell it one
 * line up. When the price leaves the grid, the grid starts again around the new price.
 */
export function grid(m: CoinMinutes, from: number, { step, reach, maker, taker }: {
  step: number; reach: number; maker: number; taker: number;
}): BotResult {
  const lines = Math.round(reach / step);
  let [cash, coins, middle, unit, at, trades] = [1, 0, 0, 0, 0, 0];
  const line = (k: number) => middle * (1 + step) ** k;
  const start = (price: number) => {
    const value = cash + coins * price;
    const change = value / 2 - coins * price;
    cash -= change + Math.abs(change) * taker;
    coins += change / price;
    [middle, unit, at] = [price, value / 2 / lines / price, 0];
    trades++;
  };
  return replay(m, from, (price) => {
    if (!middle) start(price);
    while (at < lines && price >= line(at + 1)) {
      at++;
      const sold = Math.min(unit, coins);
      cash += sold * line(at) * (1 - maker);
      coins -= sold;
      trades++;
    }
    while (at > -lines && price <= line(at - 1)) {
      at--;
      const bought = Math.min(unit, cash / line(at) / (1 + maker));
      cash -= bought * line(at) * (1 + maker);
      coins += bought;
      trades++;
    }
    if (price >= line(lines + 1) || price <= line(-lines - 1)) start(price);
    return { value: cash + coins * price, trades };
  });
}

/** The starting settings of binance-trading-bot: hold, sell at a stop, or trail the high after a gain. */
export function trailing(m: CoinMinutes, from: number, { stop, arm, trail, rest, cost }: {
  stop: number; arm: number; trail: number; rest: number; cost: number;
}): BotResult {
  let [value, entry, high, waiting, trades] = [1, 0, 0, 0, 0];
  return replay(m, from, (price, minute) => {
    if (!entry && minute >= waiting) {
      value *= 1 - cost;
      [entry, high] = [price, price];
      trades++;
    }
    if (!entry) return { value, trades };
    high = Math.max(high, price);
    const lost = price <= entry * (1 - stop);
    if (lost || (high >= entry * (1 + arm) && price <= high * (1 - trail))) {
      value *= (price / entry) * (1 - cost);
      entry = 0;
      trades++;
      if (lost) waiting = minute + rest;
      return { value, trades };
    }
    return { value: value * (price / entry), trades };
  });
}

/** Several coins side by side, each with the same share of the money every day. */
export function average(parts: readonly BotResult[]): BotResult {
  const sums = new Map<string, number[]>();
  for (const p of parts) p.days.forEach((d, i) => { sums.set(d, [...sums.get(d) ?? [], p.returns[i]!]); });
  const days = [...sums.keys()].sort();
  return {
    days, returns: days.map((d) => sums.get(d)!.reduce((a, b) => a + b, 0) / sums.get(d)!.length),
    trades: parts.reduce((n, p) => n + p.trades, 0),
  };
}
