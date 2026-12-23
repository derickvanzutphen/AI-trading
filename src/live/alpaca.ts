/** A small client for Alpaca's market data and paper-trading account. */

import type { Bar } from "../core/intraday.ts";

const DATA = "https://data.alpaca.markets";
/** Hard-coded: this project cannot reach a real-money account. */
const PAPER = "https://paper-api.alpaca.markets";

export interface Account {
  equity: number;
  cash: number;
  /** The part of the cash that can buy coins. Money from a fund sale only counts a day later. */
  settled: number;
}

export interface Clock {
  open: boolean;
  /** Next close, in milliseconds. */
  closes: number;
}

export interface Position {
  /** Written without a slash. */
  symbol: string;
  /** Market value in dollars. */
  value: number;
  /** Profit or loss since it was bought, as a share of what it cost. */
  gain: number;
}

export interface Quote { price: number; at: number }

export interface Order {
  id: string;
  symbol: string;
  side: "buy" | "sell";
  status: string;
  filledQty: number;
  filledPrice: number;
}

interface RawBar {
  t: string;
  o: number;
  c: number;
  vw: number;
  v: number;
}

export class AlpacaError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(`Alpaca ${status}: ${message}`);
    this.status = status;
  }
}

/** Alpaca writes pairs as BTC/USD in market data and as BTCUSD in positions. */
export const plain = (symbol: string): string => symbol.replace("/", "");
const isCoin = (symbol: string): boolean => symbol.includes("/");

const NEW_YORK = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York", hourCycle: "h23",
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});

export function newYork(ms: number): { day: string; time: string } {
  const p = Object.fromEntries(NEW_YORK.formatToParts(ms).map((x) => [x.type, x.value]));
  return { day: `${p["year"]}-${p["month"]}-${p["day"]}`, time: `${p["hour"]}:${p["minute"]}` };
}

/** How far New York is ahead of UTC at a whole minute, in milliseconds. It is below zero all year. */
function offset(ms: number): number {
  const { day, time } = newYork(ms);
  return Date.parse(`${day}T${time}:00Z`) - ms;
}

/** The moment of a New York wall-clock time, summer time included. */
export function newYorkTime(day: string, time: string): number {
  const guess = Date.parse(`${day}T${time}:00Z`);
  return guess - offset(guess);
}

export class Alpaca {
  readonly #headers: Record<string, string>;
  readonly #fetch: typeof fetch;

  constructor(key: string, secret: string, fetcher: typeof fetch = fetch) {
    this.#headers = { "APCA-API-KEY-ID": key, "APCA-API-SECRET-KEY": secret };
    this.#fetch = (...args) => fetcher(...args);
  }

  async #call<T>(url: string, init: RequestInit = {}): Promise<T> {
    // Only reads are retried, so an order can never be sent twice.
    const attempts = init.method ? 1 : 3;
    for (let attempt = 1; ; attempt++) {
      const r = await this.#fetch(url, {
        ...init,
        headers: { ...this.#headers, "content-type": "application/json" },
        signal: AbortSignal.timeout(15_000),
      });
      if (r.ok) return (r.status === 204 ? undefined : await r.json()) as T;
      const text = (await r.text()).slice(0, 300);
      if (attempt === attempts || (r.status !== 429 && r.status < 500)) {
        throw new AlpacaError(r.status, text);
      }
      await new Promise((f) => setTimeout(f, 500 * 2 ** attempt));
    }
  }

  async #bars(path: string, query: Record<string, string>): Promise<Record<string, RawBar[]>> {
    const out: Record<string, RawBar[]> = {};
    for (let token = ""; ;) {
      const params = new URLSearchParams({ limit: "10000", ...query });
      if (token) params.set("page_token", token);
      const page = await this.#call<{
        bars: Record<string, RawBar[]> | null; next_page_token: string | null;
      }>(`${DATA}${path}?${params}`);
      for (const [s, rows] of Object.entries(page.bars ?? {})) {
        out[s] ??= [];
        out[s].push(...rows);
      }
      if (!page.next_page_token) return out;
      token = page.next_page_token;
    }
  }

  // Market data

  /** Completed daily closes in UTC days, oldest first. */
  async cryptoDaily(pairs: readonly string[], start: string, end: string) {
    const bars = await this.#bars("/v1beta3/crypto/us/bars", {
      symbols: pairs.join(","), timeframe: "1Day", start, end,
    });
    return new Map(pairs.map((p) => [
      p, (bars[p] ?? []).map((b) => ({ day: b.t.slice(0, 10), close: b.c })),
    ]));
  }

  /**
   * Prices in real time. For a coin it is the middle of the best bid and ask. For a fund it is the
   * last trade on IEX, the one exchange that the free plan shows without a delay.
   */
  async prices(symbols: readonly string[]): Promise<Map<string, Quote>> {
    const out = new Map<string, Quote>();
    const coins = symbols.filter(isCoin);
    const funds = symbols.filter((s) => !isCoin(s));
    const [quotes, trades] = await Promise.all([
      coins.length ? this.#call<{ quotes: Record<string, { bp: number; ap: number; t: string }> }>(
        `${DATA}/v1beta3/crypto/us/latest/quotes?symbols=${encodeURIComponent(coins.join(","))}`) : null,
      funds.length ? this.#call<{ trades: Record<string, { p: number; t: string }> }>(
        `${DATA}/v2/stocks/trades/latest?feed=iex&symbols=${funds.join(",")}`) : null,
    ]);
    for (const [s, q] of Object.entries(quotes?.quotes ?? {})) {
      if (q.bp > 0 && q.ap > 0) out.set(s, { price: (q.bp + q.ap) / 2, at: Date.parse(q.t) });
    }
    for (const [s, t] of Object.entries(trades?.trades ?? {})) out.set(s, { price: t.p, at: Date.parse(t.t) });
    return out;
  }

  /**
   * Half-hour bars of funds in regular hours, up to the day before `before`. Without it, they are
   * the bars of today so far, which come from IEX instead of the whole market.
   */
  async halfHours(symbols: readonly string[], start: string, before?: string): Promise<Map<string, Bar[]>> {
    const bars = await this.#bars("/v2/stocks/bars", {
      symbols: symbols.join(","), timeframe: "30Min", start, adjustment: "all",
      ...(before ? { feed: "sip", end: `${before}T00:00:00Z` } : { feed: "iex" }),
    });
    // Clocks change on Sundays, so each trading day needs one look at the time zone. A look is slow,
    // and Cloudflare's free plan counts every millisecond.
    const offsets = new Map<string, number>();
    return new Map(symbols.map((symbol) => [symbol, (bars[symbol] ?? []).flatMap((b) => {
      const opened = Date.parse(b.t);
      const utcDay = b.t.slice(0, 10);
      const ahead = offsets.get(utcDay) ?? offset(opened);
      offsets.set(utcDay, ahead);
      const local = (ms: number) => new Date(ms + ahead).toISOString();
      const [day, time] = [local(opened).slice(0, 10), local(opened).slice(11, 16)];
      if (time < "09:30" || time >= "16:00") return [];
      const mark = local(opened + 30 * 60_000).slice(11, 16);
      return [{ day, mark, open: b.o, close: b.c, vwap: b.vw, volume: b.v }];
    })]));
  }

  /**
   * Daily closes so far, adjusted for dividends and splits. The free plan refuses prices of the whole
   * market from the last 15 minutes, so this stops just before them.
   */
  async stockDaily(symbols: readonly string[], start: string, now: number) {
    const bars = await this.#bars("/v2/stocks/bars", {
      symbols: symbols.join(","), timeframe: "1Day", start, end: new Date(now - 16 * 60_000).toISOString(),
      feed: "sip", adjustment: "all",
    });
    return new Map(symbols.map((s) => [
      s, (bars[s] ?? []).map((b) => ({ day: b.t.slice(0, 10), close: b.c })),
    ]));
  }

  // Paper account

  async clock(): Promise<Clock> {
    const c = await this.#call<{ is_open: boolean; next_close: string }>(`${PAPER}/v2/clock`);
    return { open: c.is_open, closes: Date.parse(c.next_close) };
  }

  /** New York closing time of each trading day. Half days close at 13:00. */
  async closings(start: string, end: string): Promise<Map<string, string>> {
    const days = await this.#call<{ date: string; close: string }[]>(
      `${PAPER}/v2/calendar?start=${start}&end=${end}`);
    return new Map(days.map((d) => [d.date, d.close]));
  }

  async account(): Promise<Account> {
    const a = await this.#call<{ equity: string; cash: string; non_marginable_buying_power: string }>(
      `${PAPER}/v2/account`);
    return { equity: Number(a.equity), cash: Number(a.cash), settled: Number(a.non_marginable_buying_power) };
  }

  async positions(): Promise<Position[]> {
    const rows = await this.#call<
      { symbol: string; market_value: string; unrealized_plpc: string }[]>(`${PAPER}/v2/positions`);
    return rows.map((p) => ({
      symbol: plain(p.symbol), value: Number(p.market_value), gain: Number(p.unrealized_plpc),
    }));
  }

  async buy(symbol: string, dollars: number, id: string): Promise<Order> {
    return this.#submit({ symbol, notional: dollars.toFixed(2), side: "buy" }, id);
  }

  async sell(symbol: string, dollars: number, id: string): Promise<Order> {
    return this.#submit({ symbol, notional: dollars.toFixed(2), side: "sell" }, id);
  }

  /** Sell everything held in one symbol. Null when there is nothing to sell. */
  async close(symbol: string): Promise<Order | null> {
    try {
      return order(await this.#call(`${PAPER}/v2/positions/${plain(symbol)}`, { method: "DELETE" }));
    } catch (error) {
      if (error instanceof AlpacaError && error.status === 404) return null;
      throw error;
    }
  }

  /** The latest orders as they stand now, by id. */
  async orders(): Promise<Map<string, Order>> {
    const rows = await this.#call<unknown[]>(`${PAPER}/v2/orders?status=all&limit=200`);
    return new Map(rows.map(order).map((o) => [o.id, o]));
  }

  async #submit(body: Record<string, string>, id: string): Promise<Order> {
    return order(await this.#call(`${PAPER}/v2/orders`, {
      method: "POST",
      body: JSON.stringify({
        ...body, type: "market", client_order_id: id,
        time_in_force: body["symbol"]!.includes("/") ? "gtc" : "day",
      }),
    }));
  }
}

function order(raw: unknown): Order {
  const o = raw as Record<string, string | null>;
  return {
    id: o["id"]!, symbol: plain(o["symbol"]!), side: o["side"] as Order["side"],
    status: o["status"]!, filledQty: Number(o["filled_qty"] ?? 0),
    filledPrice: Number(o["filled_avg_price"] ?? 0),
  };
}
