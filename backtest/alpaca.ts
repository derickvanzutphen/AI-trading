/** Prices of US funds from Alpaca's history of the whole market, cached on disk. */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import type { Bar } from "../src/core/intraday.ts";
import type { Asset } from "./stocks.ts";

/** The free plan allows 200 requests a minute, and the live desk needs some of them. */
const PER_MINUTE = Number(process.env["PER_MINUTE"] ?? 170);
export const DIR = "data/stocks";
const COLUMNS = 8;
export const FIRST_YEAR = 2016;

/** One row per traded minute: day, minute of the session, open, high, low, close, vwap, volume. */
export interface Minutes {
  symbol: string;
  rows: Float64Array;
}

export interface RawBar { t: string; o: number; h: number; l: number; c: number; vw: number; v: number }

interface Page { bars: Record<string, RawBar[]> | null; next_page_token: string | null }

/** A stock or fund, and whether it still trades. */
export interface Listing extends Asset { status: string; tradable: boolean }

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
let slot = 0;

export async function get<T>(url: string, query: Record<string, string>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const now = Date.now();
    slot = Math.max(slot, now) + 60_000 / PER_MINUTE;
    await sleep(slot - now);
    const r = await fetch(`${url}?${new URLSearchParams(query)}`, {
      headers: {
        "APCA-API-KEY-ID": process.env["ALPACA_KEY_ID"]!.trim(),
        "APCA-API-SECRET-KEY": process.env["ALPACA_SECRET_KEY"]!.trim(),
      },
      signal: AbortSignal.timeout(60_000),
    }).catch((error: unknown) => error as Error);
    if (r instanceof Response && r.ok) return await r.json() as T;
    const problem = r instanceof Response ? `${r.status} ${(await r.text()).slice(0, 200)}` : r.message;
    // One unknown symbol spoils the whole request, so ask again without it.
    const unknown = /invalid symbol: ([^\s"]+)/.exec(problem)?.[1];
    const left = query["symbols"]?.split(",").filter((s) => s !== unknown) ?? [];
    if (unknown && left.length) {
      query = { ...query, symbols: left.join(",") };
      continue;
    }
    if (attempt === 6 || (r instanceof Response && r.status !== 429 && r.status < 500)) {
      throw new Error(`Alpaca: ${problem}`);
    }
    // The limit is counted per minute, so a short pause would only fail again.
    slot = Math.max(slot, Date.now() + 30_000);
  }
}

/** Every bar of a few symbols. Adjusted for splits and dividends, unless told otherwise. */
export async function bars(
  symbols: readonly string[], timeframe: string, start: string, end: string,
  { feed = "sip", adjustment = "all" }: { feed?: "sip" | "iex"; adjustment?: "all" | "raw" } = {},
) {
  const out = new Map<string, RawBar[]>(symbols.map((s) => [s, []]));
  for (let token: string | null = ""; token !== null;) {
    const page: Page = await get<Page>("https://data.alpaca.markets/v2/stocks/bars", {
      symbols: symbols.join(","), timeframe, start, end, feed, adjustment,
      limit: "10000", ...(token && { page_token: token }),
    });
    for (const [s, rows] of Object.entries(page.bars ?? {})) out.get(s)?.push(...rows);
    token = page.next_page_token;
  }
  return out;
}

const DAY = 86_400_000;
const OPEN = 9.5 * 60;
const clock = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", hourCycle: "h23", hour: "numeric",
});

/** Minutes that New York is behind UTC. It changes on Sundays, so noon speaks for the whole day. */
function behind(day: number): number {
  return (12 - Number(clock.format(day * DAY + 12 * 3_600_000))) * 60;
}

async function year(symbol: string, y: number, end: string): Promise<Float64Array> {
  const file = `${DIR}/${symbol}-${y}-${end}.bin`;
  try {
    const raw = await readFile(file);
    return new Float64Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  } catch { /* not downloaded yet */ }
  const last = `${y}-12-31` < end ? `${y}-12-31` : end;
  const raw = (await bars([symbol], "1Min", `${y}-01-01`, last)).get(symbol)!;
  const rows: number[] = [];
  const offsets = new Map<number, number>();
  for (const b of raw) {
    const at = Date.parse(b.t);
    const day = Math.floor(at / DAY);
    if (!offsets.has(day)) offsets.set(day, behind(day));
    const minute = (at - day * DAY) / 60_000 - offsets.get(day)! - OPEN;
    if (minute >= 0 && minute < 390) rows.push(day, minute, b.o, b.h, b.l, b.c, b.vw, b.v);
  }
  const packed = Float64Array.from(rows);
  await writeFile(file, new Uint8Array(packed.buffer));
  console.log(`${symbol} ${y}: ${raw.length} minutes downloaded`);
  return packed;
}

/** Regular-session minutes since 2016, adjusted for splits and dividends. */
export async function loadMinutes(symbols: readonly string[], end: string): Promise<Minutes[]> {
  await mkdir(DIR, { recursive: true });
  const years = Array.from({ length: Number(end.slice(0, 4)) - FIRST_YEAR + 1 }, (_, i) => FIRST_YEAR + i);
  const jobs = symbols.flatMap((symbol) => years.map((y) => ({ symbol, y })));
  const parts = new Map<string, Float64Array>();
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      parts.set(`${job.symbol} ${job.y}`, await year(job.symbol, job.y, end));
    }
  }));
  return symbols.map((symbol) => {
    const pieces = years.map((y) => parts.get(`${symbol} ${y}`)!);
    const rows = new Float64Array(pieces.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of pieces) {
      rows.set(p, at);
      at += p.length;
    }
    return { symbol, rows };
  });
}

/** Every stock and fund that has traded in the US, including those that were later delisted. */
export async function listings(): Promise<Listing[]> {
  await mkdir(DIR, { recursive: true });
  const file = `${DIR}/assets.json`;
  let all: Listing[];
  try {
    all = JSON.parse(await readFile(file, "utf8")) as Listing[];
  } catch {
    const lists = await Promise.all(["active", "inactive"].map((status) => get<Listing[]>(
      "https://paper-api.alpaca.markets/v2/assets", { status, asset_class: "us_equity" })));
    all = lists.flat().map(({ symbol, name, exchange, status, tradable }) =>
      ({ symbol, name, exchange, status, tradable }));
    await writeFile(file, JSON.stringify(all));
  }
  return all;
}

export interface Table {
  symbols: string[];
  days: string[];
  /** open[symbol][day], NaN when it didn't trade. */
  open: Float32Array[];
  close: Float32Array[];
  /** Dollars traded, zero when it didn't trade. */
  dollars: Float32Array[];
}

/** Daily columns of thousands of symbols, side by side, cached in batches. */
async function columns(
  symbols: readonly string[], days: readonly string[], end: string,
  { folder, adjustment, blanks, read }: {
    folder: string; adjustment: "all" | "raw"; blanks: number[]; read: (b: RawBar) => number[];
  },
): Promise<Map<string, Float32Array[]>> {
  await mkdir(`${DIR}/${folder}`, { recursive: true });
  const at = new Map(days.map((d, i) => [d, i]));
  const width = blanks.length + 1;
  const batches: string[][] = [];
  for (let i = 0; i < symbols.length; i += 60) batches.push(symbols.slice(i, i + 60));
  const found = new Map<string, Float32Array[]>();
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let batch = batches.pop(); batch; batch = batches.pop()) {
      const file = `${DIR}/${folder}/${batch[0]}-${batch.at(-1)}-${batch.length}-${end}`;
      let names: [string, number][];
      let values: Float32Array;
      try {
        names = JSON.parse(await readFile(`${file}.json`, "utf8")) as [string, number][];
        const raw = await readFile(`${file}.bin`);
        values = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
      } catch {
        const found = await bars(batch, "1Day", `${FIRST_YEAR}-01-01`, end, { adjustment });
        const rows = [...found].map(([s, r]) => [s, r.flatMap((b) => {
          const d = at.get(b.t.slice(0, 10));
          return d === undefined ? [] : [d, ...read(b)];
        })] as const);
        names = rows.map(([s, r]) => [s, r.length]);
        values = Float32Array.from(rows.flatMap(([, r]) => r));
        await writeFile(`${file}.bin`, new Uint8Array(values.buffer));
        await writeFile(`${file}.json`, JSON.stringify(names));
      }
      let from = 0;
      for (const [s, length] of names) {
        const r = values.subarray(from, from + length);
        from += length;
        if (!length) continue;
        const filled = blanks.map((blank) => new Float32Array(days.length).fill(blank));
        for (let i = 0; i < length; i += width) filled.forEach((c, j) => { c[r[i]!] = r[i + 1 + j]!; });
        found.set(s, filled);
      }
    }
  }));
  return found;
}

/** Daily prices of thousands of symbols. */
export async function loadTable(symbols: readonly string[], days: readonly string[], end: string): Promise<Table> {
  const found = await columns(symbols, days, end, {
    folder: "daily", adjustment: "all", blanks: [NaN, NaN, 0], read: (b) => [b.o, b.c, b.vw * b.v],
  });
  const names = [...found.keys()].sort();
  return {
    symbols: names, days: [...days], open: names.map((s) => found.get(s)![0]!),
    close: names.map((s) => found.get(s)![1]!), dollars: names.map((s) => found.get(s)![2]!),
  };
}

/** Daily bars as they were printed at the time: open, high, low, close and shares, by symbol. */
export const loadPrinted = (symbols: readonly string[], days: readonly string[], end: string) =>
  columns(symbols, days, end, {
    folder: "printed", adjustment: "raw", blanks: [NaN, NaN, NaN, NaN, 0], read: (b) => [b.o, b.h, b.l, b.c, b.v],
  });

/**
 * Half-hour bars in US hours as the live desk sees them, keyed by day. Coins trade on Alpaca's own
 * market, and today's prices of funds come from IEX, the one exchange the free plan shows live.
 */
export async function loadLiveBars(
  symbol: string, from: string, end: string, calendar: ReadonlyMap<string, number>,
): Promise<Map<string, Bar[]>> {
  await mkdir(DIR, { recursive: true });
  const coin = symbol.includes("/");
  const file = `${DIR}/${symbol.replace("/", "")}-30min-${from}-${end}.json`;
  let raw: RawBar[] = [];
  try {
    raw = JSON.parse(await readFile(file, "utf8")) as RawBar[];
  } catch {
    for (let token: string | null = ""; token !== null;) {
      const page: Page = await get<Page>(`https://data.alpaca.markets/${coin ? "v1beta3/crypto/us" : "v2/stocks"}/bars`, {
        symbols: symbol, timeframe: "30Min", start: from, end, limit: "10000",
        ...(!coin && { feed: "iex", adjustment: "all" }), ...(token && { page_token: token }),
      });
      raw.push(...page.bars?.[symbol] ?? []);
      token = page.next_page_token;
    }
    await writeFile(file, JSON.stringify(raw));
  }
  const out = new Map<string, Bar[]>();
  for (const b of raw) {
    const at = Date.parse(b.t);
    const day = b.t.slice(0, 10);
    const minute = (at % DAY) / 60_000 - behind(Math.floor(at / DAY)) - OPEN;
    if (minute < 0 || minute >= (calendar.get(day) ?? 0)) continue;
    const end = OPEN + minute + 30;
    const mark = `${String(Math.floor(end / 60)).padStart(2, "0")}:${String(end % 60).padStart(2, "0")}`;
    out.set(day, [...out.get(day) ?? [], { day, mark, open: b.o, close: b.c, vwap: b.vw, volume: b.v }]);
  }
  return out;
}

/** Daily closes, adjusted for splits and dividends, keyed by day. */
export async function loadDaily(symbols: readonly string[], end: string) {
  await mkdir(DIR, { recursive: true });
  const out = new Map<string, Map<string, number>>();
  for (const symbol of symbols) {
    const file = `${DIR}/${symbol}-daily-${end}.json`;
    let rows: [string, number][];
    try {
      rows = JSON.parse(await readFile(file, "utf8")) as [string, number][];
    } catch {
      const raw = (await bars([symbol], "1Day", `${FIRST_YEAR}-01-01`, end)).get(symbol)!;
      rows = raw.map((b) => [b.t.slice(0, 10), b.c]);
      await writeFile(file, JSON.stringify(rows));
    }
    out.set(symbol, new Map(rows));
  }
  return out;
}

/** Every trading day and its length in minutes: 390, or 210 on a half day. */
export async function loadCalendar(end: string): Promise<Map<string, number>> {
  await mkdir(DIR, { recursive: true });
  const file = `${DIR}/calendar-${end}.json`;
  try {
    return new Map(JSON.parse(await readFile(file, "utf8")) as [string, number][]);
  } catch { /* not downloaded yet */ }
  const days = await get<{ date: string; open: string; close: string }[]>(
    "https://paper-api.alpaca.markets/v2/calendar", { start: `${FIRST_YEAR}-01-01`, end });
  const minutes = (time: string) => 60 * Number(time.slice(0, 2)) + Number(time.slice(3, 5));
  const rows = days.map((d) => [d.date, minutes(d.close) - minutes(d.open)] as [string, number]);
  await writeFile(file, JSON.stringify(rows));
  return new Map(rows);
}

/** A trading day, with a price for every minute. A minute without a trade keeps the last price. */
export interface Session {
  day: string;
  /** 390 minutes, or 210 on a half day. */
  length: number;
  open: number;
  /** Price at the end of each minute. */
  close: Float64Array;
  high: Float64Array;
  low: Float64Array;
  /** Dollars traded up to the end of each minute, and shares. */
  dollars: Float64Array;
  shares: Float64Array;
}

export function sessions({ rows }: Minutes, calendar: ReadonlyMap<string, number>): Session[] {
  const out: Session[] = [];
  for (let start = 0, stop = 0; start < rows.length; start = stop) {
    while (stop < rows.length && rows[stop] === rows[start]) stop += COLUMNS;
    const day = new Date(rows[start]! * DAY).toISOString().slice(0, 10);
    const length = calendar.get(day);
    if (!length) continue;
    const s: Session = {
      day, length, open: rows[start + 2]!,
      close: new Float64Array(length), high: new Float64Array(length),
      low: new Float64Array(length), dollars: new Float64Array(length),
      shares: new Float64Array(length),
    };
    let row = start;
    let price = s.open;
    let dollars = 0;
    let shares = 0;
    for (let m = 0; m < length; m++) {
      let [high, low] = [price, price];
      if (row < stop && rows[row + 1] === m) {
        [high, low, price] = [rows[row + 3]!, rows[row + 4]!, rows[row + 5]!];
        dollars += rows[row + 6]! * rows[row + 7]!;
        shares += rows[row + 7]!;
        row += COLUMNS;
      }
      s.close[m] = price;
      s.high[m] = high;
      s.low[m] = low;
      s.dollars[m] = dollars;
      s.shares[m] = shares;
    }
    out.push(s);
  }
  return out;
}

/** The half-hour bars that the day-trading rules read. */
export function halfHours(s: Session): Bar[] {
  return Array.from({ length: s.length / 30 }, (_, i) => {
    const [from, to] = [i * 30 - 1, i * 30 + 29];
    const shares = s.shares[to]! - (s.shares[from] ?? 0);
    const end = OPEN + to + 1;
    return {
      day: s.day, mark: `${String(Math.floor(end / 60)).padStart(2, "0")}:${end % 60 ? "30" : "00"}`,
      open: from < 0 ? s.open : s.close[from]!, close: s.close[to]!, volume: shares,
      vwap: shares ? (s.dollars[to]! - (s.dollars[from] ?? 0)) / shares : s.close[to]!,
    };
  });
}
