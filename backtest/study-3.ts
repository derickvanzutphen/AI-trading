/** Every idea in docs/study-3.md, judged by the rules written there. */

import { writeFile } from "node:fs/promises";
import { config } from "../src/config.ts";
import { mean, sharpe, summarise } from "../src/core/stats.ts";
import { newYorkTime } from "../src/live/alpaca.ts";
import { listings, loadCalendar, loadDaily, loadMinutes, loadTable, sessions } from "./alpaca.ts";
import { loadHourly } from "./binance.ts";
import {
  type Book, COMPANIES, type Cost, type EventRules, events, hold, measureCosts, newsDays, nightBook, select, wildest,
} from "./companies.ts";
import * as crypto from "./crypto.ts";
import { dayPods } from "./desk.ts";
import type { Strategy } from "./engine.ts";
import { loadCompanies } from "./filings.ts";
import { everyMarket, MARKETS, nasdaqNights } from "./idle.ts";
import {
  add, annual, byYear, chosen, compareWith, cut, describe, END, judge, percent, perYear, pods, realCosts, rows, type Series,
  SPLIT, tally,
} from "./judge.ts";
import { type Pod, together, volatility } from "./pods.ts";
import * as ranking from "./ranking.ts";
import { isCompany } from "./stocks.ts";

const ALL = [19, 20, 21, 22, 23, 24];
const only = chosen(ALL);
const calendar = await loadCalendar(END);
const days = [...calendar.keys()];
const hourly = await loadHourly(config.crypto.pairs.map((p) => p.replace("/USD", "")), "2018-01", END.slice(0, 7));

/** The live rules, with more sources of profit that use idle money. */
const trades: Pod[] = (await dayPods(calendar)).map((p) => ({ ...p, turn: 2 }));
const account = (more: readonly Pod[] = [], trend?: Strategy): Series => together(
  hourly, [...trades, ...more], [config.crypto.share, ...trades.map(() => 1), ...more.map(() => 1)], calendar, trend && { trend });
const desk = account();
compareWith(desk);
describe("The desk today", desk);
byYear(desk);
console.log();
tally.versions = 0;

const windows: [string, string][] = [["2016", SPLIT], [SPLIT, "2027"]];
const ratio = (s: Series, [from, to]: [string, string]) => sharpe(cut(s, from, to).returns, 365);
/** More return in both periods, and no lower Sharpe ratio in either. */
function better(name: string, after: Series, before = desk): boolean[] {
  const gains = windows.map(([f, t]) => annual(after, f, t) - annual(before, f, t));
  const marks = [gains.every((g) => g > 0), windows.every((w) => ratio(after, w) >= ratio(before, w))];
  console.log(`  the desk ${name}: return`, gains.map((g) => percent(g).trim()).join(" and "), "| Sharpe",
    windows.map((w) => `${ratio(before, w).toFixed(2)} to ${ratio(after, w).toFixed(2)}`).join(", then "),
    "| fall", percent(summarise(before.days, before.returns, 365).maxDrawdown), "to",
    percent(summarise(after.days, after.returns, 365).maxDrawdown), "|", marks.map((m) => (m ? "pass" : "FAIL")).join(" "));
  return marks;
}
/** What joins the desk if its idea passes. */
const ready = new Map<number, { pod?: Pod; trend?: Strategy }>();

if ([19, 20, 21].some((i) => only.has(i))) {
  const list = (await listings()).filter(isCompany).map((a) => a.symbol).sort();
  const table = await loadTable([...new Set(list)], days, END);
  const spy = (await loadDaily(["SPY"], END)).get("SPY")!;
  let last = NaN;
  const bell = days.map((d) => newYorkTime(d, calendar.get(d) === 210 ? "13:00" : "16:00"));
  const s = select(table, bell, days.map((d) => (last = spy.get(d) ?? last)));
  const ends = new Map(s.symbols.map((symbol, row) => [symbol, days[s.close[row]!.findLastIndex((c) => !Number.isNaN(c))]!]));
  const companies = await loadCompanies(ends, END);
  const news = newsDays(s, companies);
  const { cost, table: costs } = await measureCosts(s);
  console.log("companies that were ever among the", COMPANIES, "most traded:", s.symbols.length, "| found at the SEC", companies.size,
    "| delisted since", [...ends.values()].filter((d) => d < END).length);
  const covered = (year: string) => {
    const [with_, all] = [new Set<number>(), new Set<number>()];
    let [told, count] = [0, 0];
    s.days.forEach((day, d) => {
      if (!day.startsWith(year)) return;
      for (const row of s.members[d]!) {
        all.add(row);
        if (news[row]![d]) with_.add(row);
        told += news[row]![d]!;
        count++;
      }
    });
    return `${year} ${percent(with_.size / all.size).trim()} of companies, ${percent(told / count).trim()} of days`;
  };
  console.log("with news:", ["2017", "2019", "2021", "2023", "2025", "2026"].map(covered).join(" | "));
  const hours = Array<number>(24).fill(0);
  for (const c of companies.values()) for (const t of c.news) hours[Number(new Date(t).toLocaleString("en-US", { timeZone: "America/New_York", hour: "2-digit", hourCycle: "h23" }))]!++;
  console.log("filings by hour in New York:", hours.join(" "));
  console.log(costs.join("\n"), "\n");
  tally.versions = 0;
  const twice: Cost = (rank, day, when) => 2 * cost(rank, day, when);
  const free: Cost = () => 0;
  /** A book gets twice the money that it ties up, because Alpaca lends a dollar overnight for each own dollar. */
  const asPod = (name: string, b: Book): Pod => ({
    name, turn: 1, days: b.days, returns: b.returns.map((r) => 2 * r), exposure: b.exposure.map((e) => 2 * e),
  });
  const parts = (b: Book) => console.log("  a year: from rises", percent(b.long).trim(), "from falls", percent(b.short).trim(),
    "costs", percent(b.costs).trim(), "| positions", b.positions.toFixed(0), "| deposit", percent(mean(b.exposure)).trim());

  if (only.has(19)) {
    const from = days.findIndex((d) => d >= "2017-02");
    const rules: EventRules = { move: 0.1, days: 20, withNews: 1, withoutNews: -1 };
    const run = (change: Partial<EventRules> = {}, c = cost) => hold(s, from, events(s, news, { ...rules, ...change }), c);
    const main = run();
    judge("19 Let the news decide", main, run({}, twice), [run({ move: 0.075 }), run({ move: 0.125 })],
      () => better("with idea 19", account([asPod("news", main)])).every(Boolean));
    byYear(main);
    parts(main);
    describe("  before costs", run({}, free));
    describe("  only moves with news, followed", run({ withoutNews: 0 }));
    describe("  only moves without news, bet against", run({ withNews: 0 }));
    describe("  ignoring the news, all followed", run({ withoutNews: 1 }));
    describe("  ignoring the news, all bet against", run({ withNews: -1 }));
    tally.versions--;
    describe("  hurdle: no bets against the wildest", run({ wild: 25 }));
    tally.versions--;
    rows.at(-1)!.versions += tally.versions;
    tally.versions = 0;
    ready.set(19, { pod: asPod("news", main) });
    console.log();
  }

  if (only.has(20)) {
    const first = "2019-01";
    const from = days.findIndex((d) => d >= first);
    const industry = s.symbols.map((symbol) => companies.get(symbol)?.industry ?? 0);
    const examples = ranking.describe(s, news, industry);
    const scores = ranking.score(s, examples, first);
    console.log("20 agreement between forecast and outcome:", ["2019", "2020", "2021", "2022", "2023", "2024", "2025", "2026"]
      .map((y) => `${y} ${ranking.skill(scores, examples, (d) => days[d]!.startsWith(y)).toFixed(3)}`).join("  "));
    const run = (count: number, c = cost) => hold(s, from, ranking.spread(s, scores, count), c);
    const main = run(50);
    judge("20 Rank 500 companies", main, run(50, twice), [run(38), run(62)],
      () => better("with idea 20", account([asPod("ranks", main)])).every(Boolean));
    byYear(main);
    parts(main);
    describe("  before costs", run(50, free));
    tally.versions--;
    describe("  hurdle: no bets against the wildest", hold(s, from, ranking.spread(s, scores, 50, (d) => new Set(wildest(s, d, 25))), cost));
    tally.versions--;
    ready.set(20, { pod: asPod("ranks", main) });
    tally.versions = 0;
    console.log();
  }

  if (only.has(21)) {
    const from = days.findIndex((d) => d >= "2017-02");
    const run = (count: number, c = cost) => nightBook(s, from, count, c);
    const main = run(50);
    const pod: Pod = { ...asPod("night winners", main), night: true, turn: 1 };
    judge("21 Night winners against night losers", main, run(50, twice), [run(38), run(62)],
      () => better("with idea 21", account([pod])).every(Boolean));
    byYear(main);
    parts(main);
    describe("  before costs", run(50, free));
    tally.versions = 0;
    ready.set(21, { pod });
    console.log();
  }
}

/** A change to what the desk does. Its neighbours have to pass too. */
function change(idea: number, name: string, after: Series, near: Series[]) {
  const marks = [...better(`with idea ${idea}`, after), ...near.map((s, i) =>
    better(`with idea ${idea}, main setting ${i ? "larger" : "smaller"}`, s).every(Boolean))];
  tally.versions = 1 + near.length;
  const gains = windows.map(([f, t]) => annual(after, f, t) - annual(desk, f, t));
  add({ idea, name, early: gains[0]!, late: gains[1]!, sharpe: null, marks, passed: marks.every(Boolean) });
}

if (only.has(22)) {
  const [signal, fund] = (await loadMinutes(["QQQ", "TQQQ"], END)).map((m) => sessions(m, calendar));
  const real = await realCosts(["TQQQ"]);
  const pod = (average: number): Pod => ({
    name: "nights", night: true, turn: 2, ...nasdaqNights(signal!, fund!, average, (day) => real("TQQQ", day)),
  });
  const main = account([pod(200)]);
  describe("22 the desk with Nasdaq nights", main);
  byYear(main);
  change(22, "Idle money owns the Nasdaq at night", main, [account([pod(150)]), account([pod(250)])]);
  ready.set(22, { pod: pod(200) });
  console.log();
}

if (only.has(23)) {
  const daily = await loadDaily(MARKETS.flatMap((pair) => pair.slice(0, 2) as string[]), END);
  const real = await realCosts(MARKETS.map((m) => m[1]));
  const paid = MARKETS.map(([, fund]) => mean(days.map((d) => real(fund, d))));
  const pod = (scale: number): Pod => {
    const { days, returns, exposure } = everyMarket(daily, { scale, cost: (i) => paid[i]! });
    return { name: "markets", turn: 1, days, returns, exposure };
  };
  const main = pod(1);
  describe("23 every market by itself, at measured costs", main);
  const joined = account([main]);
  describe("23 the desk with every market", joined);
  byYear(joined);
  change(23, "Idle money follows every market", joined, [account([pod(0.75)]), account([pod(1.25)])]);
  ready.set(23, { pod: main });
  console.log();
}

if (only.has(24)) {
  const bitcoin = hourly.close[hourly.coins.indexOf("BTC")]!;
  const careful = (length: number): Strategy => {
    const trend = crypto.trend(hourly, config.crypto);
    let average = NaN;
    return (t, price) => {
      if (t % 24 === 0 || Number.isNaN(average)) {
        const day = Math.floor(t / 24);
        average = mean(Array.from({ length }, (_, i) => bitcoin[(day - i) * 24 - 1]!));
      }
      const weights = trend(t, price);
      return bitcoin[t]! < average ? weights.map(() => 0) : weights;
    };
  };
  const main = account([], careful(200));
  describe("24 the desk without coins in a bear market", main);
  byYear(main);
  change(24, "No coins in a bear market", main, [account([], careful(150)), account([], careful(250))]);
  ready.set(24, { trend: careful(200) });
  console.log();
}

console.log("passed:", rows.filter((r) => r.passed).map((r) => `${r.idea} ${r.name}`).join(", ") || "nothing");
const winners = rows.filter((r) => r.passed).map((r) => ({ ...r, ...ready.get(r.idea)! }));
let after = desk;
if (winners.length) {
  const alone = winners.map((w) => account(w.pod ? [w.pod] : [], w.trend));
  const best = alone.reduce((a, b) => (sharpe(b.returns, 365) > sharpe(a.returns, 365) ? b : a));
  after = alone.length === 1 ? best : account(winners.flatMap((w) => (w.pod ? [w.pod] : [])), winners.find((w) => w.trend)?.trend);
  describe("The desk with everything that passed", after);
  byYear(after);
  better("with everything that passed", after);
  if (winners.length > 1) better("with everything, against the best single one", after, best);
}
for (const [idea, p] of pods) console.log(`${idea}: ${p.days[0]} to ${p.days.at(-1)}, ${percent(volatility(p, 252))} volatility`);

if (only.size === ALL.length) {
  const short = (r: Series) => ({
    early: annual(r, "2016", SPLIT), late: annual(r, SPLIT), volatility: volatility(r, 365),
    fall: summarise(r.days, r.returns, 365).maxDrawdown, sharpe: sharpe(r.returns, perYear(r)),
  });
  rows.sort((a, b) => a.idea - b.idea);
  await writeFile("site/data/study-3.json", `${JSON.stringify({ ideas: rows, desk: { before: short(desk), after: short(after) } },
    (_, v: unknown) => (typeof v === "number" ? Number(v.toPrecision(4)) : v), 1)}\n`);
}
