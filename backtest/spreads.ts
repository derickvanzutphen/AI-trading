/**
 * What it really costs to trade the leveraged funds, from historical quotes of the whole market.
 *
 * One day in every second month, at three times of the day. Half the spread is what a market order
 * pays on top of the middle price.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { mean, median } from "../src/core/stats.ts";
import { newYorkTime } from "../src/live/alpaca.ts";
import { get, loadCalendar } from "./alpaca.ts";

const TIMES = ["10:01", "12:31", "15:31"];
/** Slippage and the regulatory fee on sales. */
const SLIPPAGE = 0.0001;

interface Quotes { quotes: Record<string, { bp: number; ap: number }[]> | null }

export type Years = Map<string, number>;

/** Half the spread by fund and year, as a share of the price. `from` skips the time before a fund existed. */
export async function halfSpreads(funds: readonly string[], end: string, from = "2016"): Promise<Map<string, Years>> {
  await mkdir("data/spreads", { recursive: true });
  const seen = new Set<string>();
  const days = [...(await loadCalendar(end)).keys()].filter((d) => {
    const month = d.slice(0, 7);
    const first = d >= from && Number(d.slice(5, 7)) % 2 === 1 && Number(d.slice(8)) >= 10 && !seen.has(month);
    if (first) seen.add(month);
    return first;
  });
  return new Map(await Promise.all(funds.map(async (fund): Promise<[string, Years]> => {
    const file = `data/spreads/${fund}-${from}-${end}.json`;
    let rows: [string, number][];
    try {
      rows = JSON.parse(await readFile(file, "utf8")) as [string, number][];
    } catch {
      rows = [];
      for (const day of days) {
        await Promise.all(TIMES.map(async (time) => {
          const at = newYorkTime(day, time);
          const page = await get<Quotes>("https://data.alpaca.markets/v2/stocks/quotes", {
            symbols: fund, start: new Date(at).toISOString(), end: new Date(at + 60_000).toISOString(),
            feed: "sip", limit: "500",
          });
          const halves = (page.quotes?.[fund] ?? []).filter((q) => q.bp > 0 && q.ap > q.bp)
            .map((q) => (q.ap - q.bp) / (q.ap + q.bp));
          if (halves.length) rows.push([day.slice(0, 4), median(halves)]);
        }));
      }
      await writeFile(file, JSON.stringify(rows));
    }
    const years = [...new Set(rows.map(([y]) => y))].sort();
    return [fund, new Map(years.map((y) => [y, mean(rows.filter((r) => r[0] === y).map((r) => r[1]))]))];
  })));
}

/** The cost of one trade in a fund on a day. Years without quotes get the average of the others. */
export const costOf = (half: ReadonlyMap<string, Years>) => (fund: string, day: string): number =>
  (half.get(fund)!.get(day.slice(0, 4)) ?? mean([...half.get(fund)!.values()])) + SLIPPAGE;
