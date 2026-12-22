/** Every idea in docs/study.md, judged by the rules written there. */

import { writeFile } from "node:fs/promises";
import { config } from "../src/config.ts";
import { correlation } from "../src/core/analysis.ts";
import { type CryptoRules, flat, outlook, step, weigh } from "../src/core/crypto.ts";
import type { Bar, Side } from "../src/core/intraday.ts";
import { byPeriod, mean, median, sharpe, std, summarise } from "../src/core/stats.ts";
import { type Leg, signal as share } from "../src/core/trend.ts";
import { newYorkTime } from "../src/live/alpaca.ts";
import {
  listings, loadCalendar, loadDaily, loadLiveBars, loadMinutes, loadTable, type Session, sessions,
} from "./alpaca.ts";
import { loadHourly } from "./binance.ts";
import * as crypto from "./crypto.ts";
import { type DayResult, dayTrade, firstOf, madeUpFunds, realFunds } from "./daytrade.ts";
import { type Market, simulate, type Strategy } from "./engine.ts";
import { type CoinMinutes, loadCoin, usSessions } from "./minutes.ts";
import { stockMomentum } from "./momentum.ts";
import { type Pod, size, together, volatility } from "./pods.ts";
import { costOf, halfSpreads } from "./spreads.ts";
import { calm, isCompany, type StockRules } from "./stocks.ts";

const END = "2026-11-30";
const SPLIT = "2023";
const MINUTE = 60_000;
const DAY = 1440 * MINUTE;

export interface Series { days: string[]; returns: number[]; exposure?: number[] }

/** One line of the table on the website. */
interface Row {
  idea: number;
  name: string;
  /** Settings that were tried. They all count in the luck test. */
  versions: number;
  /** Return a year up to the end of 2022 and since then. For ideas 8 to 10, the change of the crypto pod's. */
  early: number;
  late: number;
  sharpe: number | null;
  /** The five pass marks, then the extra hurdles. Empty for ideas 8 to 10, which have one of their own. */
  marks: boolean[];
  passed: boolean;
  /** Whether it joined the desk. */
  used: boolean;
}
const rows: Row[] = [];
/** The daily returns of ideas 1 to 7 and 11, by number. */
const pods = new Map<number, Pod>();
let versions = 0;
/** Ideas up to this number are out of the market every night. */
const INTRADAY = 4;
const { bands, limits } = config;
const percent = (x: number) => `${(100 * x).toFixed(1)}%`.padStart(7);

const cut = (s: Series, from: string, to: string): Series => {
  const at = s.days.flatMap((d, i) => (d >= from && d < to ? [i] : []));
  return { days: at.map((i) => s.days[i]!), returns: at.map((i) => s.returns[i]!) };
};
const perYear = (s: Series) => s.days.length / ((Date.parse(s.days.at(-1)!) - Date.parse(s.days[0]!)) / DAY / 365.25);

function describe(name: string, s: Series, note = "") {
  versions++;
  const part = (from: string, to: string) => {
    const c = cut(s, from, to);
    if (c.days.length < 60) return "       -     -";
    const m = summarise(c.days, c.returns, perYear(c));
    return `${percent(m.annual)} ${m.sharpe.toFixed(2).padStart(5)}`;
  };
  const m = summarise(s.days, s.returns, perYear(s));
  console.log(name.padEnd(46), "all", part("2016", "2027"), "| to 2019", part("2016", "2020"), "| 2020-22",
    part("2020", SPLIT), "| to 2022", part("2016", SPLIT), "| 2023-26", part(SPLIT, "2027"),
    "| vol", percent(m.volatility), "fall", percent(m.maxDrawdown), note);
}

const byYear = (s: Series) => console.log("  by year", [...byPeriod(s.days, s.returns, 4)]
  .map(([y, r]) => `${y} ${percent(r).trim()}`).join("  "));

/** The cost of a trade in a fund by day, from real quotes. */
async function realCosts(funds: readonly string[], from?: string) {
  const half = await halfSpreads(funds, END, from);
  for (const [fund, years] of half) {
    console.log(`  half the spread of ${fund}:`, [...years].map(([y, h]) => `${y} ${(100 * h).toFixed(3)}%`).join("  "));
  }
  return costOf(half);
}

/** The extra hurdles, for the idea that was judged last. Its result at real costs replaces the first one. */
function atRealCosts(s: Series, others: boolean[] = []) {
  const row = rows.at(-1)!;
  describe(`${row.idea} at measured costs`, s);
  byYear(s);
  const [early, late, ratio] = [annual(s, "2016", SPLIT), annual(s, SPLIT), sharpe(s.returns, perYear(s))];
  row.marks.push(early > 0 && late > 0 && ratio >= 0.5, ...others);
  row.passed = row.used = row.marks.every(Boolean);
  Object.assign(row, { early, late, sharpe: ratio });
  Object.assign(pods.get(row.idea)!, s);
  console.log("  marks with the extra hurdles:", row.marks.map((m) => (m ? "pass" : "FAIL")).join(" "));
}

/** Two sources of profit in one account, each scaled to the same volatility. */
function blend(a: Series, b: Series): Series {
  const other = new Map(b.days.map((d, i) => [d, b.returns[i]!]));
  const from = b.days[0]!;
  const base = cut(a, from, "2027");
  const daily = base.days.map((d) => other.get(d) ?? 0);
  const [x, y] = [std(base.returns), std(daily)];
  return { days: base.days, returns: base.returns.map((r, i) => 0.5 * r + (0.5 * daily[i]! * x) / y) };
}

const annual = (s: Series, from = "2016", to = "2027") => {
  const c = cut(s, from, to);
  return summarise(c.days, c.returns, perYear(c)).annual;
};

function add(row: Omit<Row, "versions" | "used">, repeats = 0) {
  rows.push({ ...row, versions: versions - repeats, used: row.passed });
  versions = 0;
}

function judge(name: string, main: Series, doubled: Series, near: Series[]) {
  describe(name, main);
  describe("  at double costs", doubled);
  near.forEach((s, i) => { describe(`  main setting ${i ? "larger" : "smaller"}`, s); });
  const s = (x: Series) => sharpe(x.returns, perYear(x));
  const windows: [string, string][] = [["2016", SPLIT], [SPLIT, "2027"]];
  const gains = windows.map(([f, t]) => annual(main, f, t));
  const better = windows.map(([f, t]) => {
    const both = cut(blend(desk, main), f, t);
    const alone = cut(cut(desk, both.days[0]!, "2027"), f, t);
    return [s(alone), s(both)] as const;
  });
  const aligned = blend(desk, main);
  const other = new Map(main.days.map((d, i) => [d, main.returns[i]!]));
  const marks = [
    gains.every((g) => g > 0), s(main) >= 0.5, annual(doubled) > 0,
    near.every((n) => s(n) >= s(main) / 2), better.every(([a, b]) => b > a),
  ];
  console.log("  marks", marks.map((m, i) => `${i + 1}:${m ? "pass" : "FAIL"}`).join(" "),
    "| desk Sharpe with it", better.map(([a, b]) => `${a.toFixed(2)} to ${b.toFixed(2)}`).join(", then "),
    "| correlation with crypto", correlation(cut(desk, aligned.days[0]!, "2027").returns, aligned.days.map((d) => other.get(d) ?? 0)).toFixed(2), "\n");
  const idea = Number(name.split(" ")[0]);
  // Doubling the costs isn't another version.
  add({
    idea, name: name.replace(/^\d+ /, ""), early: gains[0]!, late: gains[1]!, sharpe: s(main), marks,
    passed: marks.every(Boolean),
  }, 1);
  pods.set(idea, { name, intraday: idea <= INTRADAY, days: main.days, returns: main.returns, exposure: main.exposure });
}

const only = new Set((process.argv[2] ?? "1,2,3,4,5,6,7,8,9,10,11").split(",").map(Number));
const calendar = await loadCalendar(END);
const COINS = config.crypto.pairs.map((p) => p.replace("/USD", ""));
const hourly = await loadHourly(COINS, "2018-01", "2026-11");
const FROM = 365 * 24;
const desk: Series = simulate(crypto.market(hourly), crypto.trend(hourly, config.crypto), { from: FROM, bands, limits });
describe("The desk today", desk);
console.log();
versions = 0;
const coins = new Map<string, CoinMinutes>();
if ([3, 8, 9].some((i) => only.has(i))) for (const c of COINS) coins.set(c, await loadCoin(c, "2018-01", "2026-11"));

const minutes = new Map<string, Session[]>();
if ([4, 5, 6].some((i) => only.has(i))) {
  for (const m of await loadMinutes(["QQQ", "TQQQ", "SQQQ"], END)) minutes.set(m.symbol, sessions(m, calendar));
}

for (const [id, name, ...symbols] of [
  [1, "Day trade the Nasdaq-100", "QQQ", "TQQQ", "SQQQ"], [2, "Day trade chip stocks", "SOXX", "SOXL", "SOXS"],
] as const) {
  if (!only.has(id)) continue;
  const [signal, up, down] = (await loadMinutes(symbols, END)).map((m) => sessions(m, calendar));
  const run = (options = {}) => dayTrade(signal!, realFunds(signal!, up!, down!), { leverage: 3, volatility: 0.02 }, options);
  judge(`${id} ${name}`, run(), run({ cost: 0.0006 }), [run({ width: 0.75 }), run({ width: 1.25 })]);
  const real = await realCosts(symbols.slice(1));
  const cost = (day: string, side: Side) => real(symbols[side === 1 ? 1 : 2], day);
  const final = run({ cost });
  const seen: boolean[] = [];
  if (id === 1) {
    const iex = await loadLiveBars(symbols[0], "2016-01-01", END, calendar);
    const [began] = iex.keys();
    const live = cut(run({ cost, today: signal!.map((s) => iex.get(s.day) ?? []) }), began!, "2027");
    const whole = cut(final, began!, "2027");
    describe(`1 since ${began}, today's prices from the whole market`, whole);
    describe(`1 since ${began}, today's prices from IEX`, live);
    byYear(live);
    const due = signal!.filter((s) => s.day >= began!).reduce((n, s) => n + s.length / 30, 0);
    console.log("  daily returns correlate", correlation(whole.returns, live.returns).toFixed(2),
      "| half hours without a price on IEX:", due - [...iex.values()].flat().length, "of", due);
    seen.push(annual(live) > 0 && sharpe(live.returns, perYear(live)) >= 0.5);
  }
  atRealCosts(final, seen);
  console.log("  a year from rises", percent(mean(final.up) * 252), "and from falls", percent(mean(final.down) * 252));
  for (const delay of [0, 2, 3, 5, 10]) describe(`  filled ${delay} minutes after the signal`, run({ cost, delay }));
  versions = 0;
  console.log();
}

/** The same rules on markets without big leveraged funds, where ideas 1 and 2 should not work. */
const controls: { market: string; free: number; paid: number }[] = [];
if (only.has(1) && only.has(2)) {
  const markets = {
    QQQ: "Nasdaq-100", SOXX: "Chip stocks", SPY: "S&P 500", IWM: "Small companies", XLE: "Energy stocks",
    EEM: "Emerging markets", FXI: "China", TLT: "US bonds", GLD: "Gold", SLV: "Silver", USO: "Oil", UNG: "Gas",
  };
  for (const [symbol, market] of Object.entries(markets)) {
    const signal = sessions((await loadMinutes([symbol], END))[0]!, calendar);
    const run = (cost?: number) => dayTrade(signal, madeUpFunds(signal, 3), { leverage: 3, volatility: 0.02 }, cost === undefined ? {} : { cost });
    const [free, paid] = [run(0), run()];
    describe(`  control: ${market}`, paid, `Sharpe before costs ${sharpe(free.returns, 252).toFixed(2)}`);
    controls.push({ market, free: annual(free), paid: annual(paid) });
  }
  console.log();
  versions = 0;
}

if (only.has(3)) {
  const rules = { leverage: 2, volatility: 0.02 };
  type Options = NonNullable<Parameters<typeof dayTrade>[3]>;
  const average = (a: DayResult, b: DayResult) => {
    const other = new Map(b.days.map((d, i) => [d, i]));
    const half = (x: number[], y: number[]) => a.days.map((d, i) => (x[i]! + (y[other.get(d) ?? -1] ?? 0)) / 2);
    return {
      days: a.days, returns: half(a.returns, b.returns), exposure: half(a.exposure, b.exposure),
      up: half(a.up, b.up), down: half(a.down, b.down),
    };
  };
  const both = (options: Options) => {
    const [a, b] = ["BTC", "ETH"].map((c) => {
      const s = usSessions(coins.get(c)!, calendar);
      return dayTrade(s, madeUpFunds(s, 2), rules, options);
    });
    return average(a!, b!);
  };
  for (const c of ["BTC", "ETH"]) {
    const s = usSessions(coins.get(c)!, calendar);
    describe(`3 alone: ${c}`, dayTrade(s, madeUpFunds(s, 2), rules));
  }
  judge("3 Day trade Bitcoin and Ether in US hours", both({}), both({ cost: 0.0006 }), [both({ width: 0.75 }), both({ width: 1.25 })]);

  // The real funds. Of two that do the same job, the one with the smaller spread is used.
  const FUNDS = { BTC: { up: ["BITX", "BITU"], down: ["SBIT"] }, ETH: { up: ["ETHU", "ETHT"], down: ["ETHD"] } };
  const names = Object.values(FUNDS).flatMap((f) => [...f.up, ...f.down]);
  const real = await realCosts(names, "2024-07");
  const cheapest = (funds: string[]) => [...funds].sort((a, b) => real(a, "2026") - real(b, "2026"))[0]!;
  const chosen = Object.fromEntries(Object.entries(FUNDS).map(([c, f]) => [c, { up: cheapest(f.up), down: cheapest(f.down) }]));
  console.log("  funds with the smaller spread:", JSON.stringify(chosen));
  const prices = new Map<string, Session[]>();
  for (const m of await loadMinutes(Object.values(chosen).flatMap((f) => [f.up, f.down]), END)) {
    prices.set(m.symbol, sessions(m, calendar));
    const s = prices.get(m.symbol)!;
    console.log(`  ${m.symbol} trades since ${s[0]!.day}, $${(median(s.slice(-60).map((x) => x.dollars.at(-1)!)) / 1e6).toFixed(0)}m a day lately`);
  }
  const began = [...prices.values()].map((s) => s[0]!.day).sort().at(-1)!;
  const variant = (funds: "real" | "made up", source: "Binance" | "Alpaca", more: Options = {}, from = began) => {
    const [a, b] = (["BTC", "ETH"] as const).map((c) => {
      const s = usSessions(coins.get(c)!, calendar);
      const { up, down } = chosen[c]!;
      const madeUp = madeUpFunds(s, 2);
      const fund = funds === "real" ? firstOf(realFunds(s, prices.get(up)!, prices.get(down)!), madeUp) : madeUp;
      const cost = (day: string, side: Side) => real(side === 1 ? up : down, day);
      const bars = source === "Alpaca" ? { bars: s.map((x) => alpaca.get(c)!.get(x.day) ?? []) } : {};
      return dayTrade(s, fund, rules, { cost, ...bars, ...more });
    });
    const r = average(a!, b!);
    const at = r.days.flatMap((d, i) => (d >= from ? [i] : []));
    const pick = (x: number[]) => at.map((i) => x[i]!);
    return { days: at.map((i) => r.days[i]!), returns: pick(r.returns), exposure: pick(r.exposure), up: pick(r.up), down: pick(r.down) };
  };
  const alpaca = new Map<string, Map<string, Bar[]>>();
  const early = new Date(Date.parse(began) - 40 * DAY).toISOString().slice(0, 10);
  for (const c of ["BTC", "ETH"]) alpaca.set(c, await loadLiveBars(`${c}/USD`, early, END, calendar));
  const empty = [...alpaca.get("BTC")!.values()].flat().filter((b) => !b.volume).length;
  console.log("  half hours without a single Bitcoin trade on Alpaca:", empty, "of", [...alpaca.get("BTC")!.values()].flat().length);
  describe("3 since the real funds: made-up funds, Binance", variant("made up", "Binance"));
  describe("3 since the real funds: real funds, Binance", variant("real", "Binance"));
  describe("3 since the real funds: made-up funds, Alpaca", variant("made up", "Alpaca"));
  const live = variant("real", "Alpaca");
  describe("3 since the real funds: real funds, Alpaca", live);
  byYear(live);
  const follows = annual(live) > 0 && sharpe(live.returns, perYear(live)) >= 0.5;
  const whole = variant("real", "Binance", {}, "2016");
  atRealCosts(whole, [follows]);
  console.log("  a year from rises", percent(mean(whole.up) * 252), "and from falls", percent(mean(whole.down) * 252));
  for (const delay of [0, 2, 3, 5, 10]) describe(`  filled ${delay} minutes after the signal`, variant("real", "Binance", { delay }, "2016"));
  versions = 0;
}

if (only.has(4)) {
  const [signal, up, down] = ["QQQ", "TQQQ", "SQQQ"].map((s) => minutes.get(s)!);
  const fund = realFunds(signal!, up!, down!);
  const breakout = (stopAt: number | "candle", cost = 0.0003): Series => {
    const out = { days: [] as string[], returns: [] as number[], exposure: [] as number[] };
    for (let d = 15; d < signal!.length; d++) {
      const s = signal![d]!;
      let range = 0;
      for (let k = d - 14; k < d; k++) {
        const [before, day] = [signal![k - 1]!.close.at(-1)!, signal![k]!];
        range += (Math.max(before, ...day.high) - Math.min(before, ...day.low)) / 14;
      }
      const side = Math.sign(s.close[4]! - s.open) as -1 | 0 | 1;
      out.days.push(s.day);
      if (!side) {
        out.returns.push(0);
        out.exposure.push(0);
        continue;
      }
      const at = 5;
      const entry = s.close[at]!;
      const edge = side === 1 ? Math.min(...s.low.subarray(0, 5)) : Math.max(...s.high.subarray(0, 5));
      const distance = stopAt === "candle" ? Math.max(1e-9, side * (entry - edge)) : stopAt * range;
      const [stop, target] = [entry - side * distance, entry + side * 10 * distance];
      const weight = Math.min(1, 0.01 / ((3 * distance) / entry));
      let exit = s.length - 5;
      for (let m = at + 1; m < exit; m++) {
        const hit = side === 1 ? s.low[m]! <= stop : s.high[m]! >= stop;
        const won = stopAt === "candle" && (side === 1 ? s.high[m]! >= target : s.low[m]! <= target);
        if (hit || won) exit = m;
      }
      out.exposure.push(weight);
      out.returns.push(weight * ((fund(d, exit, side) / fund(d, at, side)) * (1 - cost) - 1 - cost));
    }
    return out;
  };
  describe("4 before costs, stop at 5% of the range", breakout(0.05, 0));
  describe("4 before costs, stop at the candle", breakout("candle", 0));
  describe("4 stop at the candle", breakout("candle"));
  judge("4 Opening range breakout", breakout(0.05), breakout(0.05, 0.0006), [breakout(0.0375), breakout(0.0625)]);
}

const AVERAGE = 200;
/** One fund, one decision a day at 15:50 New York time, filled a minute later. */
function swing(decide: (closes: number[], price: number, held: boolean) => boolean, cost = 0.0003): Series {
  const [signal, fund] = [minutes.get("QQQ")!, new Map(minutes.get("TQQQ")!.map((s) => [s.day, s]))];
  const closes = signal.map((s) => s.close.at(-1)!);
  const market: Market = {
    symbols: ["TQQQ"], cost: [cost],
    time: signal.map((s) => newYorkTime(s.day, s.length === 390 ? "15:51" : "12:51")),
    price: [Float64Array.from(signal, (s) => fund.get(s.day)!.close[s.length - 10]!)],
  };
  let held = false;
  return simulate(market, (t) => {
    const price = signal[t]!.close[signal[t]!.length - 11]!;
    held = decide(closes.slice(Math.max(0, t - 300), t), price, held);
    const recent = [...closes.slice(t - 20, t), price];
    const daily = std(recent.slice(1).map((c, i) => c / recent[i]! - 1));
    return [held ? Math.min(1, 0.02 / 3 / daily) : 0];
  }, { from: 260, bands });
}
const average = (closes: number[], price: number, n: number) => (mean(closes.slice(1 - n)) * (n - 1) + price) / n;

if (only.has(5)) {
  const trend = (n: number, cost?: number) => swing((c, p) => p > average(c, p, n), cost);
  judge("5 Nasdaq trend", trend(AVERAGE), trend(AVERAGE, 0.0006), [trend(150), trend(250)]);
}
if (only.has(6)) {
  const rsi = (prices: number[]) => {
    let [gain, loss] = [0, 0];
    for (let i = 1; i < prices.length; i++) {
      const change = prices[i]! - prices[i - 1]!;
      gain = (gain + Math.max(change, 0)) / 2;
      loss = (loss + Math.max(-change, 0)) / 2;
    }
    return 100 - 100 / (1 + gain / Math.max(loss, 1e-12));
  };
  const dip = (level: number, cost?: number) => swing((c, p, held) => held
    ? p <= average(c, p, 5) : p > average(c, p, AVERAGE) && rsi([...c.slice(-60), p]) < level, cost);
  judge("6 Buy the dip", dip(10), dip(10, 0.0006), [dip(7.5), dip(12.5)]);
}

if (only.has(7)) {
  const PAIRS = [["QQQ", "TQQQ", 0.0003], ["IWM", "TNA", 0.0003], ["SOXX", "SOXL", 0.0003], ["XLE", "ERX", 0.0008],
    ["EEM", "EDC", 0.0008], ["FXI", "YINN", 0.0008], ["TLT", "TMF", 0.0008], ["GLD", "UGL", 0.0008],
    ["SLV", "AGQ", 0.0008], ["USO", "UCO", 0.0008], ["UNG", "BOIL", 0.0008]] as const;
  const daily = await loadDaily(PAIRS.flatMap((pair) => pair.slice(0, 2) as string[]), END);
  const days = [...daily.get("QQQ")!.keys()];
  const filled = (symbol: string) => {
    let last = NaN;
    return days.map((d) => (last = daily.get(symbol)!.get(d) ?? last));
  };
  const signals = PAIRS.map(([s]) => filled(s));
  const every = (scale: number, multiple = 1, chosen = PAIRS.map((_, i) => i)): Series => {
    const rules: CryptoRules = {
      ...config.crypto, lookbacks: config.crypto.lookbacks.map((n) => Math.round(n * scale)),
      // The shared code counts 365 days in a year. Funds trade on 252.
      volatility: config.crypto.volatility * Math.sqrt(365 / 252),
    };
    const market: Market = {
      symbols: chosen.map((i) => PAIRS[i]![1]), time: days.map((d) => newYorkTime(d, "16:00")),
      price: chosen.map((i) => Float64Array.from(filled(PAIRS[i]![1]))), cost: chosen.map((i) => PAIRS[i]![2] * multiple),
    };
    let legs: Leg[][] = chosen.map(() => flat(rules));
    return simulate(market, (t) => {
      const views = chosen.map((i) => outlook(signals[i]!.slice(Math.max(0, t - 460), t), rules));
      // Size by the fund that is held, not by the index it follows.
      const sizes = market.price.map((p) => outlook(Array.from(p.subarray(Math.max(0, t - 100), t)), rules));
      legs = legs.map((l, i) => step(l, views[i]!, signals[chosen[i]!]![t]!));
      return weigh(legs.map((l, i) => ({ legs: l, view: sizes[i]! })), rules);
    }, { from: 360, bands });
  };
  for (const i of PAIRS.keys()) describe(`7 alone: ${PAIRS[i]![1]}`, every(1, 1, [i]));
  judge("7 One rule, every market", every(1), every(1, 2), [every(0.75), every(1.25)]);
}

if (only.has(8)) {
  // Bid-ask spreads measured on Alpaca on 22 December 2026, halved.
  const half: Record<string, number> = { BTC: 0.00012, ETH: 0.00014, SOL: 0.00045 };
  const orders: { t: number; coin: string; side: 1 | -1; size: number }[] = [];
  simulate(crypto.market(hourly), crypto.trend(hourly, config.crypto), {
    from: FROM, bands, limits,
    onTrade: (t, i, side, size) => orders.push({ t, coin: COINS[i]!, side: side === "buy" ? 1 : -1, size }),
  });
  let chosen: [number, number] = [0, 0];
  for (const wait of [5, 15, 30, 60]) {
    const fills = orders.map(({ t, coin, side, size }) => {
      const m = coins.get(coin)!;
      const h = half[coin]!;
      const at = (hourly.time[t]! + 60 * MINUTE - m.start) / MINUTE;
      const middle = m.close[at - 1]!;
      const limit = middle * (1 - side * h);
      let filled = false;
      for (let k = at; k < at + wait && k < m.close.length; k++) {
        // The paper account fills a waiting order only once the other side of the book reaches it.
        filled ||= side === 1 ? m.low[k]! * (1 + h) <= limit : m.high[k]! * (1 - h) >= limit;
      }
      const later = m.close[Math.min(at + wait, m.close.length) - 1]!;
      const cost = filled ? 0.0015 - h : side * (later / middle - 1) + h + 0.0025;
      return { size, now: h + 0.0025, cost, filled, year: new Date(hourly.time[t]!).getUTCFullYear() };
    });
    const by = (from: number, to: number) => {
      const r = fills.filter((x) => x.year >= from && x.year <= to);
      const total = r.reduce((s, x) => s + x.size, 0);
      const weighted = (f: (x: (typeof r)[number]) => number) => r.reduce((s, x) => s + f(x) * x.size, 0) / total;
      const years = to - from + 1;
      const saves = (weighted((x) => x.now - x.cost) * total) / years;
      return { saves, text: `cost now ${(1e4 * weighted((x) => x.now)).toFixed(1)}bp, waiting ${(1e4 * weighted((x) => x.cost)).toFixed(1)}bp, ` +
        `filled ${percent(weighted((x) => Number(x.filled)))}, saves ${percent(saves)} a year` };
    };
    const [early, late] = [by(2019, 2022), by(2023, 2026)];
    console.log(`8 wait ${wait} minutes:`.padEnd(22), "to 2022", early.text, "| 2023-26", late.text);
    versions++;
    if (wait === 15) chosen = [early.saves, late.saves];
  }
  add({
    idea: 8, name: "Cheaper crypto orders", early: chosen[0], late: chosen[1], sharpe: null, marks: [],
    passed: chosen.every((x) => x > 0),
  });
  // It works, but too little to be worth orders that can hang for minutes.
  rows.at(-1)!.used = false;
  console.log();
}

if (only.has(9)) {
  const strategy = crypto.trend(hourly, config.crypto);
  const weights: number[][] = [];
  for (let t = FROM; t < hourly.time.length; t++) weights[t] = strategy(t, hourly.close.map((c) => c[t]!)).map((w) => w ?? 0);
  const inside: Series = { days: [], returns: [] };
  const plain: Series = { days: [], returns: [] };
  const paid: Series = { days: [], returns: [] };
  for (const [day, length] of calendar) {
    const open = newYorkTime(day, "09:31");
    const close = open + (length - 6) * MINUTE;
    const t = Math.floor((open - hourly.time[0]!) / (60 * MINUTE)) - 1;
    if (!weights[t]) continue;
    const moves = COINS.map((c) => {
      const m = coins.get(c)!;
      return m.close[(close - m.start) / MINUTE - 1]! / m.close[(open - m.start) / MINUTE - 1]! - 1;
    });
    const held = weights[t]!.reduce((a, b) => a + b, 0);
    inside.days.push(day);
    inside.returns.push(moves.reduce((s, r, i) => (weights[t]![i] ? s + r * weights[t]![i]! : s), 0));
    plain.days.push(day);
    plain.returns.push(moves[0]!);
    paid.days.push(day);
    paid.returns.push(-inside.returns.at(-1)! - 2 * 0.0003 * held);
  }
  describe("9 what the coins earn in US hours", inside, "(positive means skipping them costs money)");
  describe("9 Bitcoin itself in US hours", plain);
  describe("9 gain from skipping US hours, after costs", paid);
  const [early, late] = [annual(paid, "2016", SPLIT), annual(paid, SPLIT)];
  add({
    idea: 9, name: "Crypto outside US hours only", early, late, sharpe: null, marks: [], passed: early > 0 && late > 0,
  }, 2);
  console.log();
}

if (only.has(10)) {
  const rules = config.crypto;
  const names = [...COINS, ...COINS.map((c) => `${c} inverse`)];
  // An inverse fund moves -1 times the coin since the last New York close, less a yearly fee of 1%.
  const closing = new Set([...calendar].map(([d, n]) => newYorkTime(d, n === 390 ? "16:00" : "13:00")));
  const times = hourly.time.map((t) => t + 60 * MINUTE);
  const inverse = hourly.close.map((c) => {
    let [base, anchor] = [1, NaN];
    return Float64Array.from(c, (p, t) => {
      if (Number.isNaN(p)) return NaN;
      if (Number.isNaN(anchor)) anchor = p;
      const value = base * (1 - (p / anchor - 1));
      if (closing.has(times[t]!)) [base, anchor] = [value * (1 - 0.01 / 252), p];
      return value;
    });
  });
  const market: Market = {
    symbols: names, time: times, price: [...hourly.close, ...inverse],
    cost: [...COINS.map((c) => crypto.COSTS[c]!), 0.0008, 0.0008, 0.0008],
  };
  const daily = hourly.close.map((c) => Array.from({ length: c.length / 24 }, (_, d) => c[d * 24 + 23]!));
  const twoWay = (mode: "net" | "short only"): Strategy => {
    let longs = COINS.map(() => flat(rules));
    let shorts = COINS.map(() => flat(rules));
    let views: ReturnType<typeof outlook>[] = [];
    let mirrored: ReturnType<typeof outlook>[] = [];
    return (t, price) => {
      const day = Math.floor(t / 24);
      if (t % 24 === 0 || !views.length) {
        const past = daily.map((c) => c.slice(Math.max(0, day - 360), day).filter((x) => !Number.isNaN(x)));
        views = past.map((c) => outlook(c, rules));
        mirrored = past.map((c) => outlook(c.map((x) => -x), rules));
      }
      longs = longs.map((l, i) => step(l, views[i]!, price[i]!));
      shorts = shorts.map((l, i) => step(l, mirrored[i]!, -price[i]!));
      const net = longs.map((l, i) => (mode === "net" ? share(l) : 0) - share(shorts[i]!));
      const size = net.map((n, i) => views[i]!.volatility ? (n * rules.volatility) / views[i]!.volatility! / COINS.length : 0);
      const gross = size.reduce((s, x) => s + Math.abs(x), 0);
      const scaled = size.map((x) => x / Math.max(1, gross));
      return [...scaled.map((x) => Math.max(0, x)), ...scaled.map((x) => closing.has(times[t]!) ? Math.max(0, -x) : null)];
    };
  };
  describe("10 the falling side alone", simulate(market, twoWay("short only"), { from: FROM, bands }));
  const both = simulate(market, twoWay("net"), { from: FROM, bands, limits });
  describe("10 both directions, netted", both);
  describe("10 for comparison, the desk today", desk);
  const [early, late] = [[SPLIT, "2016"], ["2027", SPLIT]].map(([to, from]) => annual(both, from, to) - annual(desk, from, to));
  add({
    idea: 10, name: "Bet on falling crypto", early: early!, late: late!, sharpe: null, marks: [],
    passed: early! > 0 && late! > 0,
  }, 1);
  console.log();
}

if (only.has(11)) {
  const all = await listings();
  const list = all.filter(isCompany);
  const known = ["TWTR", "ATVI", "SIVB", "FRC", "XLNX", "CELG", "AGN", "WFM", "VMW", "SPLK", "ABMD", "TIF", "CERN", "BBBY", "YHOO"];
  console.log("assets", all.length, "| companies", list.length, "of which delisted", list.filter((a) => a.status !== "active").length,
    "| known delisted in the list:", known.filter((k) => list.some((a) => a.symbol === k)).join(" "));
  const symbols = [...new Set([...list.map((a) => a.symbol), ...known])].sort();
  const days = [...calendar.keys()];
  const table = await loadTable(symbols, days, END);
  console.log("symbols with prices", table.symbols.length, "| known delisted with prices:",
    known.filter((k) => table.symbols.includes(k)).join(" "));
  const spy = (await loadDaily(["SPY"], END)).get("SPY")!;
  const closes = days.map((d) => spy.get(d) ?? NaN);
  const rules: StockRules = { universe: 1000, hold: 20, from: 252, to: 21, average: 200 };
  const above = (day: number) => calm(closes.slice(Math.max(0, day - rules.average + 1), day + 1), rules.average);
  const test = (change: Partial<StockRules>, cost = 0.001) => stockMomentum(table, { ...rules, ...change }, above, cost);
  const main = test({});
  for (const universe of [100, 500, 2000, 4000]) describe(`11 from the ${universe} most traded`, test({ universe }));
  describe("11 without the market filter", stockMomentum(table, rules, () => true, 0.001));
  describe("11 every week", stockMomentum(table, rules, above, 0.001, { every: "week" }));
  describe("11 hold 50", test({ hold: 50 }));
  // Owning the whole list should look like the stock market. If it doesn't, the test is broken.
  const count = versions;
  for (const universe of [1000, 100]) {
    describe(`  check: own all ${universe}`, stockMomentum(table, { ...rules, universe }, () => true, 0.001, { everything: true }));
  }
  const market = closes.map((c, i) => (i ? c / closes[i - 1]! - 1 : 0));
  describe("  check: the S&P 500 fund", { days: main.days, returns: market.slice(-main.days.length) });
  versions = count;
  judge("11 Buy the strongest stocks", main, test({}, 0.002), [test({ from: 189 }), test({ from: 315 })]);
  console.log("turnover a year", main.turnover.toFixed(1), "| ended by delisting", main.delisted.join(", "));
  console.log("biggest days", main.jumps.map((j) => `${j.symbol} ${j.day} ${percent(j.move).trim()}`).join(", "));
  for (const [d, p] of [...main.picks].filter((_, i) => i % 6 === 0)) console.log(d, p.join(" "));
}

if (only.size === 11) {
  // The desk with the ideas that passed, swinging as much as it did without them.
  const passed = rows.filter((r) => r.passed && pods.has(r.idea)).map((r) => pods.get(r.idea)!);
  const before = together(hourly, [], [1], calendar);
  const { shares, result } = size(hourly, passed, volatility(before, 365), calendar);
  describe("The desk before", before);
  byYear(before);
  describe(`With ${passed.map((p) => p.name).join(", ")}`, result, `shares ${shares.map((s) => s.toFixed(2)).join(" ")}`);
  byYear(result);
  // Not used to choose a size. It shows whether the chosen one is a lucky pick among its neighbours.
  for (const trends of [1, 0.75, 0.5]) {
    for (const trades of [1, 2, 3]) {
      describe(`  crypto ${trends}, day trades ${trades}`, together(hourly, passed, [trends, ...passed.map(() => trades)], calendar));
    }
  }
  const short = (r: Series) => ({
    early: annual(r, "2016", SPLIT), late: annual(r, SPLIT), volatility: volatility(r, 365),
    fall: summarise(r.days, r.returns, 365).maxDrawdown,
  });
  rows.sort((a, b) => a.idea - b.idea);
  const output = { ideas: rows, controls, desk: { before: short(before), after: short(result) } };
  await writeFile("site/data/study.json", `${JSON.stringify(output, (_, v: unknown) =>
    typeof v === "number" ? Number(v.toPrecision(4)) : v, 1)}\n`);
}
