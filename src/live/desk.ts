/**
 * The live trading desk. `tick` runs once a minute, all day, every day.
 *
 * Every minute it reads the account and checks the risk limits. The crypto pod decides on each new
 * hour, and the day-trading pod on each half hour of the US session. Orders go out only when a
 * decision is due or the risk manager steps in.
 */

import type { Config } from "../config.ts";
import { type OrderPlan, planOrders } from "../core/book.ts";
import { type Outlook, outlook, step, warmUp, weigh } from "../core/crypto.ts";
import { choose, prepare, type Setup } from "../core/daytrade.ts";
import type { Bar, Side } from "../core/intraday.ts";
import { constrain } from "../core/risk.ts";
import type { Leg } from "../core/trend.ts";
import {
  type Alpaca, AlpacaError, type Clock, newYork, type Order, plain, type Position, type Quote,
} from "./alpaca.ts";
import { Books, settle, utcDay } from "./books.ts";
import type { Store } from "./store.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Don't act on a price older than this. */
const STALE = 10 * MINUTE;
/** Skip a purchase that the remaining cash has cut to less than this share of the account. */
const SMALLEST = 0.005;
/** A half-hour bar is usually ready within seconds. Look this often, this many milliseconds apart. */
const LOOKS = 4;
const PAUSE = 5000;

interface CryptoState {
  day: string;
  hour: number;
  coins: Record<string, { legs: Leg[]; view: Outlook; weight: number }>;
}

type Pod = "crypto" | "day";

interface DayState {
  day: string;
  /** For each signal: the last half hour that was decided on, or "close", and the side to be on. */
  markets: Record<string, { setup: Setup; mark: string; side: Side }>;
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
  readonly #books: Books;
  readonly #alpaca: Alpaca;
  readonly #config: Config;
  readonly #paused: boolean;
  readonly #wait: (ms: number) => Promise<void>;

  constructor(tools: Tools) {
    this.#store = tools.store;
    this.#books = new Books(tools.store, tools.config.limits, tools.config.run);
    this.#alpaca = tools.alpaca;
    this.#config = tools.config;
    this.#paused = tools.paused;
    this.#wait = tools.wait ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  }

  async tick(now: number): Promise<void> {
    const [account, positions, clock] = await Promise.all([
      this.#alpaca.account(), this.#alpaca.positions(), this.#alpaca.clock(),
    ]);
    const ruling = this.#books.update(now, account, positions);

    await this.#books.guard(now, "benchmarks", () => this.#benchmarks(now));
    const due: Record<Pod, boolean> = {
      crypto: await this.#books.guard(now, "crypto", () => this.#crypto(now)),
      day: await this.#books.guard(now, "day", () => this.#day(now, clock)),
    };
    if (this.#paused) return;

    const { bands, limits, day } = this.#config;
    const held = new Map(positions.map((p) => [p.symbol, p.value]));
    // A day trade keeps its size until it ends. A new one gets the money that the coins leave idle.
    const targets = constrain(this.#targets(held, account.equity), ruling.size, limits,
      (symbol) => (this.#pod(symbol) === "crypto" ? 1 : held.has(symbol) ? 0 : 2),
      (symbol) => (this.#pod(symbol) === "crypto" ? 1 : day.margin));
    const orders = planOrders(account.equity, held, targets, bands, limits.single)
      .filter((o) => clock.open || this.#pod(o.symbol) === "crypto")
      // Getting out never waits for the next decision. That covers a limit that was just hit and
      // a sale that failed a minute ago.
      .filter((o) => o.close || due[this.#pod(o.symbol)]);
    await this.#execute(now, orders, account.equity, positions);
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

    const quotes = await this.#alpaca.prices(rules.pairs);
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
    const { markets } = this.#config.day;
    if (!markets.length || !clock.open) return false;
    const { day, time } = newYork(now);
    let state = this.#store.get<DayState>("day");
    if (state?.day !== day || markets.some((m) => !state!.markets[m.signal])) {
      state = await this.#newSession(now, day);
      this.#store.set("day", state);
    }
    const all = Object.values(state.markets);
    if (now >= clock.closes - 5 * MINUTE) {
      if (all.every((m) => m.mark === "close")) return false;
      for (const market of all) Object.assign(market, { side: 0, mark: "close" });
      this.#store.set("day", state);
      return true;
    }

    const mark = `${time.slice(0, 2)}:${time.slice(3) < "30" ? "00" : "30"}`;
    const waiting = markets.map((m) => m.signal).filter((s) => state.markets[s]!.mark !== mark);
    if (mark <= "09:30" || !waiting.length) return false;
    const today = await this.#today(waiting, day, mark);
    const ready = waiting.filter((s) => today.has(s));
    const prices = ready.length ? await this.#alpaca.prices(ready) : new Map();
    for (const signal of ready) {
      const quote = prices.get(signal);
      if (!quote || now - quote.at > STALE) throw new Error(`no fresh price for ${signal}`);
      const market = state.markets[signal]!;
      market.side = choose(market.side, today.get(signal)!, quote.price, market.setup);
      market.mark = mark;
    }
    this.#store.set("day", state);
    // A bar can be a minute late. Only a longer wait is worth a warning.
    if (ready.length < waiting.length && Number(time.slice(3)) % 30 > 2) {
      throw new Error(`the ${mark} bar for ${waiting.filter((s) => !today.has(s)).join(" and ")} isn't out yet`);
    }
    return ready.length > 0;
  }

  async #newSession(now: number, day: string): Promise<DayState> {
    const { markets, noiseDays } = this.#config.day;
    const start = utcDay(now - 45 * DAY);
    const [history, closings] = await Promise.all([
      this.#alpaca.halfHours(markets.map((m) => m.signal), start, day), this.#alpaca.closings(start, day),
    ]);
    const state: DayState = { day, markets: {} };
    for (const market of markets) {
      // On a half day, the bars after the early close don't count.
      const past = history.get(market.signal)!.filter((b) => b.day < day && b.mark <= (closings.get(b.day) ?? ""));
      const setup = prepare(past, noiseDays, market);
      if (!setup) throw new Error(`not enough price history to day trade ${market.signal}`);
      state.markets[market.signal] = { setup, mark: "", side: 0 };
    }
    return state;
  }

  /** Today's bars up to a mark, for every signal whose latest bar is out. */
  async #today(signals: string[], day: string, mark: string): Promise<Map<string, Bar[]>> {
    for (let look = 1; ; look++) {
      const bars = await this.#alpaca.halfHours(signals, day);
      const out = new Map(signals.map((s) => [s, bars.get(s)!.filter((b) => b.day === day && b.mark <= mark)] as const)
        .filter(([, b]) => b.at(-1)?.mark === mark));
      if (out.size === signals.length || look === LOOKS) return out;
      await this.#wait(PAUSE);
    }
  }

  // Orders

  #pod(symbol: string): Pod {
    return this.#config.crypto.pairs.some((p) => plain(p) === symbol) ? "crypto" : "day";
  }

  /** Target weights of both pods, keyed by symbol without a slash. */
  #targets(held: ReadonlyMap<string, number>, equity: number): Map<string, number> {
    const { crypto, day } = this.#config;
    const targets = new Map<string, number>();
    const coins = this.#store.get<CryptoState>("crypto")?.coins ?? {};
    for (const pair of crypto.pairs) {
      if (coins[pair]) targets.set(plain(pair), coins[pair].weight * crypto.share);
    }
    const session = this.#store.get<DayState>("day");
    for (const { signal, up, down } of day.markets) {
      const market = session?.markets[signal];
      if (!market) continue;
      for (const [fund, side] of [[up, 1], [down, -1]] as const) {
        const now = held.get(fund);
        targets.set(fund, market.side !== side ? 0 : now ? now / equity : market.setup.weight);
      }
    }
    return targets;
  }

  async #execute(
    now: number, orders: OrderPlan[], equity: number, positions: Position[],
  ): Promise<void> {
    if (!orders.length) return;
    const name = (symbol: string) => this.#config.crypto.pairs.find((p) => plain(p) === symbol) ?? symbol;
    // Prices just before the orders go out, to measure afterwards what each trade really cost.
    // Measuring must never hold up an order.
    let screen = new Map<string, Quote>();
    await this.#books.guard(now, "prices", async () => {
      screen = await this.#alpaca.prices(orders.map((o) => name(o.symbol)));
      return true;
    });
    // The same minute can never send the same order twice, even after a crash and a retry.
    const slot = Math.floor(now / MINUTE);
    // Sales go first and are given time to fill, because their cash pays for the purchases.
    for (const side of ["sell", "buy"] as const) {
      const planned = orders.filter((o) => o.side === side);
      if (!planned.length) continue;
      let { cash, settled } = side === "buy" ? await this.#alpaca.account() : { cash: 0, settled: 0 };
      const sent: { order: Order; value: number }[] = [];
      for (const { symbol, close, value: wanted } of planned) {
        const pod = this.#pod(symbol);
        // Coins need settled money of the desk's own. A day trade may borrow until the close, with
        // some room to spare, because Alpaca keeps a reserve for a price that moves.
        const own = pod === "crypto" ? 0.99 * Math.min(cash, settled) : 0.96 * cash;
        let value = side === "sell" ? wanted : Math.min(wanted, pod === "crypto" ? own : own / this.#config.day.margin);
        if (side === "buy" && value < equity * SMALLEST) continue;
        const id = `${this.#config.run}-${slot}-${symbol}-${side}`;
        try {
          let order: Order | null;
          if (close) order = await this.#alpaca.close(symbol);
          else if (side === "sell") order = await this.#alpaca.sell(name(symbol), value, id);
          else ({ order, value } = await this.#buy(now, name(symbol), value, own, id));
          this.#store.set(`refused:${symbol}`, null);
          if (!order) continue;
          sent.push({ order: { ...order, symbol }, value });
          cash -= value;
          settled -= value;
        } catch (error) {
          if (!(error instanceof AlpacaError)) throw error;
          if (this.#store.get(`refused:${symbol}`) === error.message) continue;
          this.#store.set(`refused:${symbol}`, error.message);
          this.#store.log(now, "warning", `Order to ${side} ${symbol} was refused. ${error.message}`);
        }
      }
      const filled = await settle(this.#alpaca, sent.map((s) => s.order), this.#wait);
      sent.forEach(({ order: { symbol }, value }, i) => {
        this.#books.trade(now, { ...filled[i]!, side }, screen.get(name(symbol))?.price, {
          pod: this.#pod(symbol), symbol: name(symbol), weight: value / equity,
          gain: side === "sell" ? positions.find((p) => p.symbol === symbol)?.gain ?? null : null,
        });
      });
    }
  }

  /** Buy, partly on loan if need be. On wild days Alpaca lends less, and then it buys without a loan. */
  async #buy(
    now: number, symbol: string, value: number, own: number, id: string,
  ): Promise<{ order: Order; value: number }> {
    try {
      return { order: await this.#alpaca.buy(symbol, value, id), value };
    } catch (error) {
      if (!(error instanceof AlpacaError && error.status === 403 && value > own)) throw error;
      this.#store.log(now, "warning", `Alpaca didn't lend for ${symbol}, so the day trade is smaller. ${error.message}`);
      return { order: await this.#alpaca.buy(symbol, own, `${id}-own`), value: own };
    }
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

  /** Everything the website shows. */
  state(now: number) {
    const crypto = this.#store.get<CryptoState>("crypto");
    const session = this.#store.get<DayState>("day");
    const page = this.#books.page(now);
    return {
      ...page, paused: this.#paused,
      crypto: crypto && {
        hour: crypto.hour * HOUR, lookbacks: this.#config.crypto.lookbacks,
        coins: Object.entries(crypto.coins).map(([pair, c]) => ({
          pair, legs: c.legs.map((l) => l.long), volatility: c.view.volatility,
          target: c.weight * this.#config.crypto.share,
        })),
      },
      day: this.#config.day.markets.map(({ signal, up, down }) => {
        const side = session?.markets[signal]?.side ?? 0;
        return { signal, side, held: page.holdings.some((h) => h.symbol === (side === 1 ? up : down)) };
      }),
    };
  }
}

const BENCHMARKS = ["SPY", "QQQ", "DBMF", "KMLM"];
