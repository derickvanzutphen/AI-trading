/** A small client for Alpaca's market data and paper-trading account. */

import type { Bar } from "../core/intraday.ts";
import { type Asset, type Company, isCompany } from "../core/stocks.ts";

const DATA = "https://data.alpaca.markets";
/** Hard-coded: this project cannot reach a real-money account. */
const PAPER = "https://paper-api.alpaca.markets";
/** Symbols in one question about every company. */
const SWEEP = 1000;

export interface Account {
  equity: number;
  /** Cash that can buy anything, crypto included. */
  spendable: number;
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

export interface Listing extends Company { name: string }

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

const NEW_YORK = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York", hourCycle: "h23",
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});

export function newYork(ms: number): { day: string; time: string } {
  const p = Object.fromEntries(NEW_YORK.formatToParts(ms).map((x) => [x.type, x.value]));
  return { day: `${p["year"]}-${p["month"]}-${p["day"]}`, time: `${p["hour"]}:${p["minute"]}` };
}

/** The moment of a New York wall-clock time, summer time included. */
export function newYorkTime(day: string, time: string): number {
  const guess = Date.parse(`${day}T${time}:00Z`);
  const shown = newYork(guess);
  return 2 * guess - Date.parse(`${shown.day}T${shown.time}:00Z`);
}

export class Alpaca {
  /** Requests so far. The desk sets it back to zero every minute. */
  requests = 0;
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
      this.requests++;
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

  /** The middle of the best bid and ask, in real time. */
  async cryptoPrices(pairs: readonly string[]): Promise<Map<string, { price: number; at: number }>> {
    const { quotes } = await this.#call<{
      quotes: Record<string, { bp: number; ap: number; t: string }>;
    }>(`${DATA}/v1beta3/crypto/us/latest/quotes?symbols=${encodeURIComponent(pairs.join(","))}`);
    return new Map(Object.entries(quotes)
      .filter(([, q]) => q.bp > 0 && q.ap > 0)
      .map(([p, q]) => [p, { price: (q.bp + q.ap) / 2, at: Date.parse(q.t) }]));
  }

  /** Half-hour bars in regular hours. `sip` is the whole market, `iex` is live. */
  async halfHours(
    symbols: readonly string[], start: string, end: string | null, feed: "sip" | "iex",
  ): Promise<Map<string, Bar[]>> {
    const bars = await this.#bars("/v2/stocks/bars", {
      symbols: symbols.join(","), timeframe: "30Min", start, feed, adjustment: "all", ...(end && { end }),
    });
    return new Map(symbols.map((symbol) => [symbol, (bars[symbol] ?? []).flatMap((b) => {
      const opened = Date.parse(b.t);
      const { day, time } = newYork(opened);
      if (time < "09:30" || time >= "16:00") return [];
      const mark = newYork(opened + 30 * 60_000).time;
      return [{ day, mark, open: b.o, close: b.c, vwap: b.vw, volume: b.v }];
    })]));
  }

  /** Daily closes, adjusted for dividends and splits. */
  async stockDaily(symbols: readonly string[], start: string, end: string) {
    const bars = await this.#bars("/v2/stocks/bars", {
      symbols: symbols.join(","), timeframe: "1Day", start, end, feed: "sip", adjustment: "all",
    });
    return new Map(symbols.map((s) => [
      s, (bars[s] ?? []).map((b) => ({ day: b.t.slice(0, 10), close: b.c })),
    ]));
  }

  /** Latest trades in real time. The free plan sees one exchange, IEX, for every US stock. */
  async lastTrades(symbols: readonly string[]): Promise<Map<string, { price: number; at: number }>> {
    const { trades } = await this.#call<{ trades: Record<string, { p: number; t: string }> }>(
      `${DATA}/v2/stocks/trades/latest?feed=iex&symbols=${symbols.join(",")}`);
    return new Map(Object.entries(trades).map(([s, t]) => [s, { price: t.p, at: Date.parse(t.t) }]));
  }

  /**
   * Every US company that can be bought by the dollar, with what it takes to rank them. `before`
   * and `after` are the two trading days whose prices are compared. Dollars traded are counted by
   * the month, from the month of `since` on.
   */
  async companies(since: string, before: string, after: string, end: string): Promise<Listing[]> {
    const assets = await this.#call<(Asset & { tradable: boolean; fractionable: boolean })[]>(
      `${PAPER}/v2/assets?status=active&asset_class=us_equity`);
    const names = new Map(assets.filter((a) => a.tradable && a.fractionable && isCompany(a))
      .map((a) => [a.symbol, a.name]));
    const symbols = [...names.keys()].sort();
    const out: Listing[] = [];
    for (let i = 0; i < symbols.length; i += SWEEP) {
      const batch = symbols.slice(i, i + SWEEP).join(",");
      const ask = (timeframe: string, start: string, stop: string) => this.#bars("/v2/stocks/bars", {
        symbols: batch, timeframe, start, end: stop, feed: "sip", adjustment: "all",
      });
      const [months, first, last] = await Promise.all([
        ask("1Month", since, end), ask("1Day", before, before), ask("1Day", after, after),
      ]);
      for (const [symbol, bars] of Object.entries(months)) {
        const [from, to] = [first[symbol]?.[0]?.c, last[symbol]?.[0]?.c];
        if (!from || !to) continue;
        const dollars = bars.reduce((sum, b) => sum + b.vw * b.v, 0);
        out.push({ symbol, name: names.get(symbol)!, dollars, before: from, after: to });
      }
    }
    return out;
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
    const a = await this.#call<{ equity: string; non_marginable_buying_power: string }>(
      `${PAPER}/v2/account`);
    return { equity: Number(a.equity), spendable: Number(a.non_marginable_buying_power) };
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
