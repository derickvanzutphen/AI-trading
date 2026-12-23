/**
 * The simulator. It makes decisions with the same risk manager and order planner as the live bot
 * and fills orders at the current price plus a cost.
 */

import { type Bands, planOrders } from "../src/core/book.ts";
import { assess, constrain, type Limits, opening } from "../src/core/risk.ts";

export interface Market {
  symbols: string[];
  /** Time of each step, in milliseconds. Prices are as of this moment. */
  time: number[];
  /** price[symbol][step], NaN when it can't be traded. */
  price: Float64Array[];
  /** Fee plus half the bid-ask spread for each symbol, as a share of the trade. */
  cost: number[];
  /** Whether a symbol can be traded at a step. Always, when left out. */
  open?: (symbol: number, step: number) => boolean;
  /** The step from which the money of a sale is settled. At once, when left out. */
  settled?: (symbol: number, step: number) => number;
  /** Symbols that can only be bought with settled money. */
  strict?: (symbol: number) => boolean;
}

/** Target weight for each symbol. Null for "leave it as it is". */
export type Strategy = (step: number, price: readonly number[]) => (number | null)[];

export interface Result {
  days: string[];
  returns: number[];
  /** Per year. */
  trades: number;
  turnover: number;
  costs: number;
  /** Average share of the account that was invested, and the share at the end of each day. */
  invested: number;
  exposure: number[];
  /** Average weight of each symbol in each month. */
  mix: Map<string, number[]>;
  events: { day: string; text: string }[];
}

export interface Options {
  from: number;
  bands: Bands;
  limits?: Limits;
  /** Order in which symbols get room in the account. Later ones only use what is left idle. */
  turn?: (symbol: string) => number;
  /** Called for every trade, with its size as a share of the account. */
  onTrade?: (step: number, symbol: number, side: "buy" | "sell", size: number) => void;
}

export function simulate(market: Market, strategy: Strategy, options: Options): Result {
  const { symbols, time, cost } = market;
  const units = new Map<string, number>();
  const targets = new Map<string, number>();
  const events: Result["events"] = [];
  const days: string[] = [];
  const returns: number[] = [];
  const exposure: number[] = [];
  const months = new Map<string, { steps: number; weights: number[] }>();
  /** Money from sales that isn't settled yet. */
  let pending: { until: number; value: number }[] = [];
  let cash = 1;
  let previous = 1;
  let trades = 0;
  let turnover = 0;
  let costs = 0;
  let invested = 0;
  let risk = opening(dayOf(time[options.from]!), 1);

  for (let t = options.from; t < time.length; t++) {
    const price = market.price.map((p) => p[t]!);
    const held = new Map<string, number>();
    symbols.forEach((s, i) => {
      const u = units.get(s);
      if (u) held.set(s, u * price[i]!);
    });
    const equity = cash + total(held.values());
    const day = dayOf(time[t]!);

    let size = 1;
    if (options.limits) {
      const ruling = assess(risk, day, equity, options.limits);
      risk = ruling.state;
      size = ruling.size;
      for (const text of ruling.events) events.push({ day, text });
    }
    strategy(t, price).forEach((w, i) => {
      if (w !== null) targets.set(symbols[i]!, w);
    });
    const wanted = options.limits ? constrain(targets, size, options.limits, options.turn) : targets;

    pending = pending.filter((p) => p.until > t);
    for (const order of planOrders(equity, held, wanted, options.bands, options.limits?.single)) {
      const i = symbols.indexOf(order.symbol);
      if (Number.isNaN(price[i]!) || market.open?.(i, t) === false) continue;
      const buying = order.side === "buy";
      const free = market.strict?.(i) ? cash - total(pending.map((p) => p.value)) : cash;
      const value = buying ? Math.min(order.value, free / (1 + cost[i]!)) : order.value;
      if (value <= 0) continue;
      const fee = value * cost[i]!;
      cash += (buying ? -value : value) - fee;
      const until = market.settled?.(i, t) ?? t;
      if (!buying && until > t) pending.push({ until, value: value - fee });
      units.set(order.symbol, order.close
        ? 0 : (units.get(order.symbol) ?? 0) + (buying ? value : -value) / price[i]!);
      trades++;
      options.onTrade?.(t, i, order.side, value / equity);
      turnover += value / equity;
      costs += fee / equity;
    }
    invested += 1 - cash / equity;
    const month = months.get(day.slice(0, 7)) ?? { steps: 0, weights: symbols.map(() => 0) };
    months.set(day.slice(0, 7), month);
    month.steps++;
    symbols.forEach((s, i) => {
      const u = units.get(s);
      if (u) month.weights[i]! += (u * price[i]!) / equity;
    });

    if (t === time.length - 1 || dayOf(time[t + 1]!) !== day) {
      const end = cash + total(symbols.map((s, i) => {
        const u = units.get(s);
        return u ? u * price[i]! : 0;
      }));
      days.push(day);
      returns.push(end / previous - 1);
      exposure.push(1 - cash / end);
      previous = end;
    }
  }
  const years = (time.at(-1)! - time[options.from]!) / (365.25 * 86_400_000);
  return {
    days, returns, events, trades: trades / years, turnover: turnover / years,
    costs: costs / years, invested: invested / (time.length - options.from), exposure,
    mix: new Map([...months].map(([m, { steps, weights }]) => [m, weights.map((w) => w / steps)])),
  };
}

/** The UTC day a step belongs to. A price at midnight is the last one of the day before. */
const dayOf = (ms: number): string => new Date(ms - 1).toISOString().slice(0, 10);

function total(values: Iterable<number>): number {
  let s = 0;
  for (const v of values) s += v;
  return s;
}
