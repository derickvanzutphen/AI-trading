/** Risk analysis for a series of daily returns: tail risk, luck and possible futures. */

import { random } from "./random.ts";
import { maxDrawdown, mean, quantile, sharpe, std } from "./stats.ts";

/** Historical value at risk and expected shortfall, as positive losses. */
export function tailRisk(returns: readonly number[], confidence: number) {
  const cut = quantile(returns, 1 - confidence);
  const tail = returns.filter((r) => r <= cut);
  return { valueAtRisk: Math.max(0, -cut), expectedShortfall: Math.max(0, -mean(tail)) };
}

export function beta(returns: readonly number[], market: readonly number[]): number {
  const a = mean(returns);
  const b = mean(market);
  let cov = 0;
  let variance = 0;
  returns.forEach((r, i) => {
    cov += (r - a) * (market[i]! - b);
    variance += (market[i]! - b) ** 2;
  });
  return variance ? cov / variance : 0;
}

export function correlation(x: readonly number[], y: readonly number[]): number {
  const s = std(x);
  return s ? (beta(x, y) * std(y)) / s : 0;
}

/**
 * Resample blocks of consecutive days (a stationary bootstrap), which keeps losing streaks and
 * volatile spells together. Drawing single days would make the strategy look safer than it is.
 */
export function resample(
  returns: readonly number[], length: number, block: number, rng: () => number,
): number[] {
  const out: number[] = [];
  let at = 0;
  for (let i = 0; i < length; i++) {
    at = i === 0 || rng() < 1 / block ? Math.floor(rng() * returns.length) : at + 1;
    out.push(returns[at % returns.length]!);
  }
  return out;
}

export interface Futures {
  /** Percentiles of growth over the period: 5, 25, 50, 75 and 95. */
  outcomes: number[];
  loses: number;
  doubles: number;
  /** Chance of falling this far from a peak at some point, by depth. */
  drawdowns: { depth: number; chance: number }[];
}

/** Possible next years, built by reshuffling the past. */
export function futures(
  returns: readonly number[], length: number, runs: number, seed: number,
): Futures {
  const rng = random(seed);
  const ends: number[] = [];
  const falls: number[] = [];
  for (let i = 0; i < runs; i++) {
    const path = resample(returns, length, 10, rng);
    ends.push(path.reduce((v, r) => v * (1 + r), 1) - 1);
    falls.push(-maxDrawdown(path));
  }
  const share = (test: (x: number) => boolean, x: number[]) => x.filter(test).length / runs;
  return {
    outcomes: [0.05, 0.25, 0.5, 0.75, 0.95].map((q) => quantile(ends, q)),
    loses: share((x) => x < 0, ends),
    doubles: share((x) => x >= 1, ends),
    drawdowns: [0.2, 0.3, 0.4, 0.5].map((depth) => ({
      depth, chance: share((x) => x >= depth, falls),
    })),
  };
}

/** A 90% range for the true Sharpe ratio. */
export function sharpeRange(
  returns: readonly number[], perYear: number, runs: number, seed: number,
): [number, number] {
  const rng = random(seed);
  const values = Array.from({ length: runs }, () =>
    sharpe(resample(returns, returns.length, 10, rng), perYear));
  return [quantile(values, 0.05), quantile(values, 0.95)];
}

/** Standard normal distribution function (Abramowitz and Stegun 26.2.17). */
export function normal(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const tail = Math.exp((-z * z) / 2) / Math.sqrt(2 * Math.PI) *
    t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z > 0 ? 1 - tail : tail;
}

/**
 * Deflated Sharpe ratio (Bailey and Lopez de Prado, 2014): the chance that the true Sharpe is
 * above what the best of `trials` worthless strategies would show by luck.
 */
export function deflatedSharpe(returns: readonly number[], trials: number): number {
  const n = returns.length;
  const m = mean(returns);
  const s = std(returns);
  if (!s) return 0;
  const sr = m / s;
  const skew = mean(returns.map((r) => ((r - m) / s) ** 3));
  const kurtosis = mean(returns.map((r) => ((r - m) / s) ** 4));
  const spread = Math.sqrt((1 - skew * sr + ((kurtosis - 1) / 4) * sr * sr) / (n - 1));
  const euler = 0.5772156649;
  const luck = trials < 2 ? 0 : Math.sqrt(1 / (n - 1)) *
    ((1 - euler) * inverseNormal(1 - 1 / trials) + euler * inverseNormal(1 - 1 / (trials * Math.E)));
  return normal((sr - luck) / spread);
}

export function inverseNormal(p: number): number {
  let low = -10;
  let high = 10;
  for (let i = 0; i < 60; i++) {
    const middle = (low + high) / 2;
    if (normal(middle) < p) low = middle;
    else high = middle;
  }
  return (low + high) / 2;
}
