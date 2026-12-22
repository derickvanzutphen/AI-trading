/**
 * Every version that was tried, good and bad. The more versions you try, the better the best one
 * looks by luck alone, so the count goes into the luck test in run.ts.
 *
 * node backtest/trials.ts [trend|costs|learning24|learning72]
 */

import { mkdir, writeFile } from "node:fs/promises";
import { config } from "../src/config.ts";
import type { Limits } from "../src/core/risk.ts";
import { summarise } from "../src/core/stats.ts";
import { type Hourly, loadHourly } from "./binance.ts";
import * as crypto from "./crypto.ts";
import { type Result, simulate, type Strategy } from "./engine.ts";
import * as learning from "./learning.ts";

const LISTED = ("BTC ETH SOL XRP DOGE LTC BCH LINK AVAX DOT UNI AAVE SHIB CRV GRT SUSHI YFI XTZ BAT " +
  "PEPE").split(" ");
/** Includes coins that later collapsed, such as LUNA and FTT. */
const WITH_DEAD_COINS = [...LISTED, ...("LUNC LUNA FTT EOS NEO ETC TRX IOTA ADA XLM ATOM ALGO MATIC " +
  "FIL ICP QTUM ONT VET THETA BNB NEAR FTM SAND AXS WAVES").split(" ")];
const TIGHT = config.crypto.pairs.map((p) => p.replace("/USD", ""));

const rows: object[] = [];

function trial(group: string, name: string, data: Hourly, strategy: Strategy, options: {
  cost?: number; from?: number; limits?: Limits;
} = {}): Result {
  const result = simulate(crypto.market(data, options.cost), strategy, {
    from: options.from ?? 365 * 24, bands: config.bands, limits: options.limits,
  });
  const s = summarise(result.days, result.returns, 365);
  const recent = result.days.findIndex((d) => d >= "2022");
  const since2022 = summarise(result.days.slice(recent), result.returns.slice(recent), 365).annual;
  rows.push({
    group, name, annual: s.annual, since2022, volatility: s.volatility, sharpe: s.sharpe,
    drawdown: s.maxDrawdown, trades: result.trades, costs: result.costs,
  });
  const percent = (x: number) => `${(100 * x).toFixed(0)}%`.padStart(5);
  console.log(name.padEnd(44), percent(s.annual), "a year,", percent(since2022), "since 2022, volatility", percent(s.volatility),
    "Sharpe", s.sharpe.toFixed(2), "drawdown", percent(s.maxDrawdown),
    "trades", result.trades.toFixed(0));
  return result;
}

const mode = process.argv[2] ?? "trend";
const all = await loadHourly(mode === "trend" ? WITH_DEAD_COINS : LISTED, "2018-01", "2026-11");
const listed = crypto.pick(all, LISTED);
const tight = crypto.pick(all, TIGHT);
const rules = config.crypto;

if (mode === "trend") {
  trial("Buy and hold", "Hold Bitcoin", crypto.pick(all, ["BTC"]), crypto.hold(crypto.pick(all, ["BTC"])));
  for (const volatility of [0.25, 0.5, 1, 1.5, 2, 3, 4]) {
    trial("Risk level", `Trend, sized for ${volatility * 100}% volatility`, tight,
      crypto.trend(tight, { ...rules, volatility }));
  }
  const sets = [["BTC"], ["BTC", "ETH"], ["BTC", "ETH", "SOL", "LINK", "DOGE"]];
  for (const coins of sets) {
    const data = crypto.pick(all, coins);
    trial("Coins", `Trend on ${coins.join(", ")}`, data, crypto.trend(data, rules));
  }
  const costed = crypto.pick(all, Object.keys(crypto.COSTS));
  for (const top of [3, 5, 8]) {
    trial("Coins", `Trend on the ${top} most traded coins`, costed,
      crypto.trend(costed, rules, { top }));
  }
  trial("Coins", "Trend on the 8 most traded, dead coins included", all,
    crypto.trend(all, rules, { top: 8 }), { cost: 0.0035 });
  const none = { ...config.limits, dailyLoss: 9, stop: 9, brake: null };
  const { dailyLoss, stop } = config.limits;
  const rulesets: [string, Limits][] = [
    ["No safety rules", none],
    ["Daily loss limit", { ...none, dailyLoss }],
    ["Daily limit and hard stop", { ...none, dailyLoss, stop }],
    ["Both, and brake from a 30% fall",
      { ...none, dailyLoss, stop, brake: { from: 0.3, to: 0.5, floor: 0.4 } }],
    ["Both, and brake from a 20% fall",
      { ...none, dailyLoss, stop, brake: { from: 0.2, to: 0.4, floor: 0.4 } }],
  ];
  for (const [name, limits] of rulesets) {
    trial("Safety rules", name, tight, crypto.trend(tight, rules), { limits });
  }
  trial("Speed", "Trend, checked once a day", tight, crypto.trend(tight, rules, { every: 24 }));
}
if (mode === "costs") {
  const two = crypto.pick(all, ["BTC", "ETH"]);
  for (const [label, cost] of [["no costs", 0], ["Alpaca's costs", undefined]] as const) {
    for (const width of [1, 2]) {
      trial("Day trading crypto", `Day trading, ${width}x noise area, ${label}`, two,
        crypto.dayTrade(two, width), { cost });
    }
    for (const hours of [12, 48]) {
      trial("Day trading crypto", `${hours}-hour breakout, ${label}`, two,
        crypto.breakout(two, hours), { cost });
    }
  }
  for (const cost of [0.0015, 0.0025, 0.0035, 0.006, 0.01]) {
    trial("Trading costs", `Trend, ${(100 * cost).toFixed(2)}% per trade`, tight,
      crypto.trend(tight, rules), { cost });
  }
}
if (mode.startsWith("learning")) {
  const from = 730 * 24;
  const horizon = Number(mode.slice(8));
  const base = () => crypto.trend(listed, rules, { top: 8 });
  const cost = 0.0035;
  const { forecasts, skill } = learning.forecast(listed, horizon, from);
  console.log(`${horizon}-hour forecasts, correlation with what happened: ${skill.toFixed(3)}`);
  trial("Machine learning", `${horizon}-hour model on its own`, listed,
    learning.follow(listed, forecasts, horizon, cost), { from, cost });
  trial("Machine learning", "Trend alone, same period", listed, base(), { from, cost });
  for (const how of ["rank", "sign"] as const) {
    trial("Machine learning", `Trend tilted by the ${horizon}-hour model's ${how}`, listed,
      learning.tilt(listed, base(), forecasts, how), { from, cost });
  }
}
await mkdir("site/data/trials", { recursive: true });
await writeFile(`site/data/trials/${mode}.json`, `${JSON.stringify(rows, (_, v) =>
  typeof v === "number" ? Number(v.toPrecision(4)) : v, 1)}\n`);
