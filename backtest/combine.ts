/** What each idea in data/ideas would do for the desk, and what all that passed would do together. */

import { readdir, readFile } from "node:fs/promises";
import { config } from "../src/config.ts";
import { correlation, deflatedSharpe } from "../src/core/analysis.ts";
import { byPeriod, summarise } from "../src/core/stats.ts";
import { loadCalendar } from "./alpaca.ts";
import { loadHourly } from "./binance.ts";
import type { Result } from "./engine.ts";
import { type Pod, size, together, volatility } from "./pods.ts";

const calendar = await loadCalendar("2026-11-30");
const hourly = await loadHourly(config.crypto.pairs.map((p) => p.replace("/USD", "")), "2018-01", "2026-11");
const today = together(hourly, [], [1], calendar);
const target = volatility(today, 365);
const percent = (x: number) => `${(100 * x).toFixed(1)}%`.padStart(7);
const show = (name: string, r: Result, shares: number[]) => {
  const part = (from: string, to: string) => {
    const at = r.days.flatMap((d, i) => (d >= from && d < to ? [i] : []));
    const s = summarise(at.map((i) => r.days[i]!), at.map((i) => r.returns[i]!), 365);
    return `${percent(s.annual)} ${s.sharpe.toFixed(2)} ${percent(s.maxDrawdown)}`;
  };
  console.log(name.padEnd(52), "all", part("2016", "2027"), "| to 2022", part("2016", "2023"),
    "| 2022-26", part("2022", "2027"), "| 2023-26", part("2023", "2027"), "| vol", percent(volatility(r, 365)),
    "invested", percent(r.invested), "shares", shares.map((s) => s.toFixed(2)).join(" "),
    "luck", deflatedSharpe(r.returns, 70).toFixed(2));
  console.log("   ", [...byPeriod(r.days, r.returns, 4)].map(([y, v]) => `${y} ${percent(v)}`).join("  "));
};
show("The desk today", today, [1]);
const pods: (Pod & { passed: boolean })[] = [];
for (const file of (await readdir("data/ideas")).sort()) {
  pods.push(JSON.parse(await readFile(`data/ideas/${file}`, "utf8")) as Pod & { passed: boolean });
}
for (const pod of pods) {
  const { shares, result } = size(hourly, [pod], target, calendar);
  show(`${pod.passed ? "PASSED" : "failed"} ${pod.name}`, result, shares);
}
const passed = pods.filter((p) => p.passed);
if (passed.length > 1) {
  const { shares, result } = size(hourly, passed, target, calendar);
  show(`All that passed: ${passed.map((p) => p.name.split(" ")[0]).join(", ")}`, result, shares);
  for (const [i, a] of passed.entries()) {
    for (const b of passed.slice(i + 1)) {
      const other = new Map(b.days.map((d, k) => [d, b.returns[k]!]));
      const both = a.days.flatMap((d, k) => (other.has(d) ? [[a.returns[k]!, other.get(d)!]] : []));
      console.log("correlation", a.name, "|", b.name, correlation(both.map((x) => x[0]!), both.map((x) => x[1]!)).toFixed(2));
    }
  }
}
