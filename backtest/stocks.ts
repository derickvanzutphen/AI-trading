/**
 * Backtest the Nasdaq pod, alone and next to the crypto pod. Needs Alpaca keys, because half-hour
 * prices for US stocks are only available with an account.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { config } from "../src/config.ts";
import { beta, correlation, deflatedSharpe, sharpeRange } from "../src/core/analysis.ts";
import { byPeriod, compound, summarise } from "../src/core/stats.ts";
import { Alpaca } from "../src/live/alpaca.ts";
import { loadHourly } from "./binance.ts";
import * as crypto from "./crypto.ts";
import { type Market, type Options, type Result, simulate, type Strategy } from "./engine.ts";
import * as nasdaq from "./nasdaq.ts";

const key = process.env["ALPACA_KEY_ID"];
const secret = process.env["ALPACA_SECRET_KEY"];
if (!key || !secret) {
  console.log("No Alpaca keys yet, so the Nasdaq pod was not tested.");
  process.exit(0);
}
const alpaca = new Alpaca(key, secret);
const END = "2026-11-30";
const { bands, limits } = config;

const sessions = await nasdaq.load(alpaca, config.nasdaq, END);
const funds = nasdaq.market(sessions, config.nasdaq);
const prices = await alpaca.stockDaily(["SPY", "QQQ"], "2016-01-01", END);
const daily = (symbol: string) => {
  const bars = prices.get(symbol)!;
  return new Map(bars.slice(1).map((b, i) => [b.day, b.close / bars[i]!.close - 1]));
};
const spy = daily("SPY");
const qqq = daily("QQQ");
const FIRST = funds.bars.findIndex((b) => b[0]!.day >= "2016-02-01");

const rows: object[] = [];
function report(name: string, r: Result, perYear: number) {
  const s = summarise(r.days, r.returns, perYear);
  const market = r.days.map((d) => spy.get(d) ?? 0);
  const row = {
    name, ...s, trades: r.trades, costs: r.costs, beta: beta(r.returns, market),
    correlation: correlation(r.returns, market),
    years: Object.fromEntries(byPeriod(r.days, r.returns, 4)),
  };
  rows.push(row);
  const p = (x: number) => `${(100 * x).toFixed(0)}%`.padStart(5);
  console.log(name.padEnd(44), p(s.annual), "a year, volatility", p(s.volatility),
    "Sharpe", s.sharpe.toFixed(2), "drawdown", p(s.maxDrawdown), "beta", row.beta.toFixed(2));
  console.log("   ", Object.entries(row.years).map(([y, v]) => `${y} ${p(v)}`).join("  "));
  return row;
}

const versions = [0.01, 0.02, 0.03, 1].map((volatility) => {
  const rules = { ...config.nasdaq, volatility };
  const label = volatility === 1 ? "always at full size" : `${volatility * 100}% daily volatility`;
  const result = simulate(funds, nasdaq.strategy(sessions, funds.bars, rules), {
    from: FIRST, bands,
  });
  report(`Nasdaq day trading, ${label}`, result, 252);
  return { volatility, result };
});
const chosen = versions.find((v) => v.volatility === config.nasdaq.volatility)!.result;
report("Hold the Nasdaq-100", {
  ...chosen, returns: chosen.days.map((d) => qqq.get(d) ?? 0), trades: 0, costs: 0,
}, 252);
report("Hold the S&P 500", {
  ...chosen, returns: chosen.days.map((d) => spy.get(d) ?? 0), trades: 0, costs: 0,
}, 252);

// Both pods in one account.
const coins = config.crypto.pairs.map((p) => p.replace("/USD", ""));
const data = await loadHourly(coins, "2018-01", "2026-11");
const coinMarket = crypto.market(data);
const both = merge(coinMarket, funds);
const FROM = both.market.time.findIndex((t) => t >= Date.parse("2019-01-01"));
const combine = (cryptoShare: number, options: Partial<Options> = {}) => {
  const a = crypto.trend(data, config.crypto);
  const b = nasdaq.strategy(sessions, funds.bars, config.nasdaq);
  const mixed: Strategy = (t, price) => {
    const left = both.first[t]! < 0 ? null : a(both.first[t]!, price.slice(0, coins.length));
    const right = both.second[t]! < 0 ? null : b(both.second[t]!, price.slice(coins.length));
    const scale = (w: number | null, share: number) => w === null ? null : w * share;
    return [
      ...coins.map((_, i) => scale(left?.[i] ?? null, cryptoShare)),
      ...funds.symbols.map((_, i) => scale(right?.[i] ?? null, 1 - cryptoShare)),
    ];
  };
  return simulate(both.market, mixed, { from: FROM, bands, limits, ...options });
};
for (const share of [1, 0.7, 0.6, 0.5, 0.4, 0]) {
  const name = `${Math.round(share * 100)}% crypto, ${Math.round((1 - share) * 100)}% Nasdaq`;
  report(name, combine(share), 365);
}
const desk = combine(config.crypto.share);
await mkdir("site/data", { recursive: true });
await writeFile("site/data/stocks.json", `${JSON.stringify({
  made: new Date().toISOString().slice(0, 10), from: chosen.days[0], to: chosen.days.at(-1), rows,
  luck: {
    sharpeRange: sharpeRange(chosen.returns, 252, 2000, 3),
    deflatedSharpe: deflatedSharpe(chosen.returns, versions.length),
  },
  curve: {
    days: chosen.days.filter((_, i) => i % 5 === 4),
    pod: weekly(chosen.returns), spy: weekly(chosen.days.map((d) => spy.get(d) ?? 0)),
  },
  desk: { days: desk.days.filter((_, i) => i % 5 === 4), value: weekly(desk.returns) },
}, (_, v) => typeof v === "number" ? Number(v.toPrecision(5)) : v, 1)}\n`);

function weekly(returns: readonly number[]): number[] {
  return compound(returns).filter((_, i) => i % 5 === 4);
}

/** Two markets on one timeline. The maps give each market's own step, or -1 between its steps. */
function merge(a: Market, b: Market) {
  const time = [...new Set([...a.time, ...b.time])].sort((x, y) => x - y);
  const steps = (m: Market) => {
    const at = new Map(m.time.map((t, i) => [t, i]));
    return time.map((t) => at.get(t) ?? -1);
  };
  const [first, second] = [steps(a), steps(b)];
  const spread = (m: Market, at: number[]) => m.price.map((p) => {
    let last = NaN;
    return Float64Array.from(at, (i) => (last = i < 0 ? last : p[i]!));
  });
  const market: Market = {
    symbols: [...a.symbols, ...b.symbols], time, cost: [...a.cost, ...b.cost],
    price: [...spread(a, first), ...spread(b, second)],
  };
  return { market, first, second };
}
