/** Performance and risk statistics. Everything takes a list of simple periodic returns. */

export const sum = (x: readonly number[]): number => x.reduce((a, b) => a + b, 0);
export const mean = (x: readonly number[]): number => (x.length ? sum(x) / x.length : 0);

export function std(x: readonly number[]): number {
  if (x.length < 2) return 0;
  const m = mean(x);
  return Math.sqrt(sum(x.map((v) => (v - m) ** 2)) / (x.length - 1));
}

export function quantile(x: readonly number[], q: number): number {
  const s = [...x].sort((a, b) => a - b);
  const at = (s.length - 1) * q;
  const low = Math.floor(at);
  const high = Math.ceil(at);
  return s[low]! + (s[high]! - s[low]!) * (at - low);
}

export const median = (x: readonly number[]): number => quantile(x, 0.5);

/** Growth of 1, starting after the first return. */
export function compound(returns: readonly number[]): number[] {
  let v = 1;
  return returns.map((r) => (v *= 1 + r));
}

export function maxDrawdown(returns: readonly number[]): number {
  let peak = 1;
  let worst = 0;
  for (const v of compound(returns)) {
    peak = Math.max(peak, v);
    worst = Math.min(worst, v / peak - 1);
  }
  return worst;
}

export function sharpe(returns: readonly number[], perYear: number): number {
  const s = std(returns);
  return s ? (mean(returns) / s) * Math.sqrt(perYear) : 0;
}

export interface Summary {
  total: number;
  annual: number;
  volatility: number;
  sharpe: number;
  sortino: number;
  maxDrawdown: number;
  calmar: number;
  positiveMonths: number;
  bestMonth: number;
  worstMonth: number;
}

/** Returns grouped and compounded by a key such as the month or the year. */
export function byPeriod(
  days: readonly string[], returns: readonly number[], length: number,
): Map<string, number> {
  const out = new Map<string, number>();
  days.forEach((d, i) => {
    const key = d.slice(0, length);
    out.set(key, (1 + (out.get(key) ?? 0)) * (1 + returns[i]!) - 1);
  });
  return out;
}

export function summarise(
  days: readonly string[], returns: readonly number[], perYear: number,
): Summary {
  const total = (compound(returns).at(-1) ?? 1) - 1;
  const annual = (1 + total) ** (perYear / Math.max(returns.length, 1)) - 1;
  const down = Math.sqrt(mean(returns.map((r) => Math.min(r, 0) ** 2)));
  const drawdown = maxDrawdown(returns);
  const months = [...byPeriod(days, returns, 7).values()];
  return {
    total,
    annual,
    volatility: std(returns) * Math.sqrt(perYear),
    sharpe: sharpe(returns, perYear),
    sortino: down ? (mean(returns) / down) * Math.sqrt(perYear) : 0,
    maxDrawdown: drawdown,
    calmar: drawdown ? annual / -drawdown : 0,
    positiveMonths: months.length ? months.filter((m) => m > 0).length / months.length : 0,
    bestMonth: Math.max(...months),
    worstMonth: Math.min(...months),
  };
}
