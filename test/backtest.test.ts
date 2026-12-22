import assert from "node:assert/strict";
import { test } from "node:test";
import type { Hourly } from "../backtest/binance.ts";
import * as crypto from "../backtest/crypto.ts";
import { type Market, simulate } from "../backtest/engine.ts";
import { predict, train } from "../backtest/gbdt.ts";
import { config } from "../src/config.ts";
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
