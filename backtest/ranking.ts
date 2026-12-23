/**
 * Idea 20: boosted trees that rank companies by how they should do over the next week.
 *
 * The model only learns from weeks that were over by the time it is trained, and it is trained
 * again every January.
 */

import { mean } from "../src/core/stats.ts";
import type { Stocks, Weights } from "./companies.ts";
import { predict, train } from "./gbdt.ts";

/** Trading days that a forecast looks ahead. */
const AHEAD = 5;
const YEAR = 252;
const SETTINGS = { trees: 300, depth: 4, rate: 0.04, minLeaf: 500, rows: 0.5, columns: 0.5, l2: 100, seed: 11 };
export const FEATURES = 23;

/** Sums over any number of days in one step. */
function running(x: ArrayLike<number>): (from: number, to: number) => number {
  const sums = new Float64Array(x.length + 1);
  for (let i = 0; i < x.length; i++) sums[i + 1] = sums[i]! + x[i]!;
  return (from, to) => sums[to + 1]! - sums[from]!;
}

/** Turns values into evenly spread places between -1 and 1, so one wild number can't dominate. */
export function places(values: ArrayLike<number>): Float32Array {
  const order = Array.from(values, (_, i) => i).sort((a, b) => values[a]! - values[b]!);
  const out = new Float32Array(values.length);
  order.forEach((i, place) => { out[i] = order.length > 1 ? (2 * place) / (order.length - 1) - 1 : 0; });
  return out;
}

export interface Examples {
  /** For each day, one list per feature, in the order of the day's companies. */
  inputs: (Float32Array[] | null)[];
  /** How each company did over the next week, against the others and its own usual swings. */
  outcomes: (Float32Array | null)[];
}

/** What the model sees about every company on every day, and what it should have said. */
export function describe(s: Stocks, news: readonly Uint8Array[], industry: readonly number[]): Examples {
  const market = running(s.market);
  const squares = running(s.market.map((m) => m * m));
  const stocks = s.moves.map((moves, row) => ({
    moves, sum: running(moves), square: running(moves.map((m) => m * m)), night: running(s.nights[row]!),
    together: running(Float64Array.from(moves, (m, d) => m * s.market[d]!)),
    told: running(Float64Array.from(moves, (m, d) => (news[row]![d] ? m - s.market[d]! : 0))),
    dollars: running(s.dollars[row]!), close: s.close[row]!, news: news[row]!, industry: Math.floor(industry[row]! / 100),
  }));
  const inputs: Examples["inputs"] = [];
  const outcomes: Examples["outcomes"] = [];
  s.members.forEach((list, d) => {
    if (!list.length) {
      inputs.push(null);
      outcomes.push(null);
      return;
    }
    const groups = new Map<number, number[]>();
    for (const row of list) groups.set(stocks[row]!.industry, [...groups.get(stocks[row]!.industry) ?? [], row]);
    const peers = new Map([...groups].map(([g, rows]) => [g, [5, 126].map((n) => mean(rows.map((r) => stocks[r]!.sum(d - n + 1, d))))]));
    const raw = list.map((row, rank) => {
      const x = stocks[row]!;
      const over = (n: number, skip = 0) => x.sum(d - n + 1, d - skip);
      const swing = (n: number) => Math.sqrt(x.square(d - n + 1, d) / n);
      let [high, best, worst, quiet] = [0, -1, 1, 0];
      for (let k = d - YEAR + 1; k <= d; k++) if (x.close[k]! > high) high = x.close[k]!;
      for (let k = d - 20; k <= d; k++) {
        best = Math.max(best, x.moves[k]!);
        worst = Math.min(worst, x.moves[k]!);
      }
      while (quiet < 63 && !x.news[d - quiet]) quiet++;
      const night = x.night(d - 20, d);
      const told = x.told(d - 20, d);
      const [week, half] = peers.get(x.industry)!;
      const m = market(d - 125, d) / 126;
      const beta = (x.together(d - 125, d) - 126 * m * (over(126) / 126)) / (squares(d - 125, d) - 126 * m * m);
      return [
        over(1), over(5), over(21), over(63), over(126), over(YEAR, 21),
        night, over(21) - night, x.night(d - 4, d), swing(21), swing(21) / swing(YEAR), best, worst,
        (x.close[d]! || 0) / high, rank, (x.dollars(d - 4, d) / 5) / (x.dollars(d - 62, d) / 63), beta,
        week!, over(5) - week!, half!, told, over(21) - market(d - 20, d) - told, quiet,
      ].map((v) => (Number.isFinite(v) ? v : 0));
    });
    inputs.push(Array.from({ length: FEATURES }, (_, f) => places(raw.map((r) => r[f]!))));
    outcomes.push(d + AHEAD < s.days.length
      ? places(list.map((row, i) => stocks[row]!.sum(d + 1, d + AHEAD) / Math.max(raw[i]![9]!, 1e-4))) : null);
  });
  return { inputs, outcomes };
}

/** A score for every company on every day from `first` on, each made with what was known on that day. */
export function score(s: Stocks, { inputs, outcomes }: Examples, first: string): Map<number, Float32Array> {
  const out = new Map<number, Float32Array>();
  let model: ReturnType<typeof train> | null = null;
  s.days.forEach((day, d) => {
    if (day < first) return;
    if (!model || day.slice(0, 4) !== s.days[d - 1]!.slice(0, 4)) {
      // The last example has to be over by yesterday's close.
      const known: number[] = [];
      for (let k = d - 1 - AHEAD; k >= 0 && inputs[k]; k -= AHEAD) known.push(k);
      const size = known.reduce((n, k) => n + outcomes[k]!.length, 0);
      const fill = (part: (k: number) => Float32Array) => {
        const all = new Float32Array(size);
        let at = 0;
        for (const k of known) {
          all.set(part(k), at);
          at += part(k).length;
        }
        return all;
      };
      model = train(Array.from({ length: FEATURES }, (_, f) => fill((k) => inputs[k]![f]!)), fill((k) => outcomes[k]!), SETTINGS);
    }
    const x = inputs[d]!;
    out.set(d, Float32Array.from(x[0]!, (_, i) => predict(model!, x.map((column) => column[i]!))));
  });
  return out;
}

/** How well scores and outcomes agree, from -1 to 1, on average over the days. */
export function skill(scores: ReadonlyMap<number, Float32Array>, { outcomes }: Examples, wanted: (day: number) => boolean): number {
  const days = [...scores].filter(([d]) => outcomes[d] && wanted(d));
  return mean(days.map(([d, list]) => {
    const [a, b] = [places(list), outcomes[d]!];
    let [both, size] = [0, 0];
    for (let i = 0; i < a.length; i++) {
      both += a[i]! * b[i]!;
      size += b[i]! ** 2;
    }
    return both / size;
  }));
}

/**
 * Own the best companies and bet against the worst. A fifth of the money is ranked anew every day.
 * A company stays until it is no longer among the best or worst `2 * count`.
 */
export function spread(s: Stocks, scores: ReadonlyMap<number, Float32Array>, count: number, wild?: (day: number) => ReadonlySet<number>): (day: number) => Weights {
  const parts = Array.from({ length: AHEAD }, () => ({ best: [] as number[], worst: [] as number[] }));
  return (d) => {
    const list = scores.get(d)!;
    const order = s.members[d]!.map((row, i) => [row, list[i]!] as const).sort((a, b) => b[1] - a[1]).map(([row]) => row);
    const pick = (from: number[], old: number[]) => {
      const stay = new Set(old.filter((row) => from.slice(0, 2 * count).includes(row)));
      for (const row of from) if (stay.size < count) stay.add(row);
      return [...stay];
    };
    const part = parts[d % AHEAD]!;
    const barred = wild?.(d);
    part.best = pick(order, part.best);
    part.worst = pick(order.toReversed().filter((row) => !barred?.has(row)), part.worst);
    const weights = new Map<number, number>();
    for (const p of parts) {
      for (const [rows, side] of [[p.best, 1], [p.worst, -1]] as const) {
        for (const row of rows) weights.set(row, (weights.get(row) ?? 0) + side / (2 * count * AHEAD));
      }
    }
    return weights;
  };
}
