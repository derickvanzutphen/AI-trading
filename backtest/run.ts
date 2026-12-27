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
import { byPeriod, compound, sum, summarise } from "../src/core/stats.ts";
import { loadDaily } from "./alpaca.ts";
import { loadHourly } from "./binance.ts";
import * as crypto from "./crypto.ts";
import { END, simulateDesk } from "./desk.ts";
import { type Result, simulate } from "./engine.ts";
import { behaviour, holding } from "./holding.ts";

const FROM = 365 * 24;
const RECENT = "2022";
const { bands, limits } = config;

const { desk, parts } = await simulateDesk();
const coins = config.crypto.pairs.length;
const btc = await loadHourly(["BTC"], "2018-01", END.slice(0, 7));
const bitcoin = simulate(crypto.market(btc), crypto.hold(btc), { from: FROM, bands });
const own = await loadHourly(config.crypto.pairs.map((p) => p.replace("/USD", "")), "2018-01", END.slice(0, 7));
const index = (await loadDaily(["SPY"], END)).get("SPY")!;
/** The S&P 500 with dividends, flat on days without trading. */
const stocks = (() => {
  let last = [...index].filter(([d]) => d < desk.days[0]!).at(-1)![1];
  return desk.days.map((d) => {
    const close = index.get(d) ?? last;
    const r = close / last - 1;
    last = close;
    return r;
  });
})();

type Daily = Pick<Result, "days" | "returns">;
const spy: Daily = { days: desk.days, returns: stocks };
const since = (r: Daily, from: string): Daily => {
  const at = r.days.findIndex((d) => d >= from);
  return { days: r.days.slice(at), returns: r.returns.slice(at) };
};
const describe = (r: Daily) => ({ ...summarise(r.days, r.returns, 365), worstDay: Math.min(...r.returns) });

const STRESS: [string, string, string][] = [
  ["Covid crash", "2020-02-20", "2020-03-23"],
  ["China bans mining", "2021-05-10", "2021-07-20"],
  ["Stock bear market", "2022-01-04", "2022-10-12"],
  ["FTX collapses", "2022-11-05", "2022-11-21"],
  ["Yen carry unwind", "2024-07-29", "2024-08-07"],
  ["Tariff shock", "2025-02-20", "2025-04-08"],
  ["October 2025 liquidations", "2025-10-06", "2025-11-21"],
];
const between = (r: Daily, from: string, to: string) =>
  r.returns.reduce((v, x, i) => r.days[i]! >= from && r.days[i]! <= to ? v * (1 + x) : v, 1) - 1;

interface Trial { group: string; name: string }
const trials = (await Promise.all((await readdir("site/data/trials")).sort().map(async (f) =>
  JSON.parse(await readFile(`site/data/trials/${f}`, "utf8")) as Trial[]))).flat();
/** Rows that only repeat a version for comparison don't count as another attempt. */
const REPEATS = /no costs|same period|per trade|^Hold/;
const ideas = (await Promise.all(["study", "study-2", "study-3"].map(async (f) =>
  (JSON.parse(await readFile(`site/data/${f}.json`, "utf8")) as { ideas: { versions: number }[] }).ideas))).flat();
const tried = trials.filter((t) => !REPEATS.test(t.name)).length + ideas.reduce((n, i) => n + i.versions, 0);

/** One point a week is plenty for a chart. */
const weekly = <T>(x: readonly T[]) => x.filter((_, i) => i % 7 === 6);
const curve = (r: Daily) => weekly(compound(r.returns)).map((v) => Number(v.toFixed(3)));

const held = holding(own, desk.days[0]!);
const best = [...desk.returns].sort((a, b) => b - a)[9]!;
const recent = since(desk, RECENT);
const output = {
  made: new Date().toISOString().slice(0, 10),
  from: desk.days[0], to: desk.days.at(-1),
  desk: { ...describe(desk), invested: desk.invested },
  withoutBestDays: describe({ days: desk.days, returns: desk.returns.map((r) => (r >= best ? 0 : r)) }).annual,
  bitcoin: describe(bitcoin), stocks: describe(spy),
  /** The same three coins, bought in equal parts and left alone, from each of the two starting dates. */
  holding: { all: describe(held), since2022: describe(holding(own, `${RECENT}-01-01`)) },
  behaviour: { ...behaviour(own, FROM), invested: parts[0]!.result.invested, ordersPerYear: parts[0]!.result.trades },
  since2022: {
    desk: describe(recent), bitcoin: describe(since(bitcoin, RECENT)), stocks: describe(since(spy, RECENT)),
  },
  pods: parts.map(({ name, result }) => ({
    name, ...describe(result), since2022: describe(since(result, RECENT)).annual,
    years: Object.fromEntries(byPeriod(result.days, result.returns, 4)),
    correlation: correlation(result.returns, parts[0]!.result.returns),
  })),
  years: Object.fromEntries([...byPeriod(desk.days, desk.returns, 4)].map(([y, r]) => [y, {
    desk: r, bitcoin: byPeriod(bitcoin.days, bitcoin.returns, 4).get(y), stocks: byPeriod(spy.days, spy.returns, 4).get(y),
  }])),
  months: Object.fromEntries(byPeriod(desk.days, desk.returns, 7)),
  /** Average share of the account in each pod by month. Day trades and nights only hold something for a part of each day. */
  mix: {
    months: [...desk.mix.keys()],
    pods: parts.map(({ name }, k) => ({
      name, weights: [...desk.mix.values()].map((w) => (k ? w[coins + k - 1]! : sum(w.slice(0, coins)))),
    })),
  },
  curve: { days: weekly(desk.days), desk: curve(desk), bitcoin: curve(bitcoin), stocks: curve(spy), holding: curve(held) },
  risk: {
    day95: tailRisk(desk.returns, 0.95), day99: tailRisk(desk.returns, 0.99),
    correlation: { bitcoin: correlation(desk.returns, bitcoin.returns), stocks: correlation(desk.returns, spy.returns) },
    futures: futures(desk.returns, 365, 5000, 1),
    futuresSince2022: futures(recent.returns, 365, 5000, 1),
  },
  luck: {
    versions: tried, sharpeRange: sharpeRange(desk.returns, 365, 2000, 2),
    deflatedSharpe: deflatedSharpe(desk.returns, tried),
    deflatedSince2022: deflatedSharpe(recent.returns, tried),
  },
  stress: STRESS.map(([name, from, to]) => ({
    name, from, to, desk: between(desk, from, to), bitcoin: between(bitcoin, from, to), stocks: between(spy, from, to),
  })),
  limitDays: desk.events.filter((e) => e.text.startsWith("Daily loss")).length,
  limits, trials,
};
const short = (_: string, v: unknown) => (typeof v === "number" ? Number(v.toPrecision(5)) : v);
await mkdir("site/data", { recursive: true });
await writeFile("site/data/backtest.json", `${JSON.stringify(output, short, 1)}\n`);
const { months: _, curve: __, trials: ___, mix: ____, ...shown } = output;
console.log(JSON.stringify(shown, short, 1));
