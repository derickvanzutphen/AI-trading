import assert from "node:assert/strict";
import { test } from "node:test";
import { config } from "../src/config.ts";
import * as analysis from "../src/core/analysis.ts";
import { planOrders } from "../src/core/book.ts";
import { outlook, warmUp, weigh } from "../src/core/crypto.ts";
import { type Bar, decide } from "../src/core/intraday.ts";
import { choose, prepare } from "../src/core/daytrade.ts";
import { random } from "../src/core/random.ts";
import { assess, constrain, opening } from "../src/core/risk.ts";
import { maxDrawdown, sharpe, summarise } from "../src/core/stats.ts";
import { stepLeg } from "../src/core/trend.ts";
import { newYorkTime } from "../src/live/alpaca.ts";

const near = (a: number, b: number, tolerance = 1e-9) =>
  assert.ok(Math.abs(a - b) <= tolerance, `${a} is not ${b}`);

/** Normally distributed daily returns. */
function noise(days: number, mean: number, sd: number, seed: number): number[] {
  const rng = random(seed);
  return Array.from({ length: days }, () =>
    mean + sd * Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng()));
}

test("a trend leg buys a new high, raises its stop and never lowers it", () => {
  let leg = stepLeg({ long: false, stop: 0 }, { high: 110, low: 90 }, 109);
  assert.equal(leg.long, false);
  leg = stepLeg(leg, { high: 110, low: 90 }, 111);
  assert.deepEqual(leg, { long: true, stop: 100 });
  leg = stepLeg(leg, { high: 130, low: 110 }, 125);
  assert.equal(leg.stop, 120);
  leg = stepLeg(leg, { high: 130, low: 80 }, 121);
  assert.equal(leg.stop, 120);
  assert.equal(stepLeg(leg, { high: 130, low: 80 }, 120).long, false);
});

test("a rising coin is held at full signal, a falling one not at all", () => {
  const wobble = (i: number) => 1 + 0.02 * Math.sin(i * 1.7);
  const up = Array.from({ length: 800 }, (_, i) => 100 * 1.004 ** i * wobble(i));
  const down = [...up].reverse();
  const coin = (c: number[]) => ({ legs: warmUp(c, config.crypto), view: outlook(c, config.crypto) });
  assert.ok(coin(up).legs.filter((l) => l.long).length >= 7);
  assert.equal(coin(down).legs.filter((l) => l.long).length, 0);
  const [a, b] = weigh([coin(up), coin(down)], config.crypto);
  assert.ok(a! > 0.5 && a! <= 1);
  assert.equal(b, 0);
});

test("crypto weights never add up to more than the pod", () => {
  const calm = { legs: [{ long: true, stop: 1 }], view: { channels: [null], volatility: 0.1 } };
  near(weigh([calm, calm, calm], config.crypto).reduce((a, b) => a + b, 0), 1);
});

test("day trading joins a breakout, trails it and reverses", () => {
  const today = { open: 100, previousClose: 101 };
  assert.equal(decide(0, 101.5, 100, 0.01, today), 0, "inside the noise area");
  assert.equal(decide(0, 102.5, 101, 0.01, today), 1);
  assert.equal(decide(1, 102.2, 102.4, 0.01, today), 0, "below the day's average price");
  assert.equal(decide(1, 98, 100, 0.01, today), -1);
});

test("the Nasdaq setup uses only finished days and sizes by volatility", () => {
  const bars: Bar[] = [];
  for (let d = 1; d <= 20; d++) {
    const open = 100 + (d % 2);
    for (const [mark, move] of [["10:00", 0.002], ["10:30", 0.004]] as const) {
      bars.push({
        day: `2026-01-${String(d).padStart(2, "0")}`, mark, open, close: open * (1 + move),
        vwap: open, volume: 10,
      });
    }
  }
  const market = { leverage: 3, volatility: 0.02 };
  const setup = prepare(bars, 14, market)!;
  near(setup.moves["10:00"]!, 0.002);
  near(setup.moves["10:30"]!, 0.004);
  near(setup.weight, 0.02 / 0.01036 / 3, 0.01);
  assert.equal(prepare(bars.slice(0, 20), 14, market), null, "too few days");
  assert.equal(choose(0, [], 105, setup), 0, "no bars yet, no trade");
});

test("orders sell first, skip small changes and close to zero exactly", () => {
  const held = new Map([["A", 5000], ["B", 3000], ["C", 100]]);
  const targets = new Map([["A", 0], ["B", 0.31], ["C", 0.4], ["D", 0.2]]);
  const orders = planOrders(10_000, held, targets, { relative: 0.25, absolute: 0.02 });
  assert.deepEqual(orders.map((o) => [o.symbol, o.side, Math.round(o.value), o.close]), [
    ["A", "sell", 5000, true], ["C", "buy", 3900, false], ["D", "buy", 2000, false],
  ]);
});

test("a position that outgrows the cap is cut back even when the change is small", () => {
  const plan = (now: number) => planOrders(
    100, new Map([["A", now]]), new Map([["A", 0.7]]), { relative: 0.25, absolute: 0.02 }, 0.7);
  assert.equal(plan(69).length, 0);
  assert.deepEqual(plan(71).map((o) => [o.side, o.value]), [["sell", 1]]);
});

test("the risk manager benches, brakes and stops", () => {
  const { limits } = config;
  let ruling = assess(opening("d1", 100), "d1", 95, limits);
  assert.equal(ruling.size, 1);
  ruling = assess(ruling.state, "d1", 91, limits);
  assert.equal(ruling.size, 0, "over the daily loss limit");
  assert.equal(assess(ruling.state, "d1", 99, limits).size, 0, "a rebound doesn't unlock the day");
  ruling = assess(ruling.state, "d2", 91, limits);
  assert.equal(ruling.size, 1);
  const fallen = { ...opening("d3", 70), peak: 100 };
  assert.equal(assess(fallen, "d3", 70, limits).size, 1);
  const brake = { from: 0.2, to: 0.4, floor: 0.4 };
  near(assess(fallen, "d3", 70, { ...limits, brake }).size, 0.7);
  ruling = assess({ ...opening("d4", 51), peak: 100 }, "d4", 49, limits);
  assert.equal(ruling.size, 0);
  assert.equal(assess(ruling.state, "d9", 100, limits).size, 0, "a hard stop is for good");
});

test("room in the account goes by turn, and a later turn never forces an earlier one out", () => {
  const limits = { single: 0.7, gross: 1, dailyLoss: 0.08, stop: 0.5, brake: null };
  const turn = (s: string) => ({ SBIT: 0, BTC: 1, ETH: 1 })[s] ?? 2;
  const got = constrain(new Map([["BTC", 0.5], ["SBIT", 0.2], ["TQQQ", 0.6]]), 1, limits, turn);
  assert.deepEqual(new Map([...got].map(([s, w]) => [s, Number(w.toFixed(6))])), new Map([["SBIT", 0.2], ["BTC", 0.5], ["TQQQ", 0.3]]));
  const full = constrain(new Map([["BTC", 0.7], ["ETH", 0.7], ["TQQQ", 0.6]]), 1, limits, turn);
  assert.equal(full.get("TQQQ"), 0);
  near(full.get("BTC")!, 0.5);
  assert.deepEqual([...constrain(got, 0, limits, turn).values()], [0, 0, 0], "the risk manager still closes everything");
});

test("limits can only make positions smaller", () => {
  const wanted = new Map([["A", 0.9], ["B", 0.6], ["C", -1]]);
  const allowed = constrain(wanted, 0.5, config.limits);
  for (const [symbol, weight] of allowed) {
    assert.ok(weight >= 0 && weight <= Math.max(0, wanted.get(symbol)!));
  }
  near([...allowed.values()].reduce((a, b) => a + b, 0), 0.5);
});

test("performance statistics match hand calculations", () => {
  near(maxDrawdown([0.1, -0.5, 0.2]), -0.5);
  near(sharpe([0.01, 0.03], 1), 0.02 / Math.sqrt(0.0002));
  const s = summarise(["2026-01-01", "2026-01-02", "2026-02-01"], [0.1, -0.05, -0.1], 3);
  near(s.total, 1.1 * 0.95 * 0.9 - 1);
  near(s.annual, s.total);
  near(s.positiveMonths, 0.5);
});

test("tail risk and beta recover known answers", () => {
  const market = noise(20_000, 0, 0.01, 1);
  const own = noise(20_000, 0, 0.01, 2);
  const mix = market.map((m, i) => 1.5 * m + own[i]!);
  near(analysis.beta(mix, market), 1.5, 0.03);
  near(analysis.correlation(mix, market), 1.5 / Math.hypot(1.5, 1), 0.02);
  const { valueAtRisk, expectedShortfall } = analysis.tailRisk(market, 0.95);
  near(valueAtRisk, 0.01645, 0.0004);
  near(expectedShortfall, 0.02063, 0.0005);
});

test("the normal distribution and its inverse agree", () => {
  near(analysis.normal(1.96), 0.975, 1e-4);
  near(analysis.inverseNormal(0.975), 1.96, 1e-3);
});

test("the luck test rejects the best of many worthless strategies", () => {
  // Out of 25 strategies with no edge, the best one looks good. Repeat that 40 times.
  let fooled = 0;
  let naive = 0;
  for (let world = 0; world < 40; world++) {
    const strategies = Array.from({ length: 25 }, (_, i) => noise(750, 0, 0.02, 1000 * world + i));
    const best = strategies.sort((a, b) => sharpe(b, 1) - sharpe(a, 1))[0]!;
    if (analysis.deflatedSharpe(best, 25) > 0.95) fooled++;
    if (analysis.deflatedSharpe(best, 1) > 0.95) naive++;
  }
  assert.ok(naive > 15, `ignoring the search fooled only ${naive} of 40`);
  assert.ok(fooled <= 3, `fooled ${fooled} of 40`);
});

test("possible futures keep the average of the past", () => {
  const f = analysis.futures(noise(1500, 0.001, 0.02, 5), 365, 1500, 1);
  assert.ok(f.outcomes.every((v, i) => !i || v > f.outcomes[i - 1]!));
  assert.ok(f.drawdowns.every((d, i) => !i || d.chance <= f.drawdowns[i - 1]!.chance));
  assert.ok(f.loses > 0.05 && f.loses < 0.5);
});

test("New York times are right in winter and in summer", () => {
  assert.equal(new Date(newYorkTime("2026-12-14", "09:30")).toISOString(), "2026-12-14T14:30:00.000Z");
  assert.equal(new Date(newYorkTime("2026-07-14", "09:30")).toISOString(), "2026-07-14T13:30:00.000Z");
});
