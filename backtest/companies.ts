/**
 * Bets on and against single companies, for ideas 19 to 21.
 *
 * Everything trades among the 500 most traded US companies, chosen again every month from what was
 * known by then. Companies that were delisted later take part.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { mean, median } from "../src/core/stats.ts";
import { newYorkTime } from "../src/live/alpaca.ts";
import { get, type Table } from "./alpaca.ts";
import { between, type Company } from "./filings.ts";
import type { Series } from "./judge.ts";
import { choose } from "./momentum.ts";

export const COMPANIES = 500;
const YEAR = 252;
/** Slippage and the regulatory fee on sales, on top of half the spread. */
const SLIPPAGE = 0.0001;
/** Trading SPY costs next to nothing. */
const SPY = 0.00002 + SLIPPAGE;

export interface Stocks {
  days: string[];
  /** When the market closed on each day, in milliseconds. */
  bell: number[];
  symbols: string[];
  /** The most traded companies of each day, busiest first, as rows. Empty in the first year. */
  members: number[][];
  /** Move since the last close, and the part of it that happened before the open. Zero without a price. */
  moves: Float32Array[];
  nights: Float32Array[];
  close: Float32Array[];
  dollars: Float32Array[];
  /** SPY's move on each day. */
  market: Float64Array;
}

/** Keep only the companies that were ever among the most traded. */
export function select(t: Table, bell: number[], spy: readonly number[], count = COMPANIES): Stocks {
  const rules = { universe: count, hold: count, from: YEAR, to: 21, average: 0 };
  const chosen: number[][] = [];
  t.days.forEach((day, d) => {
    if (d <= YEAR) chosen.push([]);
    else chosen.push(d > YEAR + 1 && day.slice(0, 7) === t.days[d - 1]!.slice(0, 7) ? chosen[d - 1]! : choose(t, d - 1, rules, true));
  });
  const kept = [...new Set(chosen.flat())];
  const at = new Map(kept.map((row, i) => [row, i]));
  const lists = new Map([...new Set(chosen)].map((list) => [list, list.map((row) => at.get(row)!)]));
  const change = (row: number, part: "day" | "night") => {
    const [open, close] = [t.open[row]!, t.close[row]!];
    let last = NaN;
    return Float32Array.from(close, (c, d) => {
      const move = (part === "day" ? c : open[d]!) / last - 1;
      if (!Number.isNaN(c)) last = c;
      return Number.isFinite(move) ? move : 0;
    });
  };
  return {
    days: t.days, bell, symbols: kept.map((row) => t.symbols[row]!), members: chosen.map((list) => lists.get(list)!),
    moves: kept.map((row) => change(row, "day")), nights: kept.map((row) => change(row, "night")),
    close: kept.map((row) => t.close[row]!), dollars: kept.map((row) => t.dollars[row]!),
    market: Float64Array.from(spy, (c, d) => (d ? c / spy[d - 1]! - 1 : 0)),
  };
}

/** For every company, the days on which it filed news between the last bell and this one. */
export function newsDays(s: Stocks, companies: ReadonlyMap<string, Company>, bell = s.bell): Uint8Array[] {
  return s.symbols.map((symbol) => {
    const times = companies.get(symbol)?.news ?? [];
    return Uint8Array.from(s.days, (_, d) => (d && between(times, s.bell[d - 1]!, bell[d]!) ? 1 : 0));
  });
}

// What a trade costs

const GROUPS = [50, 100, 200, 300, 400, 500];
const group = (rank: number) => GROUPS.findIndex((last) => rank < last);
export type Moment = "15:50" | "09:35";
export type Cost = (rank: number, day: string, when?: Moment) => number;

/** Half the quoted spread by size of the company and year, measured on three days a year. */
export async function measureCosts(s: Stocks): Promise<{ cost: Cost; table: string[] }> {
  await mkdir("data/spreads", { recursive: true });
  const file = `data/spreads/companies-${s.symbols.length}-${s.days.at(-1)}.json`;
  let rows: [string, Moment, number, number][] = [];
  try {
    rows = JSON.parse(await readFile(file, "utf8")) as typeof rows;
  } catch {
    const seen = new Set<string>();
    for (const [d, day] of s.days.entries()) {
      const season = day.slice(0, 7);
      if (!["02", "06", "10"].includes(day.slice(5, 7)) || Number(day.slice(8)) < 10 || seen.has(season) || !s.members[d]!.length) continue;
      seen.add(season);
      const sample = s.members[d]!.flatMap((row, rank) => (rank % 8 === 3 ? [{ symbol: s.symbols[row]!, rank }] : []));
      for (const when of ["15:50", "09:35"] as const) {
        const from = newYorkTime(day, when);
        const halves = new Map<string, number[]>();
        for (let token: string | null = ""; token !== null;) {
          const page: { quotes: Record<string, { bp: number; ap: number }[]> | null; next_page_token: string | null } =
            await get("https://data.alpaca.markets/v2/stocks/quotes", {
              symbols: sample.map((x) => x.symbol).join(","), start: new Date(from).toISOString(),
              end: new Date(from + 5000).toISOString(), feed: "sip", limit: "10000", ...(token && { page_token: token }),
            });
          for (const [symbol, quotes] of Object.entries(page.quotes ?? {})) {
            const good = quotes.filter((q) => q.bp > 0 && q.ap > q.bp).map((q) => (q.ap - q.bp) / (q.ap + q.bp));
            halves.set(symbol, [...halves.get(symbol) ?? [], ...good]);
          }
          token = page.next_page_token;
        }
        for (const { symbol, rank } of sample) {
          const list = halves.get(symbol) ?? [];
          if (list.length) rows.push([day.slice(0, 4), when, group(rank), median(list)]);
        }
      }
    }
    await writeFile(file, JSON.stringify(rows));
  }
  const known = new Map<string, number>();
  const years = [...new Set(rows.map((r) => r[0]))].sort();
  for (const when of ["15:50", "09:35"] as const) {
    GROUPS.forEach((_, g) => {
      for (const y of years) known.set(`${y} ${when} ${g}`, mean(rows.filter((r) => r[0] === y && r[1] === when && r[2] === g).map((r) => r[3])));
    });
  }
  return {
    cost: (rank, day, when = "15:50") => (known.get(`${day.slice(0, 4)} ${when} ${group(rank)}`) ?? 0) + SLIPPAGE,
    table: (["15:50", "09:35"] as const).flatMap((when) => GROUPS.map((last, g) => `${when} up to rank ${last}`.padEnd(20) +
      years.map((y) => `${y} ${(100 * known.get(`${y} ${when} ${g}`)!).toFixed(3)}%`).join("  "))),
  };
}

// Running a book

export interface Book extends Series {
  exposure: number[];
  /** What the bets on rises and on falls earned a year, before costs, and what the costs were. */
  long: number;
  short: number;
  costs: number;
  /** Positions held on an average day. */
  positions: number;
}

/** Shares of the money by company. Below zero for a bet on a fall. */
export type Weights = ReadonlyMap<number, number>;

/**
 * Hold what `target` says from the close of each day to the next. SPY balances whatever is left
 * between rises and falls. Alpaca wants half of every position as a deposit, and that deposit is
 * the money that a book ties up.
 */
export function hold(s: Stocks, from: number, target: (day: number) => Weights, cost: Cost): Book {
  const out: Book = { days: [], returns: [], exposure: [], long: 0, short: 0, costs: 0, positions: 0 };
  let held: Weights = new Map();
  let net = 0;
  let ranks = new Map<number, number>();
  for (let d = from; d < s.days.length; d++) {
    let gain = -net * s.market[d]!;
    for (const [row, w] of held) {
      const part = w * s.moves[row]![d]!;
      gain += part;
      out[w > 0 ? "long" : "short"] += part - w * s.market[d]!;
    }
    if (s.members[d] !== s.members[d - 1]) ranks = new Map(s.members[d]!.map((row, rank) => [row, rank]));
    const next = target(d);
    let [paid, gross, after] = [0, 0, 0];
    for (const row of new Set([...held.keys(), ...next.keys()])) {
      const [old, now] = [held.get(row) ?? 0, next.get(row) ?? 0];
      paid += Math.abs(now - old) * cost(ranks.get(row) ?? COMPANIES - 1, s.days[d]!);
      gross += Math.abs(now);
      after += now;
    }
    paid += Math.abs(after - net) * SPY;
    out.days.push(s.days[d]!);
    out.returns.push(gain - paid);
    out.exposure.push((gross + Math.abs(after)) / 2);
    out.costs += paid;
    out.positions += next.size;
    [held, net] = [next, after];
  }
  const years = out.days.length / YEAR;
  for (const k of ["long", "short", "costs"] as const) out[k] /= years;
  out.positions /= out.days.length;
  return out;
}

// Idea 19

export interface EventRules {
  /** A move against the market that counts as big. */
  move: number;
  /** Trading days until a position is closed. */
  days: number;
  /** Which way to bet, seen in the direction of the move: 1 to follow it, -1 to bet against it. */
  withNews: number;
  withoutNews: number;
  /** Leave out bets against this many of the wildest companies. */
  wild?: number;
}

const SLOT = 0.02;

/** Big moves: follow them, or bet against them. */
export function events(s: Stocks, news: readonly Uint8Array[], rules: EventRules): (day: number) => Weights {
  const open = new Map<number, { side: number; until: number }>();
  return (d) => {
    for (const [row, p] of open) if (d >= p.until) open.delete(row);
    const wild = new Set(rules.wild ? wildest(s, d, rules.wild) : []);
    for (const row of s.members[d]!) {
      const move = s.moves[row]![d]! - s.market[d]!;
      if (Math.abs(move) <= rules.move) continue;
      const side = Math.sign(move) * (news[row]![d] ? rules.withNews : rules.withoutNews);
      if (side < 0 && wild.has(row)) continue;
      if (side) open.set(row, { side, until: d + rules.days });
    }
    const size = Math.min(SLOT, 1 / open.size);
    return new Map([...open].map(([row, p]) => [row, p.side * size]));
  };
}

/** The companies whose price swung most over the last three months. */
export function wildest(s: Stocks, d: number, count: number): number[] {
  const swing = (row: number) => {
    let sum = 0;
    for (let k = d - 62; k <= d; k++) sum += s.moves[row]![k]! ** 2;
    return sum;
  };
  return s.members[d]!.map((row) => [row, swing(row)] as const).sort((a, b) => b[1] - a[1]).slice(0, count).map(([row]) => row);
}

// Idea 21

/** Buy last month's night winners at the close, bet against the night losers, and close it all in the morning. */
export function nightBook(s: Stocks, from: number, count: number, cost: Cost): Book {
  const out: Book = { days: [], returns: [], exposure: [], long: 0, short: 0, costs: 0, positions: 2 * count };
  for (let d = from; d + 1 < s.days.length; d++) {
    const ranked = s.members[d]!.map((row, rank) => {
      let sum = 0;
      for (let k = d - 20; k <= d; k++) sum += s.nights[row]![k]!;
      return { row, rank, sum };
    }).sort((a, b) => b.sum - a.sum);
    const side = (list: typeof ranked) => ({
      move: mean(list.map((x) => s.nights[x.row]![d + 1]!)),
      cost: mean(list.map((x) => cost(x.rank, s.days[d]!) + cost(x.rank, s.days[d + 1]!, "09:35"))),
    });
    const [best, worst] = [side(ranked.slice(0, count)), side(ranked.slice(-count))];
    const paid = (best.cost + worst.cost) / 2;
    out.days.push(s.days[d + 1]!);
    out.returns.push((best.move - worst.move) / 2 - paid);
    out.exposure.push(0.5);
    out.long += best.move / 2;
    out.short -= worst.move / 2;
    out.costs += paid;
  }
  const years = out.days.length / YEAR;
  for (const k of ["long", "short", "costs"] as const) out[k] /= years;
  return out;
}
