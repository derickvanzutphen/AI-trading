/**
 * The live trading desk. `tick` runs once a minute, all day, every day.
 *
 * Every minute it reads the account and checks the risk limits. The crypto pod decides on each new
 * hour, the day-trading pod on each half hour of the US session, and the stock pod once a month.
 * Orders go out only when a decision is due or the risk manager steps in.
 */

import type { Config } from "../config.ts";
import { type Bands, type OrderPlan, planOrders } from "../core/book.ts";
import { type Outlook, outlook, step, warmUp, weigh } from "../core/crypto.ts";
import { choose, holdings, prepare, type Setup } from "../core/daytrade.ts";
import type { Side } from "../core/intraday.ts";
import { assess, constrain, opening, type RiskState, type Ruling } from "../core/risk.ts";
import { calm, shortName, strongest } from "../core/stocks.ts";
import type { Leg } from "../core/trend.ts";
import {
  type Alpaca, AlpacaError, type Clock, newYork, type Order, plain, type Position,
} from "./alpaca.ts";
import type { Store } from "./store.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Don't act on a price older than this. */
const STALE = 10 * MINUTE;
/** Skip a purchase that the remaining cash has cut to less than this share of the account. */
const SMALLEST = 0.005;
/** Alpaca's fee for a market order on a coin. Stocks and funds are free of commission. */
const COIN_FEE = 0.0025;
/** Cloudflare's free plan allows 50 requests a minute. */
const REQUESTS = 48;
/** Prices before the orders, the cash that is left, and up to five looks at each side's fills. */
const AROUND_ORDERS = 13;
/** New York time at which the rush of the market's open is over. */
const SETTLED = "09:45";
/** How long the stock pod keeps trying to reach its new picks. */
const PATIENCE = 30 * MINUTE;

interface CryptoState {
  day: string;
  hour: number;
  coins: Record<string, { legs: Leg[]; view: Outlook; weight: number }>;
}

interface StockState {
  /** New York day of the last look at the market, and month of the last choice. */
  day: string;
  month: string;
  /** Whether the S&P 500 is above its long average. */
  calm: boolean;
  picks: string[];
  /** Until this moment, orders go out to get from the old picks to the new ones. */
  until: number;
}

type Pod = "crypto" | "day" | "stocks";

/** One line of the holdings on the website. */
interface Holding {
  symbol: string;
  /** Share of the account. */
  weight: number;
  /** Profit or loss since it was bought. */
  gain: number;
  since: number;
}

interface DayState {
  day: string;
  /** The last half hour that was decided on, or "close". */
  mark: string;
  markets: Record<string, { setup: Setup; side: Side }>;
}

export interface Tools {
  store: Store;
  alpaca: Alpaca;
  config: Config;
  /** Set PAUSED=true in Cloudflare to stop all trading without touching the code. */
  paused: boolean;
  wait?: (ms: number) => Promise<void>;
}

export class Desk {
  readonly #store: Store;
  readonly #alpaca: Alpaca;
  readonly #config: Config;
  readonly #paused: boolean;
  readonly #wait: (ms: number) => Promise<void>;

  constructor(tools: Tools) {
    this.#store = tools.store;
    this.#alpaca = tools.alpaca;
    this.#config = tools.config;
    this.#paused = tools.paused;
    this.#wait = tools.wait ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  }

  async tick(now: number): Promise<void> {
    this.#alpaca.requests = 0;
    const [account, positions, clock] = await Promise.all([
      this.#alpaca.account(), this.#alpaca.positions(), this.#alpaca.clock(),
    ]);
    const day = utcDay(now);
    const ruling = assess(this.#riskState(day, account.equity), day, account.equity, this.#config.limits);
    for (const event of ruling.events) {
      this.#store.log(now, ruling.state.stopped ? "critical" : "warning", event);
    }
    this.#store.set("ruling", ruling);
    this.#store.addEquity(now, account.equity);
    this.#store.setDay(day, account.equity);
    this.#store.set("heartbeat", now);
    const before = this.#store.get<Holding[]>("holdings") ?? [];
    this.#store.set("holdings", positions.map(({ symbol, value, gain }): Holding => ({
      symbol, weight: value / account.equity, gain,
      since: before.find((h) => h.symbol === symbol)?.since ?? now,
    })));

    await this.#guard(now, "benchmarks", () => this.#benchmarks(now));
    const held = new Map(positions.map((p) => [p.symbol, p.value]));
    const due: Record<Pod, boolean> = {
      crypto: await this.#guard(now, "crypto", () => this.#crypto(now)),
      day: await this.#guard(now, "day", () => this.#day(now, clock)),
      stocks: await this.#guard(now, "stocks", () => this.#stocks(now, clock, held)),
    };
    if (this.#paused) return;

    const { bands, limits, stocks } = this.#config;
    // Day trades use idle cash. They never push out a coin or a stock.
    const targets = constrain(this.#targets(now, held, account.equity), ruling.size, limits,
      (symbol) => this.#pod(symbol) === "day");
    const plan = (pods: Pod[], within: Bands) => {
      const [own, wanted] = [held, targets].map((m) =>
        new Map([...m].filter(([symbol]) => pods.includes(this.#pod(symbol)))));
      return planOrders(account.equity, own!, wanted!, within, limits.single);
    };
    const orders = [...plan(["crypto", "day"], bands), ...plan(["stocks"], stocks.bands)]
      .filter((o) => clock.open || this.#pod(o.symbol) === "crypto")
      // Getting out never waits for the next decision. That covers a limit that was just hit and
      // a sale that failed a minute ago.
      .filter((o) => o.close || due[this.#pod(o.symbol)]);
    await this.#execute(now, orders, account.equity, positions);
  }

  #riskState(day: string, equity: number): RiskState {
    if (this.#store.get<number>("run") !== this.#config.run) {
      this.#store.set("run", this.#config.run);
      this.#store.set("start", { day, equity });
      return opening(day, equity);
    }
    return this.#store.get<Ruling>("ruling")?.state ?? opening(day, equity);
  }

  /** One pod's trouble must not stop the risk checks or the other pod. */
  async #guard(now: number, name: string, work: () => Promise<boolean>): Promise<boolean> {
    try {
      const done = await work();
      this.#store.set(`trouble:${name}`, null);
      return done;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // The same problem every minute is one event, not sixty.
      if (this.#store.get(`trouble:${name}`) !== message) {
        this.#store.log(now, "warning", `${name}: ${message}`);
        this.#store.set(`trouble:${name}`, message);
      }
      return false;
    }
  }

  // Crypto

  async #crypto(now: number): Promise<boolean> {
    const rules = this.#config.crypto;
    if (!rules.share) return false;
    const hour = Math.floor(now / HOUR);
    const day = utcDay(now);
    let state = this.#store.get<CryptoState>("crypto");
    if (state?.hour === hour) return false;
    if (state?.day !== day) state = await this.#newCryptoDay(now, state);

    const quotes = await this.#alpaca.cryptoPrices(rules.pairs);
    for (const pair of rules.pairs) {
      const quote = quotes.get(pair);
      if (!quote || now - quote.at > STALE) throw new Error(`no fresh price for ${pair}`);
    }
    const coins = rules.pairs.map((pair) => state.coins[pair]!);
    rules.pairs.forEach((pair, i) => {
      coins[i]!.legs = step(coins[i]!.legs, coins[i]!.view, quotes.get(pair)!.price);
    });
    weigh(coins, rules).forEach((weight, i) => {
      coins[i]!.weight = weight;
    });
    this.#store.set("crypto", { ...state, day, hour });
    return true;
  }

  async #newCryptoDay(now: number, old: CryptoState | null): Promise<CryptoState> {
    const { pairs, ...rules } = this.#config.crypto;
    const today = utcDay(now);
    const start = utcDay(now - 2.2 * Math.max(...rules.lookbacks) * DAY);
    const history = await this.#alpaca.cryptoDaily(pairs, start, today);
    const coins: CryptoState["coins"] = {};
    for (const pair of pairs) {
      const closes = history.get(pair)!.filter((b) => b.day < today);
      if (closes.at(-1)?.day !== utcDay(now - DAY)) {
        throw new Error(`yesterday's close for ${pair} isn't out yet`);
      }
      const prices = closes.map((b) => b.close);
      const view = outlook(prices, rules);
      coins[pair] = { legs: old?.coins[pair]?.legs ?? warmUp(prices, rules), view, weight: 0 };
    }
    return { day: today, hour: -1, coins };
  }

  // Day trading

  async #day(now: number, clock: Clock): Promise<boolean> {
    const rules = this.#config.day;
    if (!rules.share || !clock.open) return false;
    const signals = rules.markets.map((m) => m.signal);
    const { day, time } = newYork(now);
    let state = this.#store.get<DayState>("day");
    if (state?.day !== day) {
      const start = utcDay(now - 45 * DAY);
      const [history, closings] = await Promise.all([
        this.#alpaca.halfHours(signals, start, day, "sip"), this.#alpaca.closings(start, day),
      ]);
      const markets: DayState["markets"] = {};
      for (const signal of signals) {
        // On a half day, trading after the early close doesn't count.
        const past = history.get(signal)!.filter((b) => b.day < day && b.mark <= (closings.get(b.day) ?? ""));
        const setup = prepare(past, rules);
        if (!setup) throw new Error(`not enough price history to day trade ${signal}`);
        markets[signal] = { setup, side: 0 };
      }
      state = { day, mark: "", markets };
      this.#store.set("day", state);
    }

    if (now >= clock.closes - 5 * MINUTE) {
      if (state.mark === "close") return false;
      for (const market of Object.values(state.markets)) market.side = 0;
      this.#store.set("day", { ...state, mark: "close" });
      return true;
    }
    const mark = `${time.slice(0, 2)}:${time.slice(3) < "30" ? "00" : "30"}`;
    if (mark <= "09:30" || mark === state.mark) return false;
    const [bars, trades] = await Promise.all([
      this.#alpaca.halfHours(signals, day, null, "iex"), this.#alpaca.lastTrades(signals),
    ]);
    for (const signal of signals) {
      const today = bars.get(signal)!.filter((b) => b.day === day && b.mark <= mark);
      if (today.at(-1)?.mark !== mark) {
        // It often takes a few seconds. Only a longer wait is worth a warning.
        if (Number(time.slice(3)) % 30 < 3) return false;
        throw new Error(`the ${mark} bar for ${signal} isn't out yet`);
      }
      const trade = trades.get(signal);
      if (!trade || now - trade.at > STALE) throw new Error(`no fresh price for ${signal}`);
      const market = state.markets[signal]!;
      market.side = choose(market.side, today, trade.price, market.setup);
    }
    this.#store.set("day", { ...state, mark });
    return true;
  }

  // Stocks

  /** Looks at the market once a day and chooses again on the first trading day of a month. */
  async #stocks(now: number, clock: Clock, held: ReadonlyMap<string, number>): Promise<boolean> {
    const rules = this.#config.stocks;
    if (!rules.share || !clock.open) return false;
    const { day, time } = newYork(now);
    let state = this.#store.get<StockState>("stocks");
    if (state?.day !== day && time >= SETTLED) {
      const history = await this.#alpaca.stockDaily(
        [rules.market], utcDay(now - 2 * rules.from * DAY), utcDay(now - DAY));
      const past = history.get(rules.market)!.filter((b) => b.day < day);
      const up = calm(past.map((b) => b.close), rules.average);
      const month = day.slice(0, 7);
      const fresh = month !== state?.month;
      let picks = up && state ? state.picks : [];
      if (up && fresh) {
        const back = (days: number) => past.at(-1 - days)!.day;
        const all = await this.#alpaca.companies(
          `${back(62).slice(0, 7)}-01`, back(rules.from), back(rules.to), back(0));
        const chosen = strongest(all, rules);
        picks = chosen.map((c) => c.symbol);
        this.#store.set("names", {
          ...this.#store.get<Record<string, string>>("names"),
          ...Object.fromEntries(chosen.map((c) => [c.symbol, shortName(c.name)])),
        });
        this.#store.log(now, "info",
          `Ranked ${all.length} US companies and chose ${picks.length} for the month`);
      }
      const empty = !picks.some((symbol) => held.has(symbol));
      state = { day, month, calm: up, picks, until: picks.length && (fresh || empty) ? now + PATIENCE : 0 };
      this.#store.set("stocks", state);
    }
    return state !== null && now < state.until;
  }

  // Orders

  #pod(symbol: string): Pod {
    const { crypto, day } = this.#config;
    if (crypto.pairs.some((p) => plain(p) === symbol)) return "crypto";
    return day.markets.some((m) => m.up === symbol || m.down === symbol) ? "day" : "stocks";
  }

  /** Target weights of every pod, keyed by symbol without a slash. */
  #targets(now: number, held: ReadonlyMap<string, number>, equity: number): Map<string, number> {
    const { crypto, day, stocks } = this.#config;
    const targets = new Map<string, number>();
    const coins = this.#store.get<CryptoState>("crypto")?.coins ?? {};
    for (const pair of crypto.pairs) {
      if (coins[pair]) targets.set(plain(pair), coins[pair].weight * crypto.share);
    }
    const session = this.#store.get<DayState>("day");
    for (const market of day.markets) {
      const { setup, side } = session?.markets[market.signal] ?? { setup: null, side: 0 };
      if (!setup) continue;
      for (const [symbol, weight] of holdings(side, setup, market)) targets.set(symbol, weight * day.share);
    }
    // Between two choices a stock keeps the weight it has grown or shrunk to.
    const chosen = this.#store.get<StockState>("stocks");
    const picks = stocks.share && chosen ? chosen.picks : [];
    for (const [symbol, value] of held) {
      if (this.#pod(symbol) === "stocks") {
        targets.set(symbol, picks.includes(symbol) ? value / equity : 0);
      }
    }
    if (chosen && now < chosen.until) {
      for (const symbol of picks) targets.set(symbol, stocks.share / stocks.hold);
    }
    return targets;
  }

  async #execute(
    now: number, orders: OrderPlan[], equity: number, positions: Position[],
  ): Promise<void> {
    // What doesn't fit in this minute's requests goes out in the next one.
    const room = Math.max(0, REQUESTS - this.#alpaca.requests - AROUND_ORDERS);
    const batch = orders.sort((a, b) => Number(a.side === "buy") - Number(b.side === "buy")).slice(0, room);
    if (!batch.length) return;
    const screen = await this.#screen(now, batch);
    const name = (symbol: string) => this.#config.crypto.pairs.find((p) => plain(p) === symbol) ?? symbol;
    // The same minute can never send the same order twice, even after a crash and a retry.
    const slot = Math.floor(now / MINUTE);
    // Sales go first and are given time to fill, because their cash pays for the purchases.
    for (const side of ["sell", "buy"] as const) {
      const planned = batch.filter((o) => o.side === side);
      if (!planned.length) continue;
      let cash = side === "buy" ? (await this.#alpaca.account()).spendable * 0.99 : Infinity;
      const sent: { order: Order; value: number }[] = [];
      for (const { symbol, close, value: wanted } of planned) {
        const value = Math.min(wanted, cash);
        if (side === "buy" && value < equity * SMALLEST) continue;
        try {
          const order = close ? await this.#alpaca.close(symbol)
            : await this.#alpaca[side](name(symbol), value, `${this.#config.run}-${slot}-${symbol}-${side}`);
          this.#store.set(`refused:${symbol}`, null);
          if (!order) continue;
          sent.push({ order: { ...order, symbol }, value });
          cash -= value;
        } catch (error) {
          if (!(error instanceof AlpacaError)) throw error;
          if (this.#store.get(`refused:${symbol}`) === error.message) continue;
          this.#store.set(`refused:${symbol}`, error.message);
          this.#store.log(now, "warning", `Order to ${side} ${symbol} was refused. ${error.message}`);
        }
      }
      const filled = await this.#settle(sent.map((s) => s.order));
      sent.forEach(({ order: { symbol }, value }, i) => {
        const { id, status, filledPrice } = filled[i]!;
        const pod = this.#pod(symbol);
        const seen = screen.get(symbol);
        const slip = seen && filledPrice ? (side === "buy" ? 1 : -1) * (filledPrice / seen - 1) : null;
        this.#store.addTrade(id, {
          at: now, pod, symbol: name(symbol), side, weight: value / equity, status,
          gain: side === "sell" ? positions.find((p) => p.symbol === symbol)?.gain ?? null : null,
          cost: slip === null ? null : slip + (pod === "crypto" ? COIN_FEE : 0),
        });
      });
    }
  }

  /** Prices just before the orders go out, to measure afterwards what each trade really cost. */
  async #screen(now: number, orders: OrderPlan[]): Promise<Map<string, number>> {
    const symbols = orders.map((o) => o.symbol);
    const pairs = this.#config.crypto.pairs.filter((p) => symbols.includes(plain(p)));
    const others = symbols.filter((s) => this.#pod(s) !== "crypto");
    const seen = new Map<string, number>();
    // Measuring must never hold up an order.
    await this.#guard(now, "prices", async () => {
      const quotes = pairs.length ? await this.#alpaca.cryptoPrices(pairs) : [];
      const trades = others.length ? await this.#alpaca.lastTrades(others) : [];
      for (const [symbol, { price }] of [...quotes, ...trades]) seen.set(plain(symbol), price);
      return true;
    });
    return seen;
  }

  /** Wait a few seconds for the fills, and return the orders as they stand then. */
  async #settle(orders: Order[]): Promise<Order[]> {
    for (let i = 0; i < 5 && orders.some((o) => !FINAL.has(o.status)); i++) {
      await this.#wait(1000);
      const latest = await this.#alpaca.orders();
      orders = orders.map((o) => latest.get(o.id) ?? o);
    }
    return orders;
  }

  // Benchmarks

  /** Once a day, add yesterday's return of each benchmark next to the desk's own. */
  async #benchmarks(now: number): Promise<boolean> {
    const today = utcDay(now);
    if (now % DAY < HOUR || this.#store.get("benchmarked") === today) return false;
    const start = utcDay(now - 12 * DAY);
    const [stocks, coins] = await Promise.all([
      this.#alpaca.stockDaily(BENCHMARKS, start, utcDay(now - DAY)),
      this.#alpaca.cryptoDaily(["BTC/USD"], start, today),
    ]);
    const returns = new Map<string, Record<string, number>>();
    for (const [symbol, bars] of [...stocks, ["BTC", coins.get("BTC/USD")!] as const]) {
      bars.forEach((bar, i) => {
        if (!i || bar.day >= today) return;
        const row = returns.get(bar.day) ?? {};
        row[symbol] = bar.close / bars[i - 1]!.close - 1;
        returns.set(bar.day, row);
      });
    }
    for (const [day, row] of returns) this.#store.setBenchmarks(day, row);
    this.#store.prune(now - 35 * DAY);
    this.#store.set("benchmarked", today);
    return false;
  }

  /** Everything the website shows. No prices, because Alpaca's data can't be republished. */
  state(now: number) {
    const store = this.#store;
    const crypto = store.get<CryptoState>("crypto");
    const session = store.get<DayState>("day");
    const stocks = store.get<StockState>("stocks");
    const { state: risk, ...ruling } = store.get<Ruling>("ruling") ?? { state: null };
    const minutes = store.equitySince(now - DAY);
    const holdings = (store.get<Holding[]>("holdings") ?? []).sort((a, b) => b.weight - a.weight);
    const trades = store.trades(50);
    const names = store.get<Record<string, string>>("names") ?? {};
    const shown = new Set([...holdings, ...trades].map((x) => x.symbol));
    return {
      now, heartbeat: store.get<number>("heartbeat"), paused: this.#paused,
      start: store.get<{ day: string; equity: number }>("start"),
      equity: minutes.at(-1)?.value ?? null,
      risk: risk && { ...ruling, benched: risk.benched !== null, stopped: risk.stopped },
      limits: this.#config.limits,
      holdings, names: Object.fromEntries(Object.entries(names).filter(([symbol]) => shown.has(symbol))),
      crypto: crypto && {
        hour: crypto.hour * HOUR, lookbacks: this.#config.crypto.lookbacks,
        coins: Object.entries(crypto.coins).map(([pair, c]) => ({
          pair, legs: c.legs.map((l) => l.long), volatility: c.view.volatility,
          target: c.weight * this.#config.crypto.share,
        })),
      },
      day: {
        share: this.#config.day.share,
        ...(session && { day: session.day, mark: session.mark }),
        markets: this.#config.day.markets.map((m) => ({ ...m, side: session?.markets[m.signal]?.side ?? 0 })),
      },
      stocks: {
        share: this.#config.stocks.share, universe: this.#config.stocks.universe,
        ...(stocks && { month: stocks.month, calm: stocks.calm, picks: stocks.picks }),
      },
      days: store.days(),
      today: minutes.filter((_, i) => i % 5 === 0 || i === minutes.length - 1),
      trades, totals: store.tradeTotals(), events: store.events(30),
    };
  }
}

const BENCHMARKS = ["SPY", "QQQ", "DBMF", "KMLM"];
const FINAL = new Set(["filled", "canceled", "expired", "rejected"]);
const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
