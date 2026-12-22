/** Idea 15: closing values of the VIX and its three-month version, from the exchange that makes them. */

import { mkdir, readFile, writeFile } from "node:fs/promises";

const SOURCE = "https://cdn.cboe.com/api/global/us_indices/daily_prices";

/** Closing values by day. */
export async function loadIndex(name: "VIX" | "VIX3M", end: string): Promise<Map<string, number>> {
  await mkdir("data/index", { recursive: true });
  const file = `data/index/${name}-${end}.csv`;
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    const r = await fetch(`${SOURCE}/${name}_History.csv`, { signal: AbortSignal.timeout(60_000) });
    if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
    text = await r.text();
    await writeFile(file, text);
  }
  return new Map(text.trim().split("\n").slice(1).flatMap((row): [string, number][] => {
    const [date, , , , close] = row.split(",");
    const [month, day, year] = date!.split("/");
    return year ? [[`${year}-${month!.padStart(2, "0")}-${day!.padStart(2, "0")}`, Number(close)]] : [];
  }));
}

/**
 * How much of the account to bet on VIX futures, from the last closing values. Negative is a bet
 * against them. `premium` is the VIX less the recent volatility of the S&P 500, in points.
 */
export function bet(vix: number, later: number, premium: number): number {
  if (vix < later) return premium > 0 ? -vix / 100 : -vix / 200;
  return premium < 0 ? vix / 100 : 0;
}
