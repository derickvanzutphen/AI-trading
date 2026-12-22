/**
 * Backtest the desk exactly as configured, and write the results the website shows.
 *
 * Only returns and weights are saved. The market data stays on the machine that ran the test.
 */

import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { config } from "../src/config.ts";
import {
  correlation, deflatedSharpe, futures, sharpeRange, tailRisk,
} from "../src/core/analysis.ts";
import { byPeriod, compound, summarise } from "../src/core/stats.ts";
import { loadHourly } from "./binance.ts";
import * as crypto from "./crypto.ts";
import { type Result, simulate } from "./engine.ts";

const FROM = 365 * 24;
const coins = config.crypto.pairs.map((p) => p.replace("/USD", ""));
const data = await loadHourly(coins, "2018-01", "2026-11");
const btc = crypto.pick(data, ["BTC"]);
const { bands, limits } = config;

const desk = simulate(crypto.market(data), crypto.trend(data, config.crypto), {
  from: FROM, bands, limits,
});
const unmanaged = simulate(crypto.market(data), crypto.trend(data, config.crypto), {
  from: FROM, bands,
});
const held = simulate(crypto.market(btc), crypto.hold(btc), { from: FROM, bands });
const recent = desk.days.findIndex((d) => d >= "2022");

const STRESS: [string, string, string][] = [
  ["Covid crash", "2020-02-20", "2020-03-23"],
  ["China bans mining", "2021-05-10", "2021-07-20"],
  ["Terra collapses", "2022-05-05", "2022-06-20"],
  ["FTX collapses", "2022-11-05", "2022-11-21"],
  ["Yen carry unwind", "2024-07-29", "2024-08-07"],
  ["October 2025 liquidations", "2025-10-06", "2025-11-21"],
];
const between = (r: Result, from: string, to: string) =>
  r.returns.reduce((v, x, i) => r.days[i]! >= from && r.days[i]! <= to ? v * (1 + x) : v, 1) - 1;

interface Trial { group: string; name: string }
const trials = (await Promise.all((await readdir("site/data/trials")).sort().map(async (f) =>
  JSON.parse(await readFile(`site/data/trials/${f}`, "utf8")) as Trial[]))).flat();
/** Rows that only repeat a version for comparison don't count as another attempt. */
const REPEATS = /no costs|same period|per trade|^Hold/;
const tried = trials.filter((t) => !REPEATS.test(t.name)).length;

const describe = (r: Result, from = 0) => {
  const returns = r.returns.slice(from);
  return { ...summarise(r.days.slice(from), returns, 365), trades: r.trades, costs: r.costs,
    invested: r.invested };
};
/** One point a week is plenty for a chart. */
const curve = (r: Result) => compound(r.returns).filter((_, i) => i % 7 === 6)
  .map((v) => Number(v.toFixed(4)));

const output = {
  made: new Date().toISOString().slice(0, 10),
  from: desk.days[0], to: desk.days.at(-1), coins,
  desk: describe(desk), unmanaged: describe(unmanaged), bitcoin: describe(held),
  since2022: { desk: describe(desk, recent), bitcoin: describe(held, recent) },
  years: Object.fromEntries([...byPeriod(desk.days, desk.returns, 4)].map(([y, r]) =>
    [y, { desk: r, bitcoin: byPeriod(held.days, held.returns, 4).get(y) }])),
  months: Object.fromEntries(byPeriod(desk.days, desk.returns, 7)),
  curve: {
    days: desk.days.filter((_, i) => i % 7 === 6), desk: curve(desk), bitcoin: curve(held),
  },
  risk: {
    day95: tailRisk(desk.returns, 0.95), day99: tailRisk(desk.returns, 0.99),
    correlation: correlation(desk.returns, held.returns),
    futures: futures(desk.returns, 365, 5000, 1),
    futuresSince2022: futures(desk.returns.slice(recent), 365, 5000, 1),
  },
  luck: {
    versions: tried, sharpeRange: sharpeRange(desk.returns, 365, 2000, 2),
    deflatedSharpe: deflatedSharpe(desk.returns, tried),
    deflatedSince2022: deflatedSharpe(desk.returns.slice(recent), tried),
  },
  stress: STRESS.map(([name, from, to]) => ({
    name, from, to, desk: between(desk, from, to), bitcoin: between(held, from, to),
  })),
  limitDays: desk.events.filter((e) => e.text.startsWith("Daily loss")).length,
  limits, trials,
};
await mkdir("site/data", { recursive: true });
await writeFile("site/data/backtest.json", `${JSON.stringify(output, (_, v) =>
  typeof v === "number" ? Number(v.toPrecision(5)) : v, 1)}\n`);
const { months: _, curve: __, ...short } = output;
console.log(JSON.stringify(short, null, 1));
