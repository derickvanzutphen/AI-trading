/**
 * Gradient-boosted decision trees for regression, small enough to read in one sitting.
 *
 * Training uses histograms, like LightGBM. It lives here, and not in a Python library, so
 * that the whole project runs on one language and one test suite.
 */

import { random } from "../src/core/random.ts";

export interface Tree {
  /** Feature to test at each node, or -1 at a leaf. Children of node i are 2i+1 and 2i+2. */
  feature: number[];
  threshold: number[];
  value: number[];
}

export interface Model {
  base: number;
  trees: Tree[];
}

export interface TrainOptions {
  trees: number;
  depth: number;
  rate: number;
  minLeaf: number;
  /** Share of rows and of features used by each tree. */
  rows: number;
  columns: number;
  l2: number;
  seed: number;
}

const BINS = 64;

/** Bin edges at even quantiles, estimated from a sample. */
function edges(column: Float32Array): number[] {
  const step = Math.max(1, Math.floor(column.length / 20_000));
  const sample = column.filter((_, i) => i % step === 0).sort();
  const cuts = new Set<number>();
  for (let b = 1; b < BINS; b++) cuts.add(sample[Math.floor((b * sample.length) / BINS)]!);
  return [...cuts].sort((a, b) => a - b);
}

/** Number of edges strictly below v, so that bin <= k means v <= edges[k]. */
function bin(cuts: readonly number[], v: number): number {
  let low = 0;
  let high = cuts.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (cuts[middle]! < v) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** `columns[f][row]` holds the features. */
export function train(columns: Float32Array[], y: Float32Array, o: TrainOptions): Model {
  const n = y.length;
  const rng = random(o.seed);
  const cuts = columns.map(edges);
  const bins = columns.map((c, f) => Uint8Array.from(c, (v) => bin(cuts[f]!, v)));
  let base = 0;
  for (const v of y) base += v / n;
  const residual = Float32Array.from(y, (v) => v - base);
  const node = new Int16Array(n);
  const size = 2 ** (o.depth + 1) - 1;
  const trees: Tree[] = [];

  for (let t = 0; t < o.trees; t++) {
    const tree: Tree = {
      feature: new Array<number>(size).fill(-1),
      threshold: new Array<number>(size).fill(0),
      value: new Array<number>(size).fill(0),
    };
    const used = columns.map((_, f) => f).filter(() => rng() < o.columns);
    for (let i = 0; i < n; i++) node[i] = rng() < o.rows ? 0 : -1;

    for (let level = 0; level <= o.depth; level++) {
      const first = 2 ** level - 1;
      const width = 2 ** level;
      const total = new Float64Array(width);
      const count = new Float64Array(width);
      for (let i = 0; i < n; i++) {
        const k = node[i]! - first;
        if (k >= 0) {
          total[k]! += residual[i]!;
          count[k]! += 1;
        }
      }
      for (let k = 0; k < width; k++) {
        if (count[k]) tree.value[first + k] = (o.rate * total[k]!) / (count[k]! + o.l2);
      }
      if (level === o.depth) break;

      const gain = new Float64Array(width);
      for (const f of used) {
        const b = bins[f]!;
        const g = new Float64Array(width * BINS);
        const c = new Float64Array(width * BINS);
        for (let i = 0; i < n; i++) {
          const k = node[i]! - first;
          if (k >= 0) {
            const at = k * BINS + b[i]!;
            g[at]! += residual[i]!;
            c[at]! += 1;
          }
        }
        for (let k = 0; k < width; k++) {
          const parent = total[k]! ** 2 / (count[k]! + o.l2);
          let gl = 0;
          let cl = 0;
          for (let s = 0; s < cuts[f]!.length; s++) {
            gl += g[k * BINS + s]!;
            cl += c[k * BINS + s]!;
            const cr = count[k]! - cl;
            if (cl < o.minLeaf || cr < o.minLeaf) continue;
            const better =
              gl ** 2 / (cl + o.l2) + (total[k]! - gl) ** 2 / (cr + o.l2) - parent;
            if (better > gain[k]!) {
              gain[k] = better;
              tree.feature[first + k] = f;
              tree.threshold[first + k] = cuts[f]![s]!;
            }
          }
        }
      }
      for (let i = 0; i < n; i++) {
        const at = node[i]!;
        if (at < first) continue;
        const f = tree.feature[at]!;
        node[i] = f < 0 ? -1 : columns[f]![i]! <= tree.threshold[at]! ? 2 * at + 1 : 2 * at + 2;
      }
    }
    for (let i = 0; i < n; i++) residual[i]! -= leaf(tree, (f) => columns[f]![i]!);
    trees.push(tree);
  }
  return { base, trees };
}

function leaf(tree: Tree, at: (feature: number) => number): number {
  let i = 0;
  while (tree.feature[i]! >= 0) {
    i = at(tree.feature[i]!) <= tree.threshold[i]! ? 2 * i + 1 : 2 * i + 2;
  }
  return tree.value[i]!;
}

export function predict(model: Model, row: ArrayLike<number>): number {
  let out = model.base;
  for (const tree of model.trees) out += leaf(tree, (f) => row[f]!);
  return out;
}
