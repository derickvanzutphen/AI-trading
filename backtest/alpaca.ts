/** Prices of US funds from Alpaca's history of the whole market, cached on disk. */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import type { Bar } from "../src/core/intraday.ts";

/** The free plan allows 200 requests a minute, and the live desk needs some of them. */
const PER_MINUTE = 170;
const DIR = "data/stocks";
const COLUMNS = 8;
export const FIRST_YEAR = 2016;

/** One row per traded minute: day, minute of the session, open, high, low, close, vwap, volume. */
export interface Minutes {
  symbol: string;
  rows: Float64Array;
}

interface RawBar { t: string; o: number; h: number; l: number; c: number; vw: number; v: number }

interface Page { bars: Record<string, RawBar[]> | null; next_page_token: string | null }

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
let slot = 0;

async function get<T>(url: string, query: Record<string, string>): Promise<T> {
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
    if (attempt === 6 || (r instanceof Response && r.status !== 429 && r.status < 500)) {
      throw new Error(`Alpaca: ${problem}`);
    }
    // The limit is counted per minute, so a short pause would only fail again.
    slot = Math.max(slot, Date.now() + 30_000);
  }
}

async function bars(symbols: readonly string[], timeframe: string, start: string, end: string) {
  const out = new Map<string, RawBar[]>(symbols.map((s) => [s, []]));
  for (let token: string | null = ""; token !== null;) {
    const page: Page = await get<Page>("https://data.alpaca.markets/v2/stocks/bars", {
      symbols: symbols.join(","), timeframe, start, end, feed: "sip", adjustment: "all",
      limit: "10000", ...(token && { page_token: token }),
    });
    for (const [s, rows] of Object.entries(page.bars ?? {})) out.get(s)!.push(...rows);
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
