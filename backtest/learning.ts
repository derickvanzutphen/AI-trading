/**
 * The machine-learning versions: gradient-boosted trees that forecast each coin's next move.
 *
 * The model is retrained every six months on the past only, and rows whose outcome wasn't known
 * yet are left out, so nothing leaks back from the future.
 */

import { mean, std } from "../src/core/stats.ts";
import type { Hourly } from "./binance.ts";
import type { Strategy } from "./engine.ts";
import { type Model, predict, train } from "./gbdt.ts";

const EVERY = 12;
const RETRAIN = 182 * 24;
const SETTINGS = {
  trees: 100, depth: 4, rate: 0.06, minLeaf: 400, rows: 0.5, columns: 0.7, l2: 50, seed: 7,
};

interface Forecast {
  coin: number;
  /** Expected return over the horizon, in units of the coin's own volatility. */
  score: number;
  volatility: number;
}

/** What the model sees: 17 numbers on trend, volatility, range, volume and Bitcoin. */
function describe(data: Hourly, daily: Daily, coin: number, t: number): Float32Array | null {
  const c = data.close[coin]!;
  const v = data.volume[coin]!;
  if (t < 91 * 24 || Number.isNaN(c[t - 90 * 24]!) || Number.isNaN(c[t]!)) return null;
  const back = (hours: number, x = c) => Math.log(x[t]! / x[t - hours]!);
  const btc = data.close[0]!;
  const closes = daily.close[coin]!;
  const day = Math.floor((t + 1) / 24);

  let hourly = 0;
  let volume = 0;
  for (let h = t - 23; h <= t; h++) {
    hourly += Math.log(c[h]! / c[h - 1]!) ** 2;
    volume += v[h]!;
  }
  let variance = 0;
  let usual = 0;
  for (let d = day - 30; d < day; d++) {
    variance += Math.log(closes[d]! / closes[d - 1]!) ** 2 / 30;
    usual += daily.volume[coin]![d]! / 30;
  }
  const sd = Math.sqrt(variance) || 1e-6;
  const range = (days: number) => [...closes.slice(day - days, day), c[t]!];
  return Float32Array.of(
    back(1) / sd, back(6) / sd, back(24) / sd, back(72) / sd, back(168) / sd / 2.6,
    back(336) / sd / 3.7, back(720) / sd / 5.5, back(2160) / sd / 9.5,
    Math.sqrt(hourly) / sd, sd,
    Math.log(c[t]! / Math.max(...range(20))) / sd, Math.log(c[t]! / Math.min(...range(20))) / sd,
    Math.log(c[t]! / Math.max(...range(90))) / sd, Math.log((volume + 1) / (usual + 1)),
    back(24, btc) / sd, back(168, btc) / sd, back(720, btc) / sd,
  );
}

const VOLATILITY = 9;

interface Daily {
  close: number[][];
  volume: number[][];
}

function toDaily(data: Hourly): Daily {
  const days = Array.from({ length: data.time.length / 24 }, (_, d) => d);
  return {
    close: data.close.map((c) => days.map((d) => c[d * 24 + 23]!)),
    volume: data.volume.map((v) =>
      days.map((d) => v.subarray(d * 24, d * 24 + 24).reduce((a, b) => a + b, 0))),
  };
}

/** Walk-forward forecasts from `start` on, plus how well they ranked the coins. */
export function forecast(data: Hourly, horizon: number, start: number) {
  const daily = toDaily(data);
  const rows: { t: number; coin: number; x: Float32Array; y: number }[] = [];
  for (let t = 91 * 24 + 5; t < data.time.length; t += EVERY) {
    data.coins.forEach((_, coin) => {
      const x = describe(data, daily, coin, t);
      if (!x) return;
      const later = data.close[coin]![t + horizon];
      const move = later ? Math.log(later / data.close[coin]![t]!) : NaN;
      const y = move / x[VOLATILITY]! / Math.sqrt(horizon / 24);
      rows.push({ t, coin, x, y: Math.max(-4, Math.min(4, y)) });
    });
  }
  const out = new Map<number, Forecast[]>();
  const skill: number[] = [];
  let model: Model | null = null;
  let retrain = start;
  for (let i = 0; i < rows.length;) {
    const t = rows[i]!.t;
    let end = i;
    while (rows[end]?.t === t) end++;
    const now = rows.slice(i, end);
    i = end;
    if (t < start) continue;
    if (t >= retrain) {
      const known = rows.filter((r) => r.t + horizon < t && !Number.isNaN(r.y));
      const columns = Array.from(known[0]!.x, (_, k) => Float32Array.from(known, (r) => r.x[k]!));
      model = train(columns, Float32Array.from(known, (r) => r.y), SETTINGS);
      retrain = t + RETRAIN;
    }
    const made = now.map((r) => ({
      coin: r.coin, score: predict(model!, r.x), volatility: r.x[VOLATILITY]!,
    }));
    out.set(t, made);
    const actual = now.map((r) => r.y);
    if (now.length > 4 && !actual.some(Number.isNaN)) {
      skill.push(agreement(made.map((f) => f.score), actual));
    }
  }
  return { forecasts: out, skill: mean(skill) };
}

function agreement(a: readonly number[], b: readonly number[]): number {
  const [ma, mb] = [mean(a), mean(b)];
  const n = a.length - 1;
  return a.reduce((s, x, i) => s + (x - ma) * (b[i]! - mb), 0) / n / (std(a) * std(b) || 1);
}

/** Hold up to three coins the model expects to rise by more than the cost of trading them. */
export function follow(
  data: Hourly, forecasts: ReadonlyMap<number, Forecast[]>, horizon: number, cost: number,
): Strategy {
  const held = new Set<number>();
  return (t) => {
    const now = forecasts.get(t);
    if (!now) return data.coins.map(() => null);
    const edge = new Map(now.map((f) => [f.coin, f.score * f.volatility * Math.sqrt(horizon / 24)]));
    for (const coin of [...held]) if ((edge.get(coin) ?? -1) < 0) held.delete(coin);
    for (const [coin, gain] of [...edge].sort((a, b) => b[1] - a[1])) {
      if (held.size < 3 && gain > 2 * cost) held.add(coin);
    }
    const weights = data.coins.map((_, i) => {
      const f = held.has(i) && now.find((x) => x.coin === i);
      return f ? 2 / (f.volatility * Math.sqrt(365)) / 3 : 0;
    });
    const gross = weights.reduce((a, b) => a + b, 0);
    return gross > 1 ? weights.map((w) => w / gross) : weights;
  };
}

/** Scale another strategy's positions by the model's opinion of each coin. */
export function tilt(
  data: Hourly, base: Strategy, forecasts: ReadonlyMap<number, Forecast[]>, how: "rank" | "sign",
): Strategy {
  let factor = data.coins.map(() => 1);
  return (t, price) => {
    const now = forecasts.get(t);
    if (now) {
      const order = [...now].sort((a, b) => a.score - b.score);
      factor = data.coins.map(() => 1);
      order.forEach((f, place) => {
        factor[f.coin] = how === "rank"
          ? 0.5 + place / Math.max(1, order.length - 1)
          : f.score > 0 ? 1.25 : 0.5;
      });
    }
    const weights = base(t, price).map((w, i) => (w ?? 0) * factor[i]!);
    const gross = weights.reduce((a, b) => a + b, 0);
    return gross > 1 ? weights.map((w) => w / gross) : weights;
  };
}
