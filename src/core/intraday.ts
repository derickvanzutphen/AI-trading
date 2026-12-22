/**
 * Nasdaq day trading on intraday momentum.
 *
 * For every half hour of the day there is a "noise area": how far the market usually drifts from
 * its open by that time. A move that leaves the area is treated as real, and the strategy joins
 * it. It trails a stop at the edge of the area or the day's average price, and it is always flat
 * by the close.
 *
 * After Zarattini, Aziz and Barbon, "Beat the Market" (2024), with their published settings.
 */

/** A half-hour bar in regular trading hours. `mark` is its closing time in New York, "10:00". */
export interface Bar {
  day: string;
  mark: string;
  open: number;
  close: number;
  vwap: number;
  volume: number;
}

export type Side = -1 | 0 | 1;

export interface Today {
  open: number;
  previousClose: number;
}

/** Average absolute move from the open at each half hour, over the last `days` sessions. */
export function noise(history: readonly Bar[], days: number): Map<string, number> {
  const sessions = groupByDay(history).slice(-days);
  const total = new Map<string, { sum: number; n: number }>();
  for (const bars of sessions) {
    for (const b of bars) {
      const t = total.get(b.mark) ?? { sum: 0, n: 0 };
      t.sum += Math.abs(b.close / bars[0]!.open - 1);
      t.n += 1;
      total.set(b.mark, t);
    }
  }
  return new Map([...total].map(([mark, t]) => [mark, t.sum / t.n]));
}

export function groupByDay(bars: readonly Bar[]): Bar[][] {
  const out: Bar[][] = [];
  for (const b of bars) {
    if (out.at(-1)?.[0]?.day === b.day) out.at(-1)!.push(b);
    else out.push([b]);
  }
  return out;
}

export function dayVwap(bars: readonly Bar[]): number {
  let value = 0;
  let volume = 0;
  for (const b of bars) {
    value += b.vwap * b.volume;
    volume += b.volume;
  }
  return volume ? value / volume : NaN;
}

export function decide(
  side: Side, price: number, vwap: number, move: number, today: Today,
): Side {
  const upper = Math.max(today.open, today.previousClose) * (1 + move);
  const lower = Math.min(today.open, today.previousClose) * (1 - move);
  if (side === 1 && price >= Math.max(upper, vwap)) return 1;
  if (side === -1 && price <= Math.min(lower, vwap)) return -1;
  if (price > upper && price > vwap) return 1;
  if (price < lower && price < vwap) return -1;
  return 0;
}
