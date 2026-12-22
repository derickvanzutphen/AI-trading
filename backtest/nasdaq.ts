/** The Nasdaq pod on real half-hour prices from the whole US market, 2016 to today. */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { type Bar, groupByDay, type Side } from "../src/core/intraday.ts";
import { choose, holdings, type NasdaqRules, prepare, type Setup } from "../src/core/nasdaq.ts";
import { type Alpaca, newYorkTime } from "../src/live/alpaca.ts";
import type { Market, Strategy } from "./engine.ts";

/** Half the usual spread, slippage and regulatory fees. Alpaca charges no commission on stocks. */
export const COST = 0.0003;

export interface Sessions {
  signal: Bar[][];
  up: Map<string, number>;
  down: Map<string, number>;
}

export async function load(
  alpaca: Alpaca, rules: NasdaqRules & { signal: string }, end: string,
): Promise<Sessions> {
  await mkdir("data/stocks", { recursive: true });
  const read = async (symbol: string): Promise<Bar[]> => {
    const file = `data/stocks/${symbol}-${end}.json`;
    try {
      return JSON.parse(await readFile(file, "utf8")) as Bar[];
    } catch { /* not downloaded yet */ }
    const bars = await alpaca.halfHours(symbol, "2016-01-01", end, "sip");
    await writeFile(file, JSON.stringify(bars));
    return bars;
  };
  const [signal, up, down] = await Promise.all([rules.signal, rules.up, rules.down].map(read));
  const closes = (bars: Bar[]) => new Map(bars.map((b) => [`${b.day} ${b.mark}`, b.close]));
  return { signal: groupByDay(signal!), up: closes(up!), down: closes(down!) };
}

/** A half-hour timeline with the two funds, tradable only while the market is open. */
export function market(sessions: Sessions, rules: NasdaqRules): Market & { bars: Bar[][] } {
  const time: number[] = [];
  const bars: Bar[][] = [];
  const up: number[] = [];
  const down: number[] = [];
  for (const session of sessions.signal) {
    session.forEach((bar, i) => {
      const key = `${bar.day} ${bar.mark}`;
      time.push(newYorkTime(bar.day, bar.mark));
      bars.push(session.slice(0, i + 1));
      up.push(sessions.up.get(key) ?? up.at(-1) ?? NaN);
      down.push(sessions.down.get(key) ?? down.at(-1) ?? NaN);
    });
  }
  return {
    symbols: [rules.up, rules.down], time, bars, cost: [COST, COST],
    price: [Float64Array.from(up), Float64Array.from(down)],
  };
}

export function strategy(sessions: Sessions, bars: readonly Bar[][], rules: NasdaqRules): Strategy {
  const length = new Map(sessions.signal.map((s) => [s[0]!.day, s.length]));
  const at = new Map(sessions.signal.map((s, i) => [s[0]!.day, i]));
  let side: Side = 0;
  let setup: Setup | null = null;
  return (t) => {
    const today = bars[t]!;
    const { day, close } = today.at(-1)!;
    if (today.length === 1) {
      const d = at.get(day)!;
      setup = prepare(sessions.signal.slice(Math.max(0, d - rules.noiseDays - 1), d).flat(), rules);
      side = 0;
    }
    if (!setup) return [null, null];
    const next = today.length === length.get(day) ? 0 : choose(side, today, close, setup);
    // Size is set when a trade is opened and left alone until it is closed.
    if (next === side) return [null, null];
    side = next;
    return holdings(side, setup, rules).map(([, w]) => w);
  };
}
