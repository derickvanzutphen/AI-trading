/** Turns market data into short lines that a language model can read. */

import { mean } from "../core/stats.ts";
import { type Candle, isCoin, newYork, type View } from "../live/alpaca.ts";

const DAY = 86_400_000;

export const pct = (x: number, digits = 1): string => `${x < 0 ? "-" : "+"}${Math.abs(100 * x).toFixed(digits)}%`;

const price = (x: number): string => (x >= 1000 ? x.toFixed(0) : x >= 1 ? x.toFixed(2) : x.toPrecision(4));

const amount = (x: number): string => (x >= 1e9 ? `$${(x / 1e9).toFixed(1)} billion` : `$${(x / 1e6).toFixed(0)} million`);

/** Where a price has been, from its daily closes. */
export interface Past {
  week: number | null;
  month: number | null;
  year: number | null;
  /** The highest close. */
  top: number;
  /** The average size of a daily move, up or down. */
  swing: number;
}

export function past(closes: readonly { day: string; close: number }[], today: string): Past | null {
  const before = closes.filter((c) => c.day < today);
  if (before.length < 2) return null;
  const ago = (days: number) => {
    const day = new Date(Date.parse(today) - days * DAY).toISOString().slice(0, 10);
    return before.findLast((c) => c.day <= day)?.close ?? null;
  };
  const recent = before.slice(-21).map((c) => c.close);
  return {
    week: ago(7), month: ago(30), year: ago(365), top: Math.max(...before.map((c) => c.close)),
    swing: mean(recent.slice(1).map((c, i) => Math.abs(c / recent[i]! - 1))),
  };
}

export function line(symbol: string, view: View, history: Past | null): string {
  const since = (name: string, from: number | null) => (from ? [`${name} ${pct(view.price / from - 1)}`] : []);
  return [
    symbol, price(view.price), `today ${pct(view.price / view.before - 1)}`,
    ...(history ? [
      ...since("week", history.week), ...since("month", history.month), ...since("year", history.year),
      `from its highest close in a year ${pct(Math.min(0, view.price / history.top - 1))}`,
      `usual daily move ${(100 * history.swing).toFixed(1)}%`,
    ] : []),
    // Alpaca only knows its own turnover in coins, which says nothing about the market.
    ...(isCoin(symbol) ? [] : [`${amount(view.dollars)} a day`]),
  ].join(" | ");
}

export const table = (symbol: string, candles: readonly Candle[]): string => [
  `${symbol}: time in New York, open, high, low, close, volume`,
  ...candles.map((c) => {
    const { day, time } = newYork(c.at);
    return [`${day.slice(5)} ${time}`, ...[c.open, c.high, c.low, c.close].map(price), c.volume.toPrecision(3)].join(", ");
  }),
].join("\n");
