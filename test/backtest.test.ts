import assert from "node:assert/strict";
import { test } from "node:test";
import type { Hourly } from "../backtest/binance.ts";
import * as crypto from "../backtest/crypto.ts";
import { type Market, simulate } from "../backtest/engine.ts";
import { predict, train } from "../backtest/gbdt.ts";
import { halfHours, sessions } from "../backtest/alpaca.ts";
import { dayTrade, madeUpFunds } from "../backtest/daytrade.ts";
import { behaviour, holding } from "../backtest/holding.ts";
import { config } from "../src/config.ts";
import { prepare } from "../src/core/daytrade.ts";
import { random } from "../src/core/random.ts";
import { compound } from "../src/core/stats.ts";

const START = Date.parse("2020-01-01T00:00Z");
const bands = { relative: 0, absolute: 0 };

function walk(days: number, seed: number, coins = ["BTC", "ETH"]): Hourly {
  const rng = random(seed);
  const n = days * 24;
  return {
    coins, time: Array.from({ length: n }, (_, i) => START + i * 3_600_000),
    close: coins.map(() => {
      let p = 100;
      return Float64Array.from({ length: n }, () => (p *= Math.exp(0.01 * (rng() - 0.495))));
    }),
    volume: coins.map(() => new Float64Array(n).fill(1)),
  };
}

test("buying and holding earns the asset's return minus one fee", () => {
  const market: Market = {
    symbols: ["A"], time: [0, 1, 2, 3].map((i) => START + i * 86_400_000),
    price: [Float64Array.of(100, 110, 99, 120)], cost: [0.01],
  };
  const r = simulate(market, (t) => [t ? null : 1], { from: 0, bands });
  assert.ok(Math.abs(compound(r.returns).at(-1)! - 1.2 / 1.01) < 1e-9);
});

test("trading back and forth at a flat price loses exactly the costs", () => {
  const market: Market = {
    symbols: ["A"], time: Array.from({ length: 10 }, (_, i) => START + i * 86_400_000),
    price: [new Float64Array(10).fill(50)], cost: [0.01],
  };
  const r = simulate(market, (t) => [t % 2 ? 0 : 1], { from: 0, bands });
  assert.ok(Math.abs(compound(r.returns).at(-1)! - (0.99 / 1.01) ** 5) < 1e-9);
});

test("the strategy can't see the future", () => {
  // Change every price after a point in time. Nothing before that point may change.
  const data = walk(500, 3);
  const cut = 450 * 24;
  const changed = {
    ...data, close: data.close.map((c) => c.map((p, i) => i < cut ? p : p * 3)),
  };
  const run = (d: Hourly) => simulate(crypto.market(d), crypto.trend(d, config.crypto), {
    from: 365 * 24, bands: config.bands, limits: config.limits,
  });
  const days = 450 - 365;
  assert.deepEqual(run(data).returns.slice(0, days), run(changed).returns.slice(0, days));
  assert.notDeepEqual(run(data).returns.slice(days), run(changed).returns.slice(days));
});

test("the learner finds a pattern it is shown and nothing in pure noise", () => {
  const rng = random(9);
  const columns = Array.from({ length: 4 }, () => Float32Array.from({ length: 6000 }, rng));
  const y = Float32Array.from({ length: 6000 }, (_, i) =>
    (columns[0]![i]! > 0.5 ? 1 : -1) * (columns[1]![i]! > 0.5 ? 1 : -1));
  const model = train(columns, y, {
    trees: 80, depth: 3, rate: 0.2, minLeaf: 20, rows: 0.7, columns: 1, l2: 1, seed: 1,
  });
  assert.ok(predict(model, Float32Array.of(0.9, 0.9, 0.5, 0.5)) > 0.8);
  assert.ok(predict(model, Float32Array.of(0.9, 0.1, 0.5, 0.5)) < -0.8);
});

/** Sessions of 390 minutes whose price is given by day and minute. Every minute trades 100 shares. */
function minutes(days: number, price: (day: number, minute: number) => number) {
  const rows: number[] = [];
  const calendar = new Map<string, number>();
  for (let d = 0; d < days; d++) {
    const day = 19_000 + d;
    calendar.set(new Date(day * 86_400_000).toISOString().slice(0, 10), 390);
    for (let m = 0; m < 390; m++) {
      const p = price(d, m);
      rows.push(day, m, p, p, p, p, p, 100);
    }
  }
  return sessions({ symbol: "X", rows: Float64Array.from(rows) }, calendar);
}

test("a day trade joins a breakout a minute late and earns the fund's move minus two costs", () => {
  // Quiet days that end 1% up or down in turn, then a day that climbs 4% from 11:00 to 13:00.
  const quiet = (d: number, m: number) => 100 * (1 + (d % 2 ? 0.01 : -0.01) * (m / 389) ** 4);
  const rally = (m: number) => 100 * (1 + 0.04 * Math.min(1, Math.max(0, (m - 89) / 120)));
  const signal = minutes(17, (d, m) => (d === 16 ? rally(m) : quiet(d, m)));
  const market = { leverage: 3, volatility: 0.02 };
  const r = dayTrade(signal, madeUpFunds(signal, 3), market, { cost: 0.001 });
  const setup = prepare(signal.slice(1, 16).flatMap(halfHours), 14, market)!;
  const before = signal[15]!.close.at(-1)!;
  const fund = (m: number) => 1 + 3 * (rally(m) / before - 1);
  // Yesterday closed at 101, which the rally only passes by the noon check. The order fills at 12:01.
  const expected = setup.weight * ((fund(385) / fund(150)) * 0.999 - 1.001);
  assert.equal(r.days.length, 2);
  assert.ok(Math.abs(r.returns[1]! - expected) < 1e-9, `${r.returns[1]} instead of ${expected}`);
});

test("half-hour bars carry the volume-weighted price and survive missing minutes", () => {
  const rows = [[19_000, 0, 10, 12, 9, 11, 10.5, 100], [19_000, 29, 11, 11, 11, 11, 11, 300],
    [19_000, 45, 20, 20, 20, 20, 20, 100]].flat();
  const [s] = sessions({ symbol: "X", rows: Float64Array.from(rows) }, new Map([["2022-01-08", 210]]));
  const bars = halfHours(s!);
  assert.equal(bars.length, 7);
  assert.deepEqual(bars[0], { day: "2022-01-08", mark: "10:00", open: 10, close: 11, vwap: 10.875, volume: 400 });
  assert.deepEqual(bars[1], { day: "2022-01-08", mark: "10:30", open: 11, close: 20, vwap: 20, volume: 100 });
  assert.deepEqual(bars[6], { day: "2022-01-08", mark: "13:00", open: 20, close: 20, vwap: 20, volume: 0 });
});

test("holding buys each coin once, and waits in cash for one that isn't listed yet", () => {
  const data = walk(10, 1);
  data.close[1]!.fill(NaN, 0, 5 * 24);
  const { days, returns } = holding(data, "2020-01-01");
  const [a, b] = data.close as [Float64Array, Float64Array];
  const end = a.length - 1;
  const worth = (0.5 / (a[0]! * 1.0027)) * a[end]! + (0.5 / (b[5 * 24]! * 1.0027)) * b[end]!;
  assert.equal(days.length, 10);
  assert.ok(Math.abs(compound(returns).at(-1)! - worth) < 1e-9);
});

test("the trend rules count each time they get out of a coin", () => {
  const data = walk(700, 2, ["BTC", "ETH", "SOL"]);
  const seen = behaviour(data, 365 * 24);
  assert.ok(seen.exitsPerYear > 0);
  assert.ok(seen.medianDays > 0 && seen.longestDays >= seen.medianDays);
  assert.ok(seen.noCoins > 0 && seen.noCoins < 1);
});
