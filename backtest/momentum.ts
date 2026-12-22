/** Idea 11: hold the strongest of the most traded US companies. */

import type { Table } from "./alpaca.ts";

export interface StockRules {
  /** How many of the most traded companies to choose from, and how many to hold. */
  universe: number;
  hold: number;
  /** Trading days between looks. */
  every: number;
  /** Momentum runs from `from` days ago to `to` days ago. */
  from: number;
  to: number;
}

export interface StockResult {
  days: string[];
  returns: number[];
  /** Share of the money that was invested at the end of each day. */
  exposure: number[];
  /** Share of the money that changed hands per year, one way. */
  turnover: number;
  picks: Map<string, string[]>;
  /** Positions that ended because the company stopped trading. */
  delisted: number;
}

/** The most traded companies of the last 60 days that have a full price history. */
export function mostTraded(t: Table, day: number, count: number, history: number): number[] {
  const dollars: [number, number][] = [];
  for (let s = 0; s < t.symbols.length; s++) {
    if (Number.isNaN(t.close[s]![day]!) || Number.isNaN(t.close[s]![day - history]!)) continue;
    let sum = 0;
    for (let d = day - 59; d <= day; d++) sum += t.dollars[s]![d]!;
    dollars.push([s, sum]);
  }
  return dollars.sort((a, b) => b[1] - a[1]).slice(0, count).map(([s]) => s);
}

export function strongest(t: Table, day: number, rules: StockRules): number[] {
  return mostTraded(t, day, rules.universe, rules.from)
    .map((s) => [s, t.close[s]![day - rules.to]! / t.close[s]![day - rules.from]!] as const)
    .filter(([, m]) => m > 0 && Number.isFinite(m))
    .sort((a, b) => b[1] - a[1]).slice(0, rules.hold).map(([s]) => s);
}

/**
 * Decide on a day's close, trade at the next open. `calm` says whether the market is above its
 * average on a day; without calm everything is sold.
 */
export function stockMomentum(t: Table, rules: StockRules, calm: (day: number) => boolean, cost: number): StockResult {
  const n = t.days.length;
  const start = Math.max(rules.from + 1, 60);
  const out: StockResult = { days: [], returns: [], exposure: [], turnover: 0, picks: new Map(), delisted: 0 };
  let units = new Map<number, number>();
  let cash = 1;
  let previous = 1;
  const last = new Map<number, number>();
  const value = (s: number, u: number) => u * last.get(s)!;
  let wanted: number[] | null = null;
  for (let d = start; d < n; d++) {
    if (wanted) {
      for (const s of new Set([...units.keys(), ...wanted])) {
        const p = t.open[s]![d]!;
        if (!Number.isNaN(p)) last.set(s, p);
      }
      let equity = cash;
      for (const [s, u] of units) equity += value(s, u);
      const next = new Map<number, number>();
      let traded = 0;
      const buyable = wanted.filter((s) => !Number.isNaN(t.open[s]![d]!));
      for (const s of buyable) next.set(s, equity / rules.hold / last.get(s)!);
      for (const s of new Set([...units.keys(), ...next.keys()])) {
        traded += Math.abs(value(s, (next.get(s) ?? 0) - (units.get(s) ?? 0)));
      }
      cash = equity - traded * cost;
      for (const [s, u] of next) cash -= value(s, u);
      out.turnover += traded / 2 / equity;
      units = next;
      wanted = null;
    }
    let equity = cash;
    for (const [s, u] of units) {
      const p = t.close[s]![d]!;
      if (!Number.isNaN(p)) last.set(s, p);
      equity += value(s, u);
    }
    // A company that hasn't traded for ten days is gone. Its last price is what it was worth.
    for (const [s, u] of units) {
      let gone = true;
      for (let k = d - 9; k <= d; k++) gone &&= Number.isNaN(t.close[s]![k]!);
      if (gone) {
        cash += value(s, u);
        units.delete(s);
        out.delisted++;
      }
    }
    out.days.push(t.days[d]!);
    out.returns.push(equity / previous - 1);
    out.exposure.push(1 - cash / equity);
    previous = equity;
    const due = (d - start) % rules.every === 0;
    if (due || (units.size > 0 && !calm(d))) {
      wanted = calm(d) ? strongest(t, d, rules) : [];
      if (due) out.picks.set(t.days[d]!, wanted.map((s) => t.symbols[s]!));
    }
  }
  out.turnover *= 252 / out.days.length;
  return out;
}
