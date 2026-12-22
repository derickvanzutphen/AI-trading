/** Idea 11 on the history of every US company. */

import { mostTraded, type StockRules, strongest } from "./stocks.ts";
import type { Table } from "./alpaca.ts";

export interface StockResult {
  days: string[];
  returns: number[];
  /** Share of the money that was invested at the end of each day. */
  exposure: number[];
  /** Share of the money that changed hands per year, one way. */
  turnover: number;
  picks: Map<string, string[]>;
  /** Positions that ended because the company stopped trading. */
  delisted: string[];
  /** The biggest moves in one day of a stock that was held, to check the prices by hand. */
  jumps: { day: string; symbol: string; move: number }[];
}

/** Trading days that count as the last three months. */
const RECENT = 63;

/** The companies to own, by row in the table, from what was known at a day's close. */
export function choose(t: Table, day: number, rules: StockRules, everything = false): number[] {
  const companies = t.symbols.flatMap((symbol, row) => {
    const [close, dollars] = [t.close[row]!, t.dollars[row]!];
    const [now, before, after] = [close[day]!, close[day - rules.from]!, close[day - rules.to]!];
    if (Number.isNaN(now + before + after)) return [];
    let sum = 0;
    for (let d = day - RECENT + 1; d <= day; d++) sum += dollars[d]!;
    return [{ row, symbol, dollars: sum, before, after }];
  });
  return (everything ? mostTraded(companies, rules.universe) : strongest(companies, rules)).map((c) => c.row);
}

/**
 * Decide on the last close of a month, trade at the next open. `calm` says whether the market is
 * above its average on a day. Without calm everything is sold, until the next month's choice.
 * With `everything`, the whole list is owned instead of the strongest companies on it.
 */
export function stockMomentum(
  t: Table, rules: StockRules, calm: (day: number) => boolean, cost: number,
  { every = "month", everything = false }: { every?: "month" | "week"; everything?: boolean } = {},
): StockResult {
  const n = t.days.length;
  const start = Math.max(rules.from + 1, RECENT);
  const week = (day: string) => Math.floor((Date.parse(day) / 86_400_000 + 3) / 7);
  const last = (d: number) => d + 1 < n && (every === "month"
    ? t.days[d]!.slice(0, 7) !== t.days[d + 1]!.slice(0, 7) : week(t.days[d]!) !== week(t.days[d + 1]!));
  const out: StockResult = { days: [], returns: [], exposure: [], turnover: 0, picks: new Map(), delisted: [], jumps: [] };
  let units = new Map<number, number>();
  let cash = 1;
  let previous = 1;
  const price = new Map<number, number>();
  const value = (s: number, u: number) => u * price.get(s)!;
  let wanted: number[] | null = null;
  for (let d = start; d < n; d++) {
    if (wanted) {
      for (const s of new Set([...units.keys(), ...wanted])) {
        const p = t.open[s]![d]!;
        if (!Number.isNaN(p)) price.set(s, p);
      }
      let equity = cash;
      for (const [s, u] of units) equity += value(s, u);
      const next = new Map<number, number>();
      for (const s of wanted) {
        if (!Number.isNaN(t.open[s]![d]!)) next.set(s, equity / (everything ? wanted.length : rules.hold) / price.get(s)!);
      }
      let traded = 0;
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
      const move = p / t.close[s]![d - 1]! - 1;
      if (Math.abs(move) > 0.35) out.jumps.push({ day: t.days[d]!, symbol: t.symbols[s]!, move });
      if (!Number.isNaN(p)) price.set(s, p);
      equity += value(s, u);
    }
    // A company that hasn't traded for ten days is gone. Its last price is what it was worth.
    for (const [s, u] of units) {
      let gone = true;
      for (let k = d - 9; k <= d; k++) gone &&= Number.isNaN(t.close[s]![k]!);
      if (gone) {
        cash += value(s, u);
        units.delete(s);
        out.delisted.push(`${t.symbols[s]} ${t.days[d]}`);
      }
    }
    out.days.push(t.days[d]!);
    out.returns.push(equity / previous - 1);
    out.exposure.push(1 - cash / equity);
    previous = equity;
    if (last(d)) {
      wanted = calm(d) ? choose(t, d, rules, everything) : [];
      out.picks.set(t.days[d]!, wanted.map((s) => t.symbols[s]!));
    } else if (units.size > 0 && !calm(d)) wanted = [];
  }
  out.turnover *= 252 / out.days.length;
  return out;
}
