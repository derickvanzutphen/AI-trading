/**
 * Idea 14: day trade the companies with the most unusual volume of the morning, up and down.
 *
 * After Zarattini, Barbon and Aziz, "A Profitable Day Trading Strategy For The U.S. Equity Market"
 * (2024). Prices are as they were printed at the time, because a later split would turn a penny
 * stock into one that opens above $5.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { mean, median } from "../src/core/stats.ts";
import { newYorkTime } from "../src/live/alpaca.ts";
import { bars, DIR, get } from "./alpaca.ts";

export type Feed = "sip" | "iex";
type Side = 1 | -1;

export const RULES = {
  /** The first minutes that set the direction and the range. */
  opening: 5,
  /** Days that tell what is normal. */
  days: 14,
  price: 5,
  shares: 1_000_000,
  /** Dollars that the stock moves on an average day. */
  range: 0.5,
  /** Volume of the opening against its average. */
  volume: 1,
  picks: 20,
  /** The stop, as a share of the average daily range. */
  stop: 0.1,
  /** Share of its part of the money that a stock loses at the stop, and how often that part may be borrowed. */
  risk: 0.01,
  leverage: 4,
};

/** A company that may take part today. */
interface Candidate { row: number; range: number }

/** The first five minutes of one stock. */
interface Opening { open: number; high: number; low: number; close: number; shares: number }

export interface Pick extends Opening { row: number; range: number; side: Side }

export interface History {
  symbols: string[];
  days: string[];
  /** Columns by symbol: open, high, low, close and shares, as printed. */
  printed: Float32Array[][];
  /** Close with later splits and dividends taken out, by symbol. */
  adjusted: Float32Array[];
}

/** Who may take part on each day. Only yesterday's bars and today's opening price are used. */
export function candidates(h: History): Candidate[][] {
  const out: Candidate[][] = h.days.map(() => []);
  h.symbols.forEach((_, row) => {
    const [open, high, low, close, shares] = h.printed[row] as [Float32Array, Float32Array, Float32Array, Float32Array, Float32Array];
    const adjusted = h.adjusted[row]!;
    const factor = Float64Array.from(close, (c, d) => adjusted[d]! / c);
    for (let d = RULES.days + 1; d < h.days.length; d++) {
      if (!(open[d]! > RULES.price) || !factor[d]) continue;
      let [range, traded] = [0, 0];
      for (let k = d - RULES.days; k < d; k++) {
        const before = close[k - 1]! * factor[k - 1]!;
        range += (Math.max(before, high[k]! * factor[k]!) - Math.min(before, low[k]! * factor[k]!)) / RULES.days;
        traded += (shares[k]! * factor[d]!) / factor[k]! / RULES.days;
      }
      range /= factor[d]!;
      if (range > RULES.range && traded >= RULES.shares) out[d]!.push({ row, range });
    }
  });
  return out;
}

const read = async (file: string) => {
  const raw = await readFile(file);
  return new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
};
const write = (file: string, x: Float32Array) => writeFile(file, new Uint8Array(x.buffer, x.byteOffset, x.byteLength));
const iso = (day: string, minute: number) => new Date(newYorkTime(day, "09:30") + minute * 60_000 - 1000).toISOString();
const start = (day: string) => new Date(newYorkTime(day, "09:30")).toISOString();

/** How many symbols fit in one request. It halves when Alpaca says that the address is too long. */
let fits = 1500;

async function openingBars(symbols: string[], day: string, feed: Feed): Promise<Map<string, Opening>> {
  const out = new Map<string, Opening>();
  for (let i = 0; i < symbols.length;) {
    const part = symbols.slice(i, i + fits);
    try {
      const found = await bars(part, "5Min", start(day), iso(day, RULES.opening), { feed, adjustment: "raw" });
      for (const [s, [b]] of found) if (b) out.set(s, { open: b.o, high: b.h, low: b.l, close: b.c, shares: b.v });
      i += part.length;
    } catch (error) {
      if (!/\b(414|431|400|413)\b/.test(String(error)) || part.length < 50) throw error;
      fits = Math.ceil(part.length / 2);
      console.log(`  ${part.length} symbols don't fit in one request, trying ${fits}: ${String(error).slice(0, 120)}`);
    }
  }
  return out;
}

/** Runs a job for every item, a few at the same time. */
async function each<T>(items: readonly T[], work: (item: T) => Promise<void>, together = 6) {
  let next = 0;
  await Promise.all(Array.from({ length: together }, async () => {
    for (let i = next++; i < items.length; i = next++) await work(items[i]!);
  }));
}

/** The openings of every company that takes part on a day or in the two weeks after it, by day and row. */
export async function openings(h: History, who: Candidate[][], feed: Feed, from: string): Promise<Map<number, Opening>[]> {
  await mkdir(`${DIR}/openings`, { recursive: true });
  const row = new Map(h.symbols.map((s, i) => [s, i]));
  const out: Map<number, Opening>[] = h.days.map(() => new Map());
  for (const year of [...new Set(h.days.map((d) => d.slice(0, 4)))]) {
    const days = h.days.flatMap((d, i) => (d.startsWith(year) && d >= from ? [i] : []));
    if (!days.length) continue;
    const file = `${DIR}/openings/${feed}-${year}-${h.days.at(-1)}`;
    let names: string[];
    let rows: Float32Array;
    try {
      names = JSON.parse(await readFile(`${file}.json`, "utf8")) as string[];
      rows = await read(`${file}.bin`);
    } catch {
      names = h.symbols;
      const found: number[] = [];
      await each(days, async (d) => {
        const wanted = new Set(who.slice(d, d + RULES.days + 1).flat().map((c) => c.row));
        for (const [s, o] of await openingBars([...wanted].map((r) => h.symbols[r]!), h.days[d]!, feed)) {
          found.push(d, row.get(s)!, o.open, o.high, o.low, o.close, o.shares);
        }
      });
      rows = Float32Array.from(found);
      await write(`${file}.bin`, rows);
      await writeFile(`${file}.json`, JSON.stringify(names));
      console.log(`  openings ${feed} ${year}: ${rows.length / 7} downloaded`);
    }
    for (let i = 0; i < rows.length; i += 7) {
      const at = row.get(names[rows[i + 1]!]!);
      const [open, high, low, close, shares] = rows.subarray(i + 2, i + 7);
      if (at !== undefined) out[rows[i]!]!.set(at, { open: open!, high: high!, low: low!, close: close!, shares: shares! });
    }
  }
  return out;
}

/** The busiest companies of a morning, against their own openings of the days before. */
export function pick(who: Candidate[], found: Map<number, Opening>[], day: number): Pick[] {
  const busy = who.flatMap(({ row, range }) => {
    const now = found[day]!.get(row);
    if (!now) return [];
    let [normal, seen] = [0, 0];
    for (let k = day - RULES.days; k < day; k++) {
      normal += (found[k]?.get(row)?.shares ?? 0) / RULES.days;
      seen += Number(found[k]?.has(row));
    }
    // A stock that hardly ever trades in the opening has no normal to compare with.
    if (seen < RULES.days / 2) return [];
    const side = Math.sign(now.close - now.open);
    return [{ ...now, row, range, side: side as Side, times: now.shares / normal }];
  }).filter((c) => c.times >= RULES.volume);
  return busy.sort((a, b) => b.times - a.times).slice(0, RULES.picks).filter((c) => c.side);
}

/** Minutes of a session, and the columns that are kept: open, high, low and close. */
const LENGTH = 390;
const WIDTH = LENGTH * 4;

/** Minute prices of the chosen stocks, year by year. A minute without a trade is NaN. */
export async function paths(h: History, year: string, chosen: ReadonlyMap<number, readonly number[]>) {
  await mkdir(`${DIR}/paths`, { recursive: true });
  const file = `${DIR}/paths/${year}-${h.days.at(-1)}`;
  const key = (d: number, r: number) => `${h.days[d]} ${h.symbols[r]}`;
  let index: string[] = [];
  let data: Float32Array = new Float32Array(0);
  try {
    index = JSON.parse(await readFile(`${file}.json`, "utf8")) as string[];
    data = await read(`${file}.bin`);
  } catch { /* nothing downloaded yet */ }
  const have = new Set(index);
  const missing = [...chosen].map(([d, rows]) => [d, rows.filter((r) => !have.has(key(d, r)))] as const).filter(([, r]) => r.length);
  if (missing.length) {
    const pieces: Float32Array[] = [data];
    await each(missing, async ([d, rows]) => {
      const day = h.days[d]!;
      const found = await bars(rows.map((r) => h.symbols[r]!), "1Min", start(day), iso(day, LENGTH), { adjustment: "raw" });
      const open = newYorkTime(day, "09:30");
      const block = new Float32Array(rows.length * WIDTH).fill(NaN);
      rows.forEach((r, i) => {
        for (const b of found.get(h.symbols[r]!) ?? []) {
          const m = (Date.parse(b.t) - open) / 60_000;
          if (m >= 0 && m < LENGTH) block.set([b.o, b.h, b.l, b.c], i * WIDTH + m * 4);
        }
      });
      // No other download can come between these two lines.
      index.push(...rows.map((r) => key(d, r)));
      pieces.push(block);
    });
    data = new Float32Array(pieces.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of pieces) {
      data.set(p, at);
      at += p.length;
    }
    await write(`${file}.bin`, data);
    await writeFile(`${file}.json`, JSON.stringify(index));
    console.log(`  minutes of ${year}: ${missing.reduce((n, [, r]) => n + r.length, 0)} stock days downloaded`);
  }
  const at = new Map(index.map((k, i) => [k, i]));
  return (d: number, r: number) => {
    const i = at.get(key(d, r));
    return i === undefined ? null : data.subarray(i * WIDTH, (i + 1) * WIDTH);
  };
}

export interface Trade {
  day: string;
  symbol: string;
  side: Side;
  /** Minutes since the open. */
  in: number;
  out: number;
  entry: number;
  exit: number;
  /** Size as a share of the account. */
  weight: number;
  stopped: boolean;
}

/** One stock on one day: wait for the price to leave the opening range, then hold until the stop or the end. */
export function follow(
  path: Float32Array, side: Side, trigger: number, distance: number, first: number, end: number,
): Omit<Trade, "day" | "symbol" | "side" | "weight"> | null {
  const at = (m: number, column: number) => path[m * 4 + column]!;
  // Whether a price is on the far side of a level, seen in the direction of the trade.
  const beyond = (price: number, level: number) => side * (price - level) >= 0;
  let [entry, minute, last] = [NaN, 0, NaN];
  for (let m = first; m <= end; m++) {
    if (Number.isNaN(at(m, 3))) continue;
    last = at(m, 3);
    if (Number.isNaN(entry)) {
      if (m === end || !beyond(at(m, side === 1 ? 1 : 2), trigger)) continue;
      // A jump over the trigger fills at the worse price.
      entry = beyond(at(m, 0), trigger) ? at(m, 0) : trigger;
      minute = m;
      // Within the minute of the entry, only its last price is sure to come after it.
      if (!beyond(last, entry - side * distance)) return { in: m, out: m, entry, exit: entry - side * distance, stopped: true };
      continue;
    }
    const stop = entry - side * distance;
    if (!beyond(at(m, side === 1 ? 2 : 1), stop)) {
      return { in: minute, out: m, entry, exit: beyond(at(m, 0), stop) ? stop : at(m, 0), stopped: true };
    }
  }
  return Number.isNaN(entry) ? null : { in: minute, out: end, entry, exit: last, stopped: false };
}

/** Half the quoted spread, as a share of the price, in the minute that starts at `minute`. */
export async function quoted(symbol: string, day: string, minute: number): Promise<number | null> {
  const from = newYorkTime(day, "09:30") + minute * 60_000;
  const page = await get<{ quotes: Record<string, { bp: number; ap: number }[]> | null }>(
    "https://data.alpaca.markets/v2/stocks/quotes", {
      symbols: symbol, start: new Date(from).toISOString(), end: new Date(from + 60_000).toISOString(), feed: "sip", limit: "500",
    });
  const halves = (page.quotes?.[symbol] ?? []).filter((q) => q.bp > 0 && q.ap > q.bp).map((q) => (q.ap - q.bp) / (q.ap + q.bp));
  return halves.length ? median(halves) : null;
}

/** What it costs to get in and out, by year, from quotes at the time of a sample of the trades. */
export async function spreads(trades: readonly Trade[], sample: number) {
  const file = `${DIR}/busiest-spreads-${trades.length}-${sample}.json`;
  let rows: [string, "in" | "out", number][] = [];
  try {
    rows = JSON.parse(await readFile(file, "utf8")) as typeof rows;
  } catch {
    const step = trades.length / sample;
    const some = Array.from({ length: sample }, (_, i) => trades[Math.floor(i * step)]!);
    await each(some, async (t) => {
      for (const when of ["in", "out"] as const) {
        const half = await quoted(t.symbol, t.day, t[when]);
        if (half !== null) rows.push([t.day.slice(0, 4), when, half]);
      }
    });
    await writeFile(file, JSON.stringify(rows));
  }
  const of = (when: "in" | "out", year?: string) => rows.filter((r) => r[1] === when && (!year || r[0] === year)).map((r) => r[2]);
  const years = [...new Set(rows.map((r) => r[0]))].sort();
  return {
    years: years.map((y) => [y, mean(of("in", y)), mean(of("out", y))] as const),
    cost: (when: "in" | "out", day: string) => mean(of(when, day.slice(0, 4)).length ? of(when, day.slice(0, 4)) : of(when)),
  };
}
