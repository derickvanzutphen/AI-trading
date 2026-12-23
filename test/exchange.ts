/** A pretend Alpaca with its own clock, prices and account, reached through a fake `fetch`. */

import { DatabaseSync } from "node:sqlite";
import { newYork, newYorkTime } from "../src/live/alpaca.ts";
import type { Sql } from "../src/live/store.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export class Exchange {
  now: number;
  cash = 100_000;
  readonly units = new Map<string, number>();
  readonly orders: { id: string; symbol: string; side: string; value: number }[] = [];
  /** Set to make every order fail, or every order in one symbol. */
  refuse: boolean | string = false;
  /** How long after its end a half-hour bar comes out, by symbol, in milliseconds. */
  readonly late = new Map<string, number>();
  /** Money from fund sales, which can't buy coins before the next trading day. */
  #pending: { until: string; value: number }[] = [];
  /** Age of every quote, in milliseconds. */
  delay = 0;
  /** Every fill is this much worse than the price on screen. */
  slippage = 0;
  readonly #seen = new Set<string>();
  /** What the units still held have cost. */
  readonly #paid = new Map<string, number>();
  readonly #fills = new Map<string, number>();
  readonly #price: (symbol: string, at: number) => number;

  constructor(now: number, price: (symbol: string, at: number) => number) {
    this.now = now;
    this.#price = price;
  }

  get equity(): number {
    let value = this.cash;
    for (const [s, u] of this.units) value += u * this.#price(s, this.now);
    return value;
  }

  get settled(): number {
    const { day } = newYork(this.now);
    this.#pending = this.#pending.filter((p) => p.until > day);
    return this.cash - this.#pending.reduce((sum, p) => sum + p.value, 0);
  }

  get open(): boolean {
    const { time } = newYork(this.now);
    const weekday = new Date(this.now).getUTCDay();
    return weekday > 0 && weekday < 6 && time >= "09:30" && time < "16:00";
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const { status, body } = this.#answer(url, init?.method ?? "GET", init?.body as string);
    return new Response(JSON.stringify(body), { status });
  };

  #answer(url: URL, method: string, body: string): { status: number; body: unknown } {
    const ok = (value: unknown) => ({ status: 200, body: value });
    const path = url.pathname;
    const ask = (name: string) => url.searchParams.get(name)!;
    if (path === "/v2/account") {
      return ok({ equity: `${this.equity}`, cash: `${this.cash}`, non_marginable_buying_power: `${this.settled}` });
    }
    if (path === "/v2/clock") {
      const closes = newYorkTime(newYork(this.now).day, "16:00");
      return ok({ is_open: this.open, next_close: new Date(closes).toISOString() });
    }
    if (path === "/v2/calendar") {
      const days = [];
      for (let t = Date.parse(ask("start")); t <= Date.parse(ask("end")); t += DAY) {
        const date = new Date(t);
        if (date.getUTCDay() % 6) days.push({ date: date.toISOString().slice(0, 10), open: "09:30", close: "16:00" });
      }
      return ok(days);
    }
    if (path === "/v2/positions") {
      return ok([...this.units].map(([symbol, u]) => {
        const value = u * this.#price(symbol, this.now);
        const gain = value / this.#paid.get(symbol)! - 1;
        return { symbol, market_value: `${value}`, unrealized_plpc: `${gain}` };
      }));
    }
    if (path.startsWith("/v2/positions/") && method === "DELETE") {
      const symbol = path.split("/").at(-1)!;
      const units = this.units.get(symbol);
      if (!units) return { status: 404, body: {} };
      return this.#fill(symbol, "sell", units * this.#price(symbol, this.now));
    }
    if (path === "/v2/orders" && method === "GET") {
      return ok(this.orders.map((o) => this.#order(o.id, o.symbol, o.side)));
    }
    if (path === "/v2/orders") {
      const o = JSON.parse(body) as Record<string, string>;
      if (this.#seen.has(o["client_order_id"]!)) return { status: 422, body: { message: "duplicate" } };
      this.#seen.add(o["client_order_id"]!);
      return this.#fill(o["symbol"]!.replace("/", ""), o["side"]!, Number(o["notional"]));
    }
    if (path.endsWith("/latest/quotes")) {
      return ok({ quotes: Object.fromEntries(ask("symbols").split(",").map((s) => {
        const p = this.#price(s.replace("/", ""), this.now);
        return [s, { bp: p, ap: p, t: new Date(this.now - this.delay).toISOString() }];
      })) });
    }
    if (path.endsWith("/trades/latest")) {
      return ok({ trades: Object.fromEntries(ask("symbols").split(",").map((s) =>
        [s, { p: this.#price(s, this.now), t: new Date(this.now).toISOString() }])) });
    }
    if (path.endsWith("/bars")) {
      // A date stands for the whole day, which ends at midnight in New York.
      const until = url.searchParams.get("end");
      const last = !until ? this.now : until.length > 10 ? Date.parse(until)
        : newYorkTime(new Date(Date.parse(until) + DAY).toISOString().slice(0, 10), "00:00");
      if (until && url.searchParams.get("feed") === "sip" && last > this.now - HOUR / 4) {
        return { status: 403, body: { message: "subscription does not permit querying recent SIP data" } };
      }
      const end = Math.min(this.now, last);
      return ok({
        next_page_token: null,
        bars: Object.fromEntries(ask("symbols").split(",").map((s) =>
          [s, this.#bars(s.replace("/", ""), Date.parse(ask("start")), end, ask("timeframe"))])),
      });
    }
    throw new Error(`the pretend exchange has no ${method} ${path}`);
  }

  #bars(symbol: string, start: number, end: number, timeframe: string) {
    const length = timeframe === "1Day" ? DAY : HOUR / 2;
    const late = timeframe === "1Day" ? -DAY : this.late.get(symbol) ?? -DAY;
    const out = [];
    for (let t = Math.ceil(start / length) * length; t < end && t + length + late <= this.now; t += length) {
      const c = this.#price(symbol, Math.min(t + length, this.now));
      out.push({ t: new Date(t).toISOString(), o: this.#price(symbol, t), c, vw: c, v: 1000 });
    }
    return out;
  }

  #fill(symbol: string, side: string, value: number) {
    if (this.refuse === true || this.refuse === symbol) return { status: 403, body: { message: "insufficient balance" } };
    const coin = /USD$/.test(symbol);
    if (side === "buy" && value > (coin ? this.settled : this.cash)) {
      return { status: 403, body: { message: "insufficient buying power" } };
    }
    if (side === "sell" && !coin) {
      // The next weekday. The pretend market has no holidays.
      const next = new Date(`${newYork(this.now).day}T12:00Z`);
      do next.setUTCDate(next.getUTCDate() + 1); while (next.getUTCDay() % 6 === 0);
      this.#pending.push({ until: next.toISOString().slice(0, 10), value });
    }
    const price = this.#price(symbol, this.now) * (1 + (side === "buy" ? this.slippage : -this.slippage));
    const had = this.units.get(symbol) ?? 0;
    const units = had + (side === "buy" ? value : -value) / price;
    const paid = this.#paid.get(symbol) ?? 0;
    if (units * price < 1e-6) {
      this.units.delete(symbol);
      this.#paid.delete(symbol);
    } else {
      this.units.set(symbol, units);
      this.#paid.set(symbol, side === "buy" ? paid + value : (paid * units) / had);
    }
    this.cash += side === "buy" ? -value : value;
    const id = `order-${this.orders.length}`;
    this.orders.push({ id, symbol, side, value });
    this.#fills.set(id, price);
    return { status: 200, body: this.#order(id, symbol, side) };
  }

  #order(id: string, symbol: string, side: string) {
    return {
      id, symbol, side, status: "filled", filled_qty: "1", filled_avg_price: `${this.#fills.get(id)}`,
    };
  }
}

/** Node's SQLite behind the interface that Cloudflare gives a Durable Object. */
export function memorySql(): Sql {
  const db = new DatabaseSync(":memory:");
  return {
    exec(query, ...values) {
      if (!values.length && query.includes("CREATE TABLE")) {
        db.exec(query);
        return { toArray: () => [], one: () => ({}) };
      }
      const rows = db.prepare(query).all(...values);
      return { toArray: () => rows, one: () => rows[0]! };
    },
  };
}
