/** How both studies measure an idea and decide whether it passes. */

import { correlation } from "../src/core/analysis.ts";
import { byPeriod, sharpe, std, summarise } from "../src/core/stats.ts";
import type { Pod } from "./pods.ts";
import { costOf, halfSpreads } from "./spreads.ts";

export const END = "2026-11-30";
/** The first day of the second period. */
export const SPLIT = "2023";
const DAY = 86_400_000;

/** The ideas to test: all of a study's, or those of them that are named on the command line. */
export function chosen(all: readonly number[]): Set<number> {
  const asked = process.argv[2]?.split(",").map(Number) ?? all;
  const only = new Set(all.filter((i) => asked.includes(i)));
  if (!only.size) process.exit();
  return only;
}

export interface Series { days: string[]; returns: number[]; exposure?: number[] }

/** One line of the table on the website. */
export interface Row {
  idea: number;
  name: string;
  /** Settings that were tried. They all count in the luck test. */
  versions: number;
  /** Return a year up to the end of 2022 and since then. For a change to a pod, how much its return changes. */
  early: number;
  late: number;
  sharpe: number | null;
  /** The five pass marks, then the extra hurdles. Empty for a change to a pod, which has marks of its own. */
  marks: boolean[];
  passed: boolean;
  /** Whether it joined the desk. */
  used: boolean;
}
export const rows: Row[] = [];
/** The daily returns of the ideas that are sources of profit by themselves, by number. */
export const pods = new Map<number, Pod>();
/** How many versions the current idea has had so far. */
export const tally = { versions: 0 };
/** Ideas that are out of the market every night. */
const INTRADAY = new Set([1, 2, 3, 4, 14]);
/** What every idea is compared with. */
let desk: Series = { days: [], returns: [] };

/** Set the desk that the ideas have to improve. */
export function compareWith(series: Series) {
  desk = series;
}

export const percent = (x: number) => `${(100 * x).toFixed(1)}%`.padStart(7);

export const cut = (s: Series, from: string, to: string): Series => {
  const at = s.days.flatMap((d, i) => (d >= from && d < to ? [i] : []));
  return { days: at.map((i) => s.days[i]!), returns: at.map((i) => s.returns[i]!) };
};
export const perYear = (s: Series) => s.days.length / ((Date.parse(s.days.at(-1)!) - Date.parse(s.days[0]!)) / DAY / 365.25);

export function describe(name: string, s: Series, note = "") {
  tally.versions++;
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

export const byYear = (s: Series) => console.log("  by year", [...byPeriod(s.days, s.returns, 4)]
  .map(([y, r]) => `${y} ${percent(r).trim()}`).join("  "));

/** The cost of a trade in a fund by day, from real quotes. */
export async function realCosts(funds: readonly string[], from?: string) {
  const half = await halfSpreads(funds, END, from);
  for (const [fund, years] of half) {
    console.log(`  half the spread of ${fund}:`, [...years].map(([y, h]) => `${y} ${(100 * h).toFixed(3)}%`).join("  "));
  }
  return costOf(half);
}

/** The extra hurdles, for the idea that was judged last. Its result at real costs replaces the first one. */
export function atRealCosts(s: Series, others: boolean[] = []) {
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

export const annual = (s: Series, from = "2016", to = "2027") => {
  const c = cut(s, from, to);
  return summarise(c.days, c.returns, perYear(c)).annual;
};

export function add(row: Omit<Row, "versions" | "used">, repeats = 0) {
  rows.push({ ...row, versions: tally.versions - repeats, used: row.passed });
  tally.versions = 0;
}

/** `fifth` answers the fifth mark, where a study asks something else than the first two did. */
export function judge(name: string, main: Series, doubled: Series, near: Series[], fifth?: () => boolean) {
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
    near.every((n) => s(n) >= s(main) / 2), fifth ? fifth() : better.every(([a, b]) => b > a),
  ];
  console.log("  marks", marks.map((m, i) => `${i + 1}:${m ? "pass" : "FAIL"}`).join(" "),
    "| desk Sharpe with it at equal risk", better.map(([a, b]) => `${a.toFixed(2)} to ${b.toFixed(2)}`).join(", then "),
    "| correlation with crypto", correlation(cut(desk, aligned.days[0]!, "2027").returns, aligned.days.map((d) => other.get(d) ?? 0)).toFixed(2), "\n");
  const idea = Number(name.split(" ")[0]);
  // Doubling the costs isn't another version.
  add({
    idea, name: name.replace(/^\d+ /, ""), early: gains[0]!, late: gains[1]!, sharpe: s(main), marks,
    passed: marks.every(Boolean),
  }, 1);
  pods.set(idea, { name, intraday: INTRADAY.has(idea), days: main.days, returns: main.returns, exposure: main.exposure });
}
