/**
 * What it really costs to trade the leveraged funds, from historical quotes of the whole market.
 *
 * One day in every second month since 2016, at three times of the day. Half the spread is what a
 * market order pays on top of the middle price.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { median } from "../src/core/stats.ts";
import { newYorkTime } from "../src/live/alpaca.ts";
import { get, loadCalendar } from "./alpaca.ts";

const TIMES = ["10:01", "12:31", "15:31"];

interface Quotes { quotes: Record<string, { bp: number; ap: number }[]> | null }

/** Half the spread by fund and year, as a share of the price. Funds that are new have fewer years. */
export async function halfSpreads(
  symbols: readonly string[], end: string, from = "2016",
): Promise<Map<string, Map<string, number>>> {
  await mkdir("data/stocks", { recursive: true });
  const file = `data/stocks/spreads-${symbols.join("-")}-${end}.json`;
  let rows: [string, string, number][];
  try {
    rows = JSON.parse(await readFile(file, "utf8")) as [string, string, number][];
  } catch {
    const seen = new Set<string>();
    const days = [...(await loadCalendar(end)).keys()].filter((d) => {
      const month = d.slice(0, 7);
      const first = d >= from && Number(d.slice(5, 7)) % 2 === 1 && Number(d.slice(8)) >= 10 && !seen.has(month);
      if (first) seen.add(month);
      return first;
    });
    const jobs = symbols.flatMap((s) => days.flatMap((d) => TIMES.map((time) => [s, d, time] as const)));
    rows = [];
    await Promise.all(Array.from({ length: 6 }, async () => {
      for (let job = jobs.pop(); job; job = jobs.pop()) {
        const [symbol, day, time] = job;
        const at = newYorkTime(day, time);
        const page = await get<Quotes>("https://data.alpaca.markets/v2/stocks/quotes", {
          symbols: symbol, start: new Date(at).toISOString(), end: new Date(at + 60_000).toISOString(),
          feed: "sip", limit: "500",
        });
        const halves = (page.quotes?.[symbol] ?? []).filter((q) => q.bp > 0 && q.ap > q.bp)
          .map((q) => (q.ap - q.bp) / (q.ap + q.bp));
        if (halves.length) rows.push([symbol, day, median(halves)]);
      }
    }));
    await writeFile(file, JSON.stringify(rows));
  }
  const out = new Map<string, Map<string, number>>();
  for (const symbol of symbols) {
    const years = new Map<string, number[]>();
    for (const [s, day, half] of rows) {
      if (s === symbol) years.set(day.slice(0, 4), [...years.get(day.slice(0, 4)) ?? [], half]);
    }
    out.set(symbol, new Map([...years].sort().map(([y, h]) => [y, h.reduce((a, b) => a + b, 0) / h.length])));
  }
  return out;
}
