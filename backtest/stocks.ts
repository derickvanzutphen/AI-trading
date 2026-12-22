/**
 * Ideas 1 and 2 of docs/study.md: the day-trading rules on the Nasdaq-100 and on chip stocks, with
 * ten other markets as a control. Needs Alpaca keys, because minute prices need an account.
 */

import { config } from "../src/config.ts";
import { mean, sharpe, summarise } from "../src/core/stats.ts";
import { loadCalendar, loadMinutes, type Session, sessions } from "./alpaca.ts";
import { type DayResult, dayTrade, madeUpFunds, realFunds } from "./daytrade.ts";

export const END = "2026-11-30";
const TRADED = ["QQQ", "SOXX"];
const CONTROLS = ["SPY", "IWM", "XLE", "EEM", "FXI", "TLT", "GLD", "SLV", "USO", "UNG"];
const FUNDS = ["TQQQ", "SQQQ", "SOXL", "SOXS"];

if (!process.env["ALPACA_KEY_ID"] || !process.env["ALPACA_SECRET_KEY"]) {
  console.log("No Alpaca keys, so nothing on US funds was tested.");
  process.exit(0);
}
const calendar = await loadCalendar(END);
const market = new Map<string, Session[]>();
for (const m of await loadMinutes([...TRADED, ...FUNDS, ...CONTROLS], END)) {
  market.set(m.symbol, sessions(m, calendar));
}

const percent = (x: number) => `${(100 * x).toFixed(1)}%`.padStart(7);
function report(name: string, r: DayResult, before?: DayResult) {
  const part = (from: string, to: string) => {
    const at = r.days.map((d, i) => (d >= from && d < to ? i : -1)).filter((i) => i >= 0);
    const s = summarise(at.map((i) => r.days[i]!), at.map((i) => r.returns[i]!), 252);
    return `${percent(s.annual)} ${s.sharpe.toFixed(2).padStart(5)}`;
  };
  const all = summarise(r.days, r.returns, 252);
  console.log(name.padEnd(34), "all", part("2016", "2027"), "| to 2019", part("2016", "2020"),
    "| 2020-22", part("2020", "2023"), "| 2023-26", part("2023", "2027"),
    "| fall", percent(all.maxDrawdown), "| trades a day", (r.trades / r.days.length).toFixed(2),
    "| up", sharpe(r.up, 252).toFixed(2), "down", sharpe(r.down, 252).toFixed(2),
    before ? `| before costs ${sharpe(before.returns, 252).toFixed(2)}` : "");
}

const rules = config.nasdaq;
for (const [signal, up, down] of [["QQQ", "TQQQ", "SQQQ"], ["SOXX", "SOXL", "SOXS"]] as const) {
  const s = market.get(signal)!;
  const fund = realFunds(s, market.get(up)!, market.get(down)!);
  const free = dayTrade(s, fund, rules, { cost: 0 });
  console.log(`${signal}: ${s.length} sessions from ${s[0]!.day}, half days ${s.filter((x) => x.length < 390).length},`,
    "days without a fund price", free.returns.filter(Number.isNaN).length,
    "mean fund weight", mean(free.returns.map(() => 1)).toFixed(2));
  report(`${signal} with ${up} and ${down}`, dayTrade(s, fund, rules), free);
  report(`${signal} filled without delay`, dayTrade(s, fund, rules, { delay: 0 }));
  report(`${signal} at double costs`, dayTrade(s, fund, rules, { cost: 0.0006 }));
  for (const width of [0.75, 1.25]) report(`${signal} noise area x${width}`, dayTrade(s, fund, rules, { width }));
}
for (const signal of [...TRADED, ...CONTROLS]) {
  const s = market.get(signal)!;
  const fund = madeUpFunds(s, 3);
  report(`${signal}, made-up 3x funds`, dayTrade(s, fund, rules), dayTrade(s, fund, rules, { cost: 0 }));
}
