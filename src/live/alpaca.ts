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
  /** Next open and next close, in milliseconds. */
  opens: number;
  closes: number;
}

export interface Position {
  /** Written without a slash. */
  symbol: string;
  /** Written as in market data, such as BTC/USD. */
  name: string;
  /** Market value in dollars. Below zero for a bet on a fall. */
  value: number;
  /** Profit or loss since it was bought, as a share of what it cost. */
  gain: number;
}

export interface Quote { price: number; at: number }

/** What a trader sees at a glance. */
export interface View extends Quote {
  /** The last close before today. */
  before: number;
  /** Distance between the best bid and the best ask, as a share of the price. */
  spread: number;
  /** Dollars traded on the busier one of the last two days, across the whole market. */
  dollars: number;
}

export interface Candle { at: number; open: number; high: number; low: number; close: number; volume: number }

export interface Article { at: number; symbols: string[]; headline: string; text: string }

export interface Asset {
  name: string;
  tradable: boolean;
  /** Whether it can be sold short without a fee. */
  shortable: boolean;
  /** Whether a part of a share can be bought. */
  divisible: boolean;
}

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
  h: number;
  l: number;
  c: number;
  vw: number;
  v: number;
}

interface Snapshot {
  latestTrade?: { t: string; p: number };
  latestQuote?: { t: string; bp: number; ap: number };
  dailyBar?: RawBar;
  prevDailyBar?: RawBar;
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
export const isCoin = (symbol: string): boolean => symbol.includes("/");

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
      const text = await r.text();
      if (attempt === attempts || (r.status !== 429 && r.status < 500)) {
        throw new AlpacaError(r.status, text.match(/"message":\s*"([^"]+)"/)?.[1] ?? text.slice(0, 300));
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

  /**
   * Prices, spreads and turnover of many symbols at once. The price is live. For stocks it comes from
   * IEX, while turnover comes from the whole market with a delay of 15 minutes.
   */
  async views(symbols: readonly string[], now: number): Promise<Map<string, View>> {
    const coins = symbols.filter(isCoin).join(",");
    const stocks = symbols.filter((s) => !isCoin(s)).join(",");
    const none: Record<string, Snapshot> = {};
    const stock = (feed: string) => stocks
      ? this.#call<Record<string, Snapshot>>(`${DATA}/v2/stocks/snapshots?feed=${feed}&symbols=${stocks}`) : none;
    const [live, market, pairs] = await Promise.all([
      stock("iex"), stock("delayed_sip"),
      coins ? this.#call<{ snapshots: Record<string, Snapshot> }>(
        `${DATA}/v1beta3/crypto/us/snapshots?symbols=${encodeURIComponent(coins)}`) : { snapshots: none },
    ]);
    const today = newYork(now).day;
    const out = new Map<string, View>();
    for (const symbol of symbols) {
      const coin = isCoin(symbol);
      const [near, far] = coin ? [pairs.snapshots[symbol], pairs.snapshots[symbol]] : [live[symbol], market[symbol]];
      const [bar, last] = [far?.dailyBar, far?.prevDailyBar];
      const trades = [near?.latestTrade, far?.latestTrade].flatMap((t) => (t ? [{ price: t.p, at: Date.parse(t.t) }] : []));
      const quotes = [near?.latestQuote, far?.latestQuote].flatMap((q) =>
        q && q.bp > 0 && q.ap > 0 ? [{ price: (q.bp + q.ap) / 2, at: Date.parse(q.t), spread: (2 * (q.ap - q.bp)) / (q.ap + q.bp) }] : []);
      const latest = coin ? quotes[0] : trades.sort((a, b) => b.at - a.at)[0];
      if (!bar || !last || !latest) continue;
      out.set(symbol, {
        price: latest.price, at: latest.at,
        // Before the first trade of a day, the latest bar is still the one of the day before.
        before: coin || bar.t.slice(0, 10) === today ? last.c : bar.c,
        spread: Math.min(...quotes.map((q) => q.spread), 1),
        dollars: Math.max(bar.v * bar.vw, last.v * last.vw),
      });
    }
    return out;
  }

  /** The latest bars of one symbol, oldest first. Those of stocks cover the whole market and are 15 minutes late. */
  async chart(symbol: string, timeframe: string, start: string, count: number): Promise<Candle[]> {
    const page = await this.#call<{ bars: Record<string, RawBar[]> | null }>(
      `${DATA}${isCoin(symbol) ? "/v1beta3/crypto/us" : "/v2/stocks"}/bars?${new URLSearchParams({
        symbols: symbol, timeframe, start, limit: `${count}`, sort: "desc",
        ...(isCoin(symbol) ? {} : { feed: "sip", adjustment: "all" }),
      })}`);
    return (page.bars?.[symbol] ?? []).reverse().map((b) => ({
      at: Date.parse(b.t), open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v,
    }));
  }

  /** News, latest first. */
  async news(since: number, symbols: readonly string[] = [], limit = 50): Promise<Article[]> {
    const { news } = await this.#call<{
      news: { created_at: string; symbols: string[]; headline: string; summary: string; content: string }[];
    }>(`${DATA}/v1beta1/news?${new URLSearchParams({
      start: new Date(since).toISOString(), limit: `${limit}`, include_content: "true",
      ...(symbols.length ? { symbols: symbols.map(plain).join(",") } : {}),
    })}`);
    return news.map((n) => ({
      at: Date.parse(n.created_at), symbols: n.symbols, headline: n.headline,
      text: (n.content || n.summary).replace(/<[^>]*>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim(),
    }));
  }

  /** The hundred US stocks and funds with the most trades today. */
  async busiest(): Promise<string[]> {
    const list = await this.#call<{ most_actives: { symbol: string }[] }>(
      `${DATA}/v1beta1/screener/stocks/most-actives?by=trades&top=100`);
    return list.most_actives.map((s) => s.symbol);
  }

  // Paper account

  /** Null when Alpaca doesn't know the symbol. */
  async asset(symbol: string): Promise<Asset | null> {
    try {
      const a = await this.#call<{
        name: string; tradable: boolean; shortable: boolean; easy_to_borrow: boolean; fractionable: boolean;
      }>(`${PAPER}/v2/assets/${encodeURIComponent(symbol)}`);
      return {
        name: a.name, tradable: a.tradable, shortable: a.shortable && a.easy_to_borrow, divisible: a.fractionable,
      };
    } catch (error) {
      if (error instanceof AlpacaError && error.status === 404) return null;
      throw error;
    }
  }

  async clock(): Promise<Clock> {
    const c = await this.#call<{ is_open: boolean; next_open: string; next_close: string }>(`${PAPER}/v2/clock`);
    return { open: c.is_open, opens: Date.parse(c.next_open), closes: Date.parse(c.next_close) };
  }

  /** New York closing time of each trading day. Half days close at 13:00. */
  async closings(start: string, end: string): Promise<Map<string, string>> {
    const days = await this.#call<{ date: string; close: string }[]>(
      `${PAPER}/v2/calendar?start=${start}&end=${end}`);
    return new Map(days.map((d) => [d.date, d.close]));
  }

  async accountId(): Promise<string> {
    return (await this.#call<{ id: string }>(`${PAPER}/v2/account`)).id;
  }

  async account(): Promise<Account> {
    const a = await this.#call<{ equity: string; cash: string; non_marginable_buying_power: string }>(
      `${PAPER}/v2/account`);
    return { equity: Number(a.equity), cash: Number(a.cash), settled: Number(a.non_marginable_buying_power) };
  }

  async positions(): Promise<Position[]> {
    const rows = await this.#call<{
      symbol: string; asset_class: string; market_value: string; cost_basis: string; unrealized_pl: string;
    }[]>(`${PAPER}/v2/positions`);
    return rows.map((p) => {
      const symbol = plain(p.symbol);
      return {
        symbol, name: p.asset_class === "crypto" ? symbol.replace(/USD$/, "/USD") : symbol,
        value: Number(p.market_value), gain: Number(p.unrealized_pl) / Math.abs(Number(p.cost_basis)),
      };
    });
  }

  async buy(symbol: string, dollars: number, id: string): Promise<Order> {
    return this.#submit({ symbol, notional: dollars.toFixed(2), side: "buy" }, id);
  }

  async sell(symbol: string, dollars: number, id: string): Promise<Order> {
    return this.#submit({ symbol, notional: dollars.toFixed(2), side: "sell" }, id);
  }

  /** Trade whole shares. Selling more than the account holds is a bet on a fall. */
  async trade(symbol: string, side: Order["side"], shares: number, id: string): Promise<Order> {
    return this.#submit({ symbol, qty: `${shares}`, side }, id);
  }

  /** End a position, whichever way it bets. Null when there is none. */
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
