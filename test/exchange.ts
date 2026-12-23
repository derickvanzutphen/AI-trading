/** A pretend Alpaca with its own clock, prices, news and account, reached through a fake `fetch`. */

import { DatabaseSync } from "node:sqlite";
import { newYork, newYorkTime } from "../src/live/alpaca.ts";
import type { Sql } from "../src/live/store.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const LENGTHS: Record<string, number> = {
  "5Min": HOUR / 12, "15Min": HOUR / 4, "30Min": HOUR / 2, "1Hour": HOUR, "1Day": DAY, "1Week": 7 * DAY,
};
const COIN = /USD$/;

export class Exchange {
  now: number;
  cash = 100_000;
  readonly units = new Map<string, number>();
  readonly orders: { id: string; symbol: string; side: string; value: number }[] = [];
  /** Every request so far. */
  readonly requests: string[] = [];
  readonly articles: { at: number; symbols: string[]; headline: string; content: string }[] = [];
  /** The stocks with the most trades today. */
  active: string[] = [];
  /** What is special about a stock. Everything else can be traded, sold short and split into parts. */
  readonly assets = new Map<string, { tradable?: boolean; easy_to_borrow?: boolean; fractionable?: boolean }>();
  /** Distance between bid and ask, and shares traded a day, by symbol. */
  readonly spreads = new Map<string, number>();
  readonly volumes = new Map<string, number>();
  /** Set to make every order fail, or every order in one symbol. */
  refuse: boolean | string = false;
  /** Money of its own that the account needs for each dollar in a fund that moves three times as much. */
  margin = 0.75;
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
    this.requests.push(`${init?.method ?? "GET"} ${url.pathname}`);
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
      let day = Date.parse(`${newYork(this.now).day}T12:00Z`);
      const at = (time: string) => newYorkTime(new Date(day).toISOString().slice(0, 10), time);
      const closes = at("16:00");
      while (new Date(day).getUTCDay() % 6 === 0 || at("09:30") <= this.now) day += DAY;
      return ok({ is_open: this.open, next_open: new Date(at("09:30")).toISOString(), next_close: new Date(closes).toISOString() });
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
        const paid = this.#paid.get(symbol)!;
        return {
          symbol, asset_class: COIN.test(symbol) ? "crypto" : "us_equity",
          market_value: `${value}`, cost_basis: `${paid}`, unrealized_pl: `${value - paid}`,
        };
      }));
    }
    if (path.startsWith("/v2/positions/") && method === "DELETE") {
      const symbol = path.split("/").at(-1)!;
      const units = this.units.get(symbol);
      if (!units) return { status: 404, body: {} };
      return this.#fill(symbol, units > 0 ? "sell" : "buy", Math.abs(units) * this.#price(symbol, this.now), "all");
    }
    if (path.startsWith("/v2/assets/")) {
      const symbol = decodeURIComponent(path.split("/").at(-1)!).replace("/", "");
      return ok({ name: `${symbol} Inc.`, tradable: true, shortable: true, easy_to_borrow: true, fractionable: true, ...this.assets.get(symbol) });
    }
    if (path === "/v2/orders" && method === "GET") {
      return ok(this.orders.map((o) => this.#order(o.id, o.symbol, o.side)));
    }
    if (path === "/v2/orders") {
      const o = JSON.parse(body) as Record<string, string>;
      if (this.#seen.has(o["client_order_id"]!)) return { status: 422, body: { message: "duplicate" } };
      this.#seen.add(o["client_order_id"]!);
      const symbol = o["symbol"]!.replace("/", "");
      return this.#fill(symbol, o["side"]!, Number(o["notional"] ?? Number(o["qty"]) * this.#price(symbol, this.now)), "qty" in o ? "shares" : "dollars");
    }
    if (path.endsWith("/snapshots")) {
      const all = Object.fromEntries(ask("symbols").split(",").map((s) => [s, this.#snapshot(s.replace("/", ""))]));
      return ok(path.includes("crypto") ? { snapshots: all } : all);
    }
    if (path === "/v1beta1/news") {
      const wanted = url.searchParams.get("symbols")?.split(",");
      return ok({ news: this.articles.filter((a) => a.at >= Date.parse(ask("start")) && a.at <= this.now && (!wanted || a.symbols.some((s) => wanted.includes(s))))
        .sort((a, b) => b.at - a.at).slice(0, Number(ask("limit")))
        .map(({ at, ...a }) => ({ ...a, created_at: new Date(at).toISOString(), summary: "" })) });
    }
    if (path.endsWith("/most-actives")) return ok({ most_actives: this.active.map((symbol) => ({ symbol })) });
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
      const latest = url.searchParams.get("sort") === "desc";
      return ok({
        next_page_token: null,
        bars: Object.fromEntries(ask("symbols").split(",").map((s) => {
          const bars = this.#bars(s.replace("/", ""), Date.parse(ask("start")), end, ask("timeframe"));
          return [s, latest ? bars.reverse().slice(0, Number(ask("limit"))) : bars];
        })),
      });
    }
    throw new Error(`the pretend exchange has no ${method} ${path}`);
  }

  #snapshot(symbol: string) {
    const [p, half] = [this.#price(symbol, this.now), (this.spreads.get(symbol) ?? 0.0002) / 2];
    const t = new Date(this.now).toISOString();
    const bar = (at: number) => {
      const c = this.#price(symbol, at);
      return { t: new Date(at).toISOString().slice(0, 10), o: c, h: c, l: c, c, vw: c, v: this.volumes.get(symbol) ?? 50e6 };
    };
    const midnight = Math.floor(this.now / DAY) * DAY;
    return {
      latestTrade: { p, t }, latestQuote: { bp: p * (1 - half), ap: p * (1 + half), t },
      dailyBar: bar(this.now), prevDailyBar: bar(midnight - 1),
    };
  }

  #bars(symbol: string, start: number, end: number, timeframe: string) {
    const length = LENGTHS[timeframe]!;
    const late = timeframe === "1Day" ? -DAY : this.late.get(symbol) ?? -DAY;
    const out = [];
    for (let t = Math.ceil(start / length) * length; t < end && t + length + late <= this.now; t += length) {
      const c = this.#price(symbol, Math.min(t + length, this.now));
      const o = this.#price(symbol, t);
      out.push({ t: new Date(t).toISOString(), o, h: Math.max(o, c), l: Math.min(o, c), c, vw: c, v: 1000 });
    }
    return out;
  }

  #fill(symbol: string, side: string, value: number, unit: "dollars" | "shares" | "all" = "dollars") {
    if (this.refuse === true || this.refuse === symbol) return { status: 403, body: { message: "insufficient balance" } };
    const coin = COIN.test(symbol);
    const had = this.units.get(symbol) ?? 0;
    if (side === "buy" && had >= 0 && value > (coin ? this.settled : this.cash / this.margin)) {
      return { status: 403, body: { message: "insufficient buying power" } };
    }
    const after = had + (side === "buy" ? value : -value) / this.#price(symbol, this.now);
    if (after < -1e-6 && (coin || unit === "dollars" || had > 0 || Math.abs(after - Math.round(after)) > 1e-6)) {
      return { status: 403, body: { message: "only whole shares can be sold short" } };
    }
    if (side === "sell" && !coin) {
      // The next weekday. The pretend market has no holidays.
      const next = new Date(`${newYork(this.now).day}T12:00Z`);
      do next.setUTCDate(next.getUTCDate() + 1); while (next.getUTCDay() % 6 === 0);
      this.#pending.push({ until: next.toISOString().slice(0, 10), value });
    }
    const price = this.#price(symbol, this.now) * (1 + (side === "buy" ? this.slippage : -this.slippage));
    const change = side === "buy" ? value : -value;
    const units = unit === "all" ? 0 : had + change / price;
    const paid = this.#paid.get(symbol) ?? 0;
    if (Math.abs(units * price) < 1e-6) {
      this.units.delete(symbol);
      this.#paid.delete(symbol);
    } else {
      this.units.set(symbol, units);
      this.#paid.set(symbol, had * change >= 0 ? paid + change : (paid * units) / had);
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
