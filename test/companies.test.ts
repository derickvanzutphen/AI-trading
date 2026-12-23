import assert from "node:assert/strict";
import { test } from "node:test";
import type { Table } from "../backtest/alpaca.ts";
import type { Hourly } from "../backtest/binance.ts";
import { type Cost, events, hold, newsDays, nightBook, select, type Stocks } from "../backtest/companies.ts";
import { between, owner } from "../backtest/filings.ts";
import { together } from "../backtest/pods.ts";
import * as ranking from "../backtest/ranking.ts";
import { random } from "../src/core/random.ts";
import { compound } from "../src/core/stats.ts";
import { newYorkTime } from "../src/live/alpaca.ts";

const DAY = 86_400_000;
const free: Cost = () => 0;
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} instead of ${b}`);

/** Weekdays from the start of 2017. */
function weekdays(count: number): string[] {
  const out: string[] = [];
  for (let t = Date.parse("2017-01-02"); out.length < count; t += DAY) {
    if (new Date(t).getUTCDay() % 6) out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

/** Companies whose daily moves are given. Company 0 is traded most. */
function stocks(days: number, companies: number, move: (row: number, day: number) => { night?: number; day: number }): Stocks {
  const t: Table = { symbols: [], days: weekdays(days), open: [], close: [], dollars: [] };
  for (let row = 0; row < companies; row++) {
    const [open, close] = [new Float32Array(days), new Float32Array(days)];
    let price = 100;
    for (let d = 0; d < days; d++) {
      const m = move(row, d);
      open[d] = price * (1 + (m.night ?? 0));
      price = open[d]! * (1 + m.day);
      close[d] = price;
    }
    t.symbols.push(String.fromCharCode(65 + row));
    t.open.push(open);
    t.close.push(close);
    t.dollars.push(new Float32Array(days).fill(companies - row));
  }
  return select(t, t.days.map((d) => newYorkTime(d, "16:00")), new Array<number>(days).fill(300), companies);
}

test("a filing after the bell counts for the next day", () => {
  const s = stocks(300, 2, () => ({ day: 0 }));
  const news = [newYorkTime(s.days[280]!, "16:30"), newYorkTime(s.days[282]!, "09:00")];
  const [a, b] = newsDays(s, new Map([["A", { cik: 1, industry: 0, news }]]));
  assert.deepEqual([...a!.keys()].filter((d) => a![d]), [281, 282]);
  assert.equal(b!.some(Boolean), false);
  assert.equal(between([1, 2, 3, 3, 5], 1, 3), 3);
});

test("a symbol belongs to the company that used it last", () => {
  const forms = new Map([[2016 * 4, new Map([[111, 9]])], [2020 * 4 + 1, new Map([[222, 5], [333, 1]])]]);
  assert.equal(owner(forms, "2020-08-15"), 222);
  assert.equal(owner(forms, "2016-02-01"), 111);
  assert.equal(owner(undefined, "2020-01-01"), null);
});

test("big moves are followed with news and bet against without", () => {
  // Both companies jump 20% on day 280 and gain 1% on each of the next days. Only A has news.
  const s = stocks(320, 2, (_, d) => ({ day: d === 280 ? 0.2 : d > 280 && d <= 283 ? 0.01 : 0 }));
  const news = s.symbols.map((symbol) => Uint8Array.from(s.days, (_, d) => Number(symbol === "A" && d === 280)));
  const rules = { move: 0.1, days: 3, withNews: 1, withoutNews: -1 };
  const both = hold(s, 270, events(s, news, rules), free);
  assert.ok(both.returns.every((r) => Math.abs(r) < 1e-9));
  const follow = hold(s, 270, events(s, news, { ...rules, withoutNews: 0 }), (_, __) => 0.001);
  const at = (d: number) => follow.returns[d - 270]!;
  // In at the close of the jump, out three days later. Each position is 2% of the money.
  near(at(280), -0.02 * 0.001 - 0.02 * 0.00012);
  near(at(281), 0.02 * 0.01);
  near(at(283), 0.02 * 0.01 - 0.02 * 0.001 - 0.02 * 0.00012);
  near(at(284), 0);
  near(follow.exposure[280 - 270]!, 0.02);
});

test("the night book earns the gap between night winners and night losers, less four trades", () => {
  const s = stocks(300, 4, (row) => ({ night: 0.01 * (1.5 - row), day: 0 }));
  const b = nightBook(s, 280, 1, (_, __, when) => (when === "09:35" ? 0.002 : 0.001));
  for (const r of b.returns) near(r, (0.015 + 0.015) / 2 - 0.003);
});

test("ranking learns what comes back, and never from the future", () => {
  // The five-day return of every company tends to come back the week after.
  const make = (changed = Infinity) => {
    const rngs = Array.from({ length: 40 }, (_, row) => random(row + 1));
    const past = rngs.map(() => [] as number[]);
    return stocks(620, 40, (row, d) => {
      const last = past[row]!.slice(-5).reduce((a, b) => a + b, 0);
      past[row]!.push((d < changed ? 0.02 : 0.05) * (rngs[row]!() - 0.5) - 0.15 * last);
      return { day: past[row]!.at(-1)! };
    });
  };
  const look = (s: Stocks) => {
    const news = s.symbols.map(() => new Uint8Array(s.days.length));
    const examples = ranking.describe(s, news, s.symbols.map(() => 1000));
    return { scores: ranking.score(s, examples, s.days[560]!), examples };
  };
  const { scores, examples } = look(make());
  assert.ok(ranking.skill(scores, examples, () => true) > 0.1);
  const other = look(make(590)).scores;
  for (let d = 560; d < 590; d++) assert.deepEqual(scores.get(d), other.get(d));
  assert.notDeepEqual(scores.get(595), other.get(595));
  const s = make();
  const weights = ranking.spread(s, scores, 5)(570);
  near([...weights.values()].reduce((a, w) => a + w, 0), 0);
});

test("idle money works at night and is back for the day", () => {
  // Coins that never trend, so all the money is idle.
  const start = Date.parse("2020-01-01T00:00Z");
  const hours = 500 * 24;
  const hourly: Hourly = {
    coins: ["BTC"], time: Array.from({ length: hours }, (_, i) => start + i * 3_600_000),
    close: [Float64Array.from({ length: hours }, (_, i) => 100 - i * 0.001)], volume: [new Float64Array(hours).fill(1)],
  };
  const calendar = new Map(["2021-03-01", "2021-03-02", "2021-03-03", "2021-03-04"].map((d) => [d, 390]));
  const days = [...calendar.keys()];
  const night = { name: "night", night: true, turn: 1, days: days.slice(1), returns: [0.01, 0.01, 0.01], exposure: [0.5, 0.5, 0.5] };
  const day = { name: "day", intraday: true, turn: 1, days, returns: [0.02, 0.02, 0.02, 0.02], exposure: [0.7, 0.7, 0.7, 0.7] };
  const alone = together(hourly, [night], [1, 1], calendar);
  near(compound(alone.returns).at(-1)!, 1.01 ** 3);
  const both = together(hourly, [night, day], [1, 1, 1], calendar);
  near(compound(both.returns).at(-1)!, 1.01 ** 3 * 1.02 ** 4);
  // The money is out at night only, seen at midnight UTC.
  assert.deepEqual(both.days.filter((_, i) => both.exposure[i]! > 0.1), ["2021-03-01", "2021-03-02", "2021-03-03"]);
});
