/** Every idea in docs/study-2.md, judged by the rules written there. */

import { writeFile } from "node:fs/promises";
import { config } from "../src/config.ts";
import { mean, median, sharpe, std, summarise } from "../src/core/stats.ts";
import { newYorkTime } from "../src/live/alpaca.ts";
import {
  FIRST_YEAR, listings, loadCalendar, loadDaily, loadMinutes, loadPrinted, loadTable, type Session, sessions,
} from "./alpaca.ts";
import { type Hourly, loadHourly } from "./binance.ts";
import * as bots from "./bots.ts";
import {
  candidates, type Feed, follow, type History, openings, paths, type Pick, pick, RULES, spreads, type Trade,
} from "./busiest.ts";
import * as crypto from "./crypto.ts";
import { dayPods, simulateDesk } from "./desk.ts";
import { type Market, simulate } from "./engine.ts";
import { bet, loadIndex } from "./fear.ts";
import {
  add, annual, atRealCosts, byYear, compareWith, cut, describe, END, judge, percent, perYear, pods, realCosts, rows,
  type Series, SPLIT, tally,
} from "./judge.ts";
import { type CoinMinutes, loadCoin } from "./minutes.ts";
import { type Pod, size, together, volatility } from "./pods.ts";
import { isCompany } from "./stocks.ts";

const MINUTE = 60_000;
/** The bot sells this many minutes before the close. */
const EXIT = 5;
const { bands, limits } = config;
const only = new Set((process.argv[2] ?? "12,13,14,15,16,17").split(",").map(Number));
const calendar = await loadCalendar(END);
const days = [...calendar.keys()];
const COINS = config.crypto.pairs.map((p) => p.replace("/USD", ""));
/** The first day of the desk's backtest, in minutes since the start of the crypto prices. */
const FROM = 365 * 1440;

const { desk } = await simulateDesk();
compareWith(desk);
describe("The desk today", desk);
console.log();
tally.versions = 0;

const windows: [string, string][] = [["2016", SPLIT], [SPLIT, "2027"]];
/** For an idea that changes something the desk already does: more return in both periods, no worse Sharpe ratio. */
function compare(idea: number, name: string, before: Series, after: Series) {
  const ratio = (s: Series, [f, t]: [string, string]) => sharpe(cut(s, f, t).returns, 365);
  const gains = windows.map(([f, t]) => annual(after, f, t) - annual(before, f, t));
  const marks = [gains.every((g) => g > 0), windows.every((w) => ratio(after, w) >= ratio(before, w))];
  console.log(`  ${idea} changes the return by`, gains.map(percent).join(" and"), "| Sharpe",
    windows.map((w) => `${ratio(before, w).toFixed(2)} to ${ratio(after, w).toFixed(2)}`).join(", then "),
    "| marks", marks.map((m) => (m ? "pass" : "FAIL")).join(" "), "\n");
  add({ idea, name, early: gains[0]!, late: gains[1]!, sharpe: null, marks, passed: marks.every(Boolean) });
}

if (only.has(12) || only.has(13)) {
  const coins = new Map<string, CoinMinutes>();
  for (const c of COINS) coins.set(c, await loadCoin(c, "2018-01", END.slice(0, 7)));

  if (only.has(12)) {
    const every = (n: number): Series => {
      const minutes = COINS.map((c) => coins.get(c)!);
      const length = minutes[0]!.close.length / n;
      const sum = (x: Float32Array, i: number) => {
        let s = 0;
        for (let k = i * n; k < (i + 1) * n; k++) s += x[k]!;
        return s;
      };
      const data: Hourly = {
        coins: COINS, step: n * MINUTE, time: Array.from({ length }, (_, i) => minutes[0]!.start + i * n * MINUTE),
        close: minutes.map((m) => Float64Array.from({ length }, (_, i) => m.close[(i + 1) * n - 1]!)),
        volume: minutes.map((m) => Float64Array.from({ length }, (_, i) => sum(m.dollars, i))),
      };
      const r = simulate(crypto.market(data), crypto.trend(data, config.crypto), { from: FROM / n, bands, limits });
      describe(`12 checked every ${n} minutes`, r, `trades a year ${r.trades.toFixed(0)}, costs ${percent(r.costs)}`);
      return r;
    };
    const hour = every(60);
    tally.versions = 0;
    every(15);
    every(5);
    compare(12, "React at once", hour, every(1));
  }

  if (only.has(13)) {
    const from = FROM;
    const grid = (step: number, fee = 1) => bots.average(COINS.map((c) => bots.grid(coins.get(c)!, from,
      { step, reach: 0.2, maker: 0.0015 * fee, taker: crypto.COSTS[c]! * fee })));
    const main = grid(0.01);
    judge("13 Grid bot", main, grid(0.01, 2), [grid(0.0075), grid(0.0125)]);
    byYear(main);
    console.log(`  ${main.trades} trades`);
    const trailing = (stop: number, fee = 1) => bots.average(COINS.map((c) => bots.trailing(coins.get(c)!, from,
      { stop, arm: 0.05, trail: 0.02, rest: 60, cost: crypto.COSTS[c]! * fee })));
    const second = trailing(0.03);
    judge("13 Trailing stop bot", second, trailing(0.03, 2), [trailing(0.0225), trailing(0.0375)]);
    byYear(second);
    console.log(`  ${second.trades} trades`);
    describe("  the grid without costs", grid(0.01, 0));
    describe("  the trailing stop without costs", trailing(0.03, 0));
    tally.versions = 0;
    console.log();
  }
}

if (only.has(14)) {
  const list = (await listings()).filter(isCompany).map((a) => a.symbol).sort();
  const table = await loadTable([...new Set(list)], days, END);
  // Nobody who never traded five million dollars a day can trade a million shares above $5.
  const big = table.dollars.flatMap((d, i) => {
    let sum = 0;
    for (let k = 0; k < d.length; k++) {
      sum += d[k]! - (k >= RULES.days ? d[k - RULES.days]! : 0);
      if (sum / RULES.days >= RULES.shares * RULES.price * 0.9) return [i];
    }
    return [];
  });
  const printed = await loadPrinted(big.map((i) => table.symbols[i]!), days, END);
  const rowsOf = big.filter((i) => printed.has(table.symbols[i]!));
  const history: History = {
    symbols: rowsOf.map((i) => table.symbols[i]!), days, printed: rowsOf.map((i) => printed.get(table.symbols[i]!)!),
    adjusted: rowsOf.map((i) => table.close[i]!),
  };
  const who = candidates(history);
  const counts = who.map((w) => w.length);
  console.log("14 companies that ever qualify", history.symbols.length, "| on a day: median", median(counts.filter(Boolean)), "| lately",
    counts.slice(-5).join(" "));

  const found = new Map<Feed, Awaited<ReturnType<typeof openings>>>();
  found.set("sip", await openings(history, who, "sip", "2016"));
  found.set("iex", await openings(history, who, "iex", "2020-07-27"));
  const picks = (feed: Feed) => days.map((_, d) => (d > 2 * RULES.days ? pick(who[d]!, found.get(feed)!, d) : []));
  const chosen: Record<Feed, Pick[][]> = { sip: picks("sip"), iex: picks("iex") };
  const began = days[chosen.iex.findIndex((p) => p.length)]!;
  console.log("  stocks a day", mean(chosen.sip.map((p) => p.length)).toFixed(1), "| free feed since", began,
    "| same choice", percent(mean(chosen.iex.flatMap((p, d) => p.map((x) => Number(chosen.sip[d]!.some((y) => y.row === x.row)))))));
  for (const d of [600, 1200, 1800, 2400]) {
    console.log(" ", days[d], chosen.sip[d]!.map((p) => `${history.symbols[p.row]}${p.side === 1 ? "+" : "-"}`).join(" "));
  }

  interface Version { feed: Feed; first: number; stop: number; leverage: number }
  const base: Version = { feed: "sip", first: RULES.opening, stop: RULES.stop, leverage: RULES.leverage };
  const versions = {
    main: base, tight: { ...base, stop: 0.075 }, wide: { ...base, stop: 0.125 }, unborrowed: { ...base, leverage: 1 },
    late: { ...base, first: 21 }, iex: { ...base, feed: "iex" }, "iex unborrowed": { ...base, feed: "iex", leverage: 1 },
    "late unborrowed": { ...base, first: 21, leverage: 1 },
  } satisfies Record<string, Version>;
  type Name = keyof typeof versions;
  const trades = Object.fromEntries(Object.keys(versions).map((k) => [k, [] as Trade[]])) as Record<Name, Trade[]>;
  let lost = 0;
  for (let year = FIRST_YEAR; year <= Number(END.slice(0, 4)); year++) {
    const wanted = new Map<number, number[]>();
    days.forEach((day, d) => {
      if (!day.startsWith(String(year))) return;
      const both = [...new Set([...chosen.sip[d]!, ...chosen.iex[d]!].map((p) => p.row))];
      if (both.length) wanted.set(d, both);
    });
    const path = await paths(history, String(year), wanted);
    for (const d of wanted.keys()) {
      const end = calendar.get(days[d]!)! - EXIT;
      for (const [name, v] of Object.entries(versions) as [Name, Version][]) {
        for (const p of chosen[v.feed][d]!) {
          const minutes = path(d, p.row);
          if (!minutes) {
            lost++;
            continue;
          }
          const distance = v.stop * p.range;
          const trade = follow(minutes, p.side, p.side === 1 ? p.high : p.low, distance, v.first, end);
          if (!trade) continue;
          trades[name].push({
            day: days[d]!, symbol: history.symbols[p.row]!, side: p.side, ...trade,
            weight: Math.min(v.leverage, RULES.risk / (distance / trade.entry)) / RULES.picks,
          });
        }
      }
    }
  }
  console.log("  chosen stocks without minute prices:", lost, "| trades a day", (trades.main.length / days.length).toFixed(1));

  type Cost = (when: "in" | "out", day: string) => number;
  const series = (list: readonly Trade[], cost: Cost, from = days[2 * RULES.days + 1]!): Series => {
    const [sums, used] = [new Map<string, number>(), new Map<string, number>()];
    for (const t of list) {
      const gain = t.side * (t.exit / t.entry - 1) - cost("in", t.day) - cost("out", t.day);
      sums.set(t.day, (sums.get(t.day) ?? 0) + t.weight * gain);
      // Alpaca lends three dollars for each of the account's own, until the evening.
      used.set(t.day, (used.get(t.day) ?? 0) + t.weight / RULES.leverage);
    }
    const all = days.filter((d) => d >= from);
    return { days: all, returns: all.map((d) => sums.get(d) ?? 0), exposure: all.map((d) => used.get(d) ?? 0) };
  };
  const free: Cost = () => 0;
  describe("14 as published, before costs, 2016 to 2023", cut(series(trades.main, free), "2016", "2024"), "the paper made 41.6% a year with a Sharpe ratio of 2.81");
  describe("14 before costs, all years", series(trades.main, free));
  const measured = await spreads(trades.main, 600);
  console.log("  half the spread, in and out:", measured.years.map(([y, a, b]) => `${y} ${(100 * a).toFixed(3)}% ${(100 * b).toFixed(3)}%`).join("  "));
  const real = (times = 1): Cost => (when, day) => times * (measured.cost(when, day) + 0.0001);
  const win = trades.main.filter((t) => t.side * (t.exit - t.entry) > 0);
  console.log("  trades that win", percent(win.length / trades.main.length), "| stopped", percent(mean(trades.main.map((t) => Number(t.stopped)))),
    "| average size", percent(mean(trades.main.map((t) => t.weight))), "| average move for it", percent(mean(trades.main.map((t) => t.side * (t.exit / t.entry - 1)))));
  tally.versions = 0;
  const main = series(trades.main, real());
  judge("14 Day trade the busiest stocks", main, series(trades.main, real(2)), [series(trades.tight, real()), series(trades.wide, real())]);
  byYear(main);
  for (const side of [1, -1] as const) {
    describe(`  only ${side === 1 ? "up" : "down"}`, series(trades.main.filter((t) => t.side === side), real()));
  }
  tally.versions = 0;
  describe("14 without borrowing", series(trades.unborrowed, real()));
  for (const name of ["iex", "late", "iex unborrowed", "late unborrowed"] as const) {
    const from = name.startsWith("iex") ? began : undefined;
    const s = series(trades[name], real(), from);
    describe(`14 ${name}, before costs`, series(trades[name], free, from));
    describe(`14 ${name}`, s);
    byYear(s);
    tally.versions--;
  }
  describe(`14 with the paid feed since ${began}`, cut(main, began, "2027"));
  tally.versions--;
  rows.at(-1)!.versions += tally.versions;
  tally.versions = 0;
  console.log();
}

if (only.has(15)) {
  const [vix, later] = [await loadIndex("VIX", END), await loadIndex("VIX3M", END)];
  const spy = (await loadDaily(["SPY"], END)).get("SPY")!;
  const FUNDS = ["SVXY", "SVIX", "VIXY"];
  const prices = new Map<string, Map<string, Session>>();
  for (const m of await loadMinutes(FUNDS, END)) prices.set(m.symbol, new Map(sessions(m, calendar).map((s) => [s.day, s])));
  console.log("15 closing values", vix.size, later.size, "| funds since",
    FUNDS.map((f) => `${f} ${[...prices.get(f)!.keys()][0]}`).join(", "));
  // SVXY moved once against VIX futures until 27 February 2018 and half as much since. SVIX came in 2022.
  const [calmer, full] = ["2018-02-28", [...prices.get("SVIX")!.keys()][1]!];
  const run = (window: number, cost: number | ((fund: string, day: string) => number), delay = 1): Series => {
    const from = 15;
    const market: Market = {
      symbols: FUNDS, cost: FUNDS.map((f) => (typeof cost === "number" ? cost : mean(days.map((d) => cost(f, d))))),
      time: days.map((d) => newYorkTime(d, "09:46")),
      price: FUNDS.map((f) => {
        let last = NaN;
        return Float64Array.from(days, (d) => (last = prices.get(f)!.get(d)?.close[15] ?? last));
      }),
    };
    return simulate(market, (t) => {
      const day = days[t]!;
      const known = days[t - delay]!;
      const [now, three] = [vix.get(known), later.get(known)];
      if (!now || !three) return [0, 0, 0];
      const closes = days.slice(t - delay - window, t - delay + 1).map((d) => spy.get(d)!);
      const moved = std(closes.slice(1).map((c, i) => c / closes[i]! - 1)) * Math.sqrt(252) * 100;
      const size = bet(now, three, now - moved);
      const against = Math.max(0, -size);
      return [
        day < calmer ? against : day < full ? Math.min(1, 2 * against) : 0, day < full ? 0 : against, Math.max(0, size),
      ];
    }, { from, bands });
  };
  const main = run(10, 0.0008);
  judge("15 Get paid for fear", main, run(10, 0.0016), [run(8, 0.0008), run(12, 0.0008)]);
  byYear(main);
  const at = main.days.findIndex((d) => d >= "2018-02-01");
  console.log("  February 2018:", main.days.slice(at, at + 6).map((d, i) => `${d} ${percent(main.returns[at + i]!).trim()} (VIX ${vix.get(d)}, later ${later.get(d)})`).join("  "));
  console.log("  worst days:", [...main.returns.keys()].sort((a, b) => main.returns[a]! - main.returns[b]!).slice(0, 5)
    .map((i) => `${main.days[i]} ${percent(main.returns[i]!).trim()}`).join("  "));
  const real = await realCosts(FUNDS, "2016");
  atRealCosts(run(10, real));
  tally.versions = 0;
  describe("  a day later", run(10, 0.0008, 2));
  tally.versions = 0;
  console.log();
}

if (only.has(16)) {
  const [signal, fund] = (await loadMinutes(["QQQ", "TQQQ"], END)).map((m) => sessions(m, calendar));
  const held = new Map(fund!.map((s) => [s.day, s]));
  const closes = signal!.map((s) => s.close.at(-1)!);
  const run = (average: number, cost: (day: string) => number): Series => {
    const out = { days: [] as string[], returns: [] as number[], exposure: [] as number[] };
    for (let d = 260; d + 1 < signal!.length; d++) {
      const s = signal![d]!;
      const price = s.close[s.length - EXIT - 1]!;
      const [today, next] = [held.get(s.day)!, held.get(signal![d + 1]!.day)!];
      const recent = [...closes.slice(d - 20, d), price];
      const daily = std(recent.slice(1).map((c, i) => c / recent[i]! - 1));
      const on = !average || price > (mean(closes.slice(d - average + 1, d)) * (average - 1) + price) / average;
      const weight = on ? Math.min(1, 0.02 / 3 / daily) : 0;
      const move = next.close[EXIT]! / today.close[today.length - EXIT]!;
      out.days.push(next.day);
      out.returns.push(weight * (move * (1 - cost(next.day)) - 1 - cost(s.day)));
      out.exposure.push(weight);
    }
    return out;
  };
  const main = run(200, () => 0.0003);
  judge("16 Own the Nasdaq at night", main, run(200, () => 0.0006), [run(150, () => 0.0003), run(250, () => 0.0003)]);
  byYear(main);
  const real = await realCosts(["TQQQ"]);
  atRealCosts(run(200, (day) => real("TQQQ", day)));
  tally.versions = 0;
  describe("  every night, without the average", run(0, () => 0.0003));
  rows.at(-1)!.versions += tally.versions;
  tally.versions = 0;
  console.log();
}

const hourly = await loadHourly(COINS, "2018-01", END.slice(0, 7));
/** The day trades of the desk as a pod of their own, from its simulation. */
const trades: Pod[] = [];
if (only.has(17)) {
  trades.push(...await dayPods(calendar));
  const cap = limits.single;
  const share = config.crypto.share;
  const lent = trades.map((p): Pod => {
    // One position stays under its limit, and a dollar of it ties up 75 cents.
    const fits = p.exposure!.map((x) => (x > cap ? cap / x : 1));
    return { ...p, returns: p.returns.map((r, i) => r * fits[i]!), exposure: p.exposure!.map((x, i) => x * fits[i]! * 0.75) };
  });
  const [before, after] = [trades, lent].map((p) => together(hourly, p, [share, ...p.map(() => 1)], calendar));
  describe("17 the desk without borrowing", before!);
  tally.versions = 0;
  describe("17 the desk with it", after!);
  compare(17, "Borrow for a few hours", before!, after!);
}

const joined = rows.filter((r) => r.passed && pods.has(r.idea));
console.log("passed:", rows.filter((r) => r.passed).map((r) => `${r.idea} ${r.name}`).join(", ") || "nothing");
if (joined.length) {
  const all = [...await dayPods(calendar), ...joined.map((r) => pods.get(r.idea)!)];
  const { shares, result } = size(hourly, all, volatility(desk, 365), calendar);
  describe("The desk before", desk);
  describe(`With ${joined.map((r) => r.name).join(", ")}`, result, `shares ${shares.map((s) => s.toFixed(2)).join(" ")}`);
  byYear(result);
}
if (only.size === 6) {
  const short = (r: Series) => ({
    early: annual(r, "2016", SPLIT), late: annual(r, SPLIT), volatility: volatility(r, 365),
    fall: summarise(r.days, r.returns, 365).maxDrawdown, sharpe: sharpe(r.returns, perYear(r)),
  });
  await writeFile("site/data/study-2.json", `${JSON.stringify({ ideas: rows, desk: short(desk) }, (_, v: unknown) =>
    typeof v === "number" ? Number(v.toPrecision(4)) : v, 1)}\n`);
}
