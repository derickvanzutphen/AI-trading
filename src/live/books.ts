/**
 * The books of one desk: what its account was worth each minute, what it holds, and what the risk
 * manager says about it. Both desks keep theirs the same way, so they can be compared.
 */

import { assess, type Limits, opening, type RiskState, type Ruling } from "../core/risk.ts";
import { type Account, type Alpaca, isCoin, type Order, type Position } from "./alpaca.ts";
import type { Store, Trade } from "./store.ts";

const DAY = 86_400_000;
/** Alpaca's fee for a market order on a coin. Stocks and funds are free of commission. */
const COIN_FEE = 0.0025;
const FINAL = new Set(["filled", "canceled", "expired", "rejected"]);

export const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** One line of the holdings on the website. */
export interface Holding {
  symbol: string;
  /** Share of the account. Below zero for a bet on a fall. */
  weight: number;
  /** Profit or loss since it was bought. */
  gain: number;
  since: number;
}

export class Books {
  readonly store: Store;
  readonly #limits: Limits;
  readonly #run: number;

  constructor(store: Store, limits: Limits, run: number) {
    this.store = store;
    this.#limits = limits;
    this.#run = run;
  }

  /** Once a minute: write the account down and ask the risk manager what is still allowed. */
  update(now: number, { equity }: Account, positions: readonly Position[]): Ruling {
    const { store } = this;
    const day = utcDay(now);
    const ruling = assess(this.#risk(day, equity), day, equity, this.#limits);
    for (const event of ruling.events) store.log(now, ruling.state.stopped ? "critical" : "warning", event);
    store.set("ruling", ruling);
    store.addEquity(now, equity);
    store.setDay(day, equity);
    store.set("heartbeat", now);
    const before = store.get<Holding[]>("holdings") ?? [];
    store.set("holdings", positions.map(({ symbol, value, gain }): Holding => ({
      symbol, weight: value / equity, gain, since: before.find((h) => h.symbol === symbol)?.since ?? now,
    })));
    return ruling;
  }

  #risk(day: string, equity: number): RiskState {
    if (this.store.get<number>("run") !== this.#run) {
      this.store.set("run", this.#run);
      this.store.set("start", { day, equity });
      return opening(day, equity);
    }
    return this.store.get<Ruling>("ruling")?.state ?? opening(day, equity);
  }

  /** Trouble in one part must not stop the risk checks or the other parts. */
  async guard(now: number, name: string, work: () => Promise<boolean>): Promise<boolean> {
    try {
      const done = await work();
      this.store.set(`trouble:${name}`, null);
      return done;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // The same problem every minute is one event, not sixty.
      if (this.store.get(`trouble:${name}`) !== message) {
        this.store.log(now, "warning", `${name}: ${message}`);
        this.store.set(`trouble:${name}`, message);
      }
      return false;
    }
  }

  /** Write a trade down. `seen` is the price on screen just before the order went out. */
  trade(now: number, order: Order, seen: number | undefined, trade: Pick<Trade, "pod" | "symbol" | "weight" | "gain">) {
    const { id, side, status, filledPrice } = order;
    const slip = seen && filledPrice ? (side === "buy" ? 1 : -1) * (filledPrice / seen - 1) : null;
    this.store.addTrade(id, {
      ...trade, at: now, side, status, cost: slip === null ? null : slip + (isCoin(trade.symbol) ? COIN_FEE : 0),
    });
  }

  /** What the website shows of any desk. No prices, because Alpaca's data can't be republished. */
  page(now: number) {
    const { store } = this;
    const { state: risk, ...ruling } = store.get<Ruling>("ruling") ?? { state: null };
    const minutes = store.equitySince(now - DAY);
    return {
      now, heartbeat: store.get<number>("heartbeat"), start: store.get<{ day: string; equity: number }>("start"),
      equity: minutes.at(-1)?.value ?? null,
      risk: risk && { ...ruling, benched: risk.benched !== null, stopped: risk.stopped },
      limits: this.#limits,
      holdings: (store.get<Holding[]>("holdings") ?? []).sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight)),
      days: store.days(),
      today: minutes.filter((_, i) => i % 5 === 0 || i === minutes.length - 1),
      trades: store.trades(50), totals: store.tradeTotals(), events: store.events(30),
    };
  }
}

/** Wait up to seven seconds for the fills, and return the orders as they stand then. */
export async function settle(alpaca: Alpaca, orders: Order[], wait: (ms: number) => Promise<void>): Promise<Order[]> {
  for (const pause of [1000, 2000, 4000]) {
    if (orders.every((o) => FINAL.has(o.status))) break;
    await wait(pause);
    const latest = await alpaca.orders();
    orders = orders.map((o) => latest.get(o.id) ?? o);
  }
  return orders;
}
