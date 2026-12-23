/**
 * The live trading desk. `tick` runs once a minute, all day, every day.
 *
 * Every minute it reads the account and checks the risk limits. The crypto pod decides on each new
 * hour, the day-trading pod on each half hour of the US session, and the night pod just before the
 * close. Orders go out only when a decision is due or the risk manager steps in.
 */

import type { Config } from "../config.ts";
import { type OrderPlan, planOrders } from "../core/book.ts";
import { type Outlook, outlook, step, warmUp, weigh } from "../core/crypto.ts";
import { choose, prepare, type Setup } from "../core/daytrade.ts";
import type { Bar, Side } from "../core/intraday.ts";
import { nightWeight } from "../core/night.ts";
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
/** Day trades end this long before the close, and then the night pod buys. */
const EVENING = 5 * MINUTE;
/** New York time from which the night pod sells, and the time of the first day trade. */
const MORNING = "09:35";
const FIRST = "10:00";

interface CryptoState {
  day: string;
  hour: number;
  coins: Record<string, { legs: Leg[]; view: Outlook; weight: number }>;
}

type Pod = "crypto" | "day" | "night";
type Owner = (symbol: string) => Pod;

interface DayState {
  day: string;
  /** For each signal: the last half hour that was decided on, or "close", and the side to be on. */
  markets: Record<string, { setup: Setup; mark: string; side: Side }>;
}

interface NightState {
  /** The session at the end of which it decided. */
  day: string;
  weight: number;
}

/** What the account was worth when a version of the rules took over. */
interface Start { at: number; equity: number }

export interface Tools {
  store: Store;
  alpaca: Alpaca;
  config: Config;
  /** Set PAUSED=true in Cloudflare to stop all trading without touching the code. */
  paused: boolean;
  /** Every version of the rules that has traded, oldest first. */
  versions?: readonly { since: string }[];
  wait?: (ms: number) => Promise<void>;
}

export class Desk {
  readonly #store: Store;
  readonly #books: Books;
  readonly #alpaca: Alpaca;
  readonly #config: Config;
  readonly #paused: boolean;
  readonly #versions: readonly { since: string }[];
  readonly #wait: (ms: number) => Promise<void>;

  constructor(tools: Tools) {
    this.#store = tools.store;
    this.#books = new Books(tools.store, tools.config.limits, tools.config.run);
    this.#alpaca = tools.alpaca;
    this.#config = tools.config;
    this.#paused = tools.paused;
    this.#versions = tools.versions ?? [];
    this.#wait = tools.wait ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  }

  async tick(now: number): Promise<void> {
    const [account, positions, clock] = await Promise.all([
      this.#alpaca.account(), this.#alpaca.positions(), this.#alpaca.clock(),
    ]);
    const ruling = this.#books.update(now, account, positions);
    this.#noteVersion(now, account.equity);
    const held = new Map(positions.map((p) => [p.symbol, p.value]));

    await this.#books.guard(now, "benchmarks", () => this.#benchmarks(now));
    const due: Record<Pod, boolean> = {
      crypto: await this.#books.guard(now, "crypto", () => this.#crypto(now)),
      day: await this.#books.guard(now, "day", () => this.#day(now, clock)),
      night: await this.#books.guard(now, "night", () => this.#night(now, clock, held)),
    };
    if (this.#paused) return;

    const { bands, limits, day } = this.#config;
    const pod = this.#owner(now, clock);
    // A trade in a fund keeps its size until it ends. A new one gets the money that the coins leave idle.
    const targets = constrain(this.#targets(now, clock, held, account.equity), ruling.size, limits,
      (symbol) => (pod(symbol) === "crypto" ? 1 : held.has(symbol) ? 0 : 2),
      (symbol) => (pod(symbol) === "day" ? day.margin : 1));
    const orders = planOrders(account.equity, held, targets, bands, limits.single)
      .filter((o) => clock.open || pod(o.symbol) === "crypto")
      // Getting out never waits for the next decision. That covers a limit that was just hit and
      // a sale that failed a minute ago.
      .filter((o) => o.close || due[pod(o.symbol)]);
    await this.#execute(now, orders, account.equity, positions, pod);
  }

  /** Write down what the account was worth when a version of the rules took over. */
  #noteVersion(now: number, equity: number) {
    const known = this.#store.get<Record<string, Start>>("versions") ?? {};
    const latest = this.#versions.at(-1)?.since;
    if (!latest || known[latest]) return;
    // The desk had changed before it kept this list. Its history by the minute still has those moments.
    for (const { since } of this.#versions) {
      const from = Date.parse(since);
      const then = this.#store.equitySince(from).find((p) => p.at < from + HOUR);
      if (!known[since] && then) known[since] = { at: then.at, equity: then.value };
    }
    this.#store.set("versions", { ...known, [latest]: { at: now, equity } });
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
    if (now >= clock.closes - EVENING) {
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

  // Nights

  async #night(now: number, clock: Clock, held: ReadonlyMap<string, number>): Promise<boolean> {
    const { night: rules, day: { markets } } = this.#config;
    const { day } = newYork(now);
    const left = clock.closes - now;
    // An order that arrives after the close would wait for the next morning.
    if (!clock.open || left > EVENING || left < MINUTE || this.#store.get<NightState>("night")?.day === day) return false;
    // Day trades may have borrowed, so they have to be out first.
    if ([rules.fund, ...markets.flatMap((m) => [m.up, m.down])].some((fund) => held.has(fund))) return false;

    const [history, quotes] = await Promise.all([
      this.#alpaca.stockDaily([rules.signal], utcDay(now - 1.6 * rules.average * DAY), now), this.#alpaca.prices([rules.signal]),
    ]);
    const quote = quotes.get(rules.signal);
    if (!quote || now - quote.at > STALE) throw new Error(`no fresh price for ${rules.signal}`);
    const closes = history.get(rules.signal)!.filter((b) => b.day < day).map((b) => b.close);
    if (closes.length < rules.average) throw new Error(`not enough price history to hold ${rules.fund} at night`);
    this.#store.set("night", { day, weight: nightWeight(closes, quote.price, rules) });
    return true;
  }

  // Orders

  /** The pod that a position belongs to. Both fund pods can own the fund that rises with the Nasdaq, but never at the same time. */
  #owner(now: number, clock: Clock): Owner {
    const { crypto, night } = this.#config;
    const { day, time } = newYork(now);
    const coins = new Set(crypto.pairs.map(plain));
    const dark = !clock.open || time < FIRST || this.#store.get<NightState>("night")?.day === day;
    return (symbol) => (coins.has(symbol) ? "crypto" : dark && symbol === night.fund ? "night" : "day");
  }

  /** Target weights of all pods, keyed by symbol without a slash. */
  #targets(now: number, clock: Clock, held: ReadonlyMap<string, number>, equity: number): Map<string, number> {
    const { crypto, day, night: { fund } } = this.#config;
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
        const value = held.get(fund);
        targets.set(fund, market.side !== side ? 0 : value ? value / equity : market.setup.weight);
      }
    }
    if (this.#owner(now, clock)(fund) === "night") {
      const night = this.#store.get<NightState>("night");
      const today = newYork(now);
      const over = clock.open && today.time >= MORNING && night?.day !== today.day;
      targets.set(fund, over ? 0 : (held.get(fund) ?? 0) / equity || (night?.weight ?? 0));
    }
    return targets;
  }

  async #execute(
    now: number, orders: OrderPlan[], equity: number, positions: Position[], owner: Owner,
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
        const pod = owner(symbol);
        // Coins need settled money of the desk's own. A day trade may borrow until the close, with
        // some room to spare, because Alpaca keeps a reserve for a price that moves.
        const own = pod === "day" ? 0.96 * cash : 0.99 * (pod === "crypto" ? Math.min(cash, settled) : cash);
        let value = side === "sell" ? wanted : Math.min(wanted, pod === "day" ? own / this.#config.day.margin : own);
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
          pod: owner(symbol), symbol: name(symbol), weight: value / equity,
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
      this.#alpaca.stockDaily(BENCHMARKS, start, now),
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
    const night = this.#store.get<NightState>("night");
    const { signal, fund } = this.#config.night;
    const page = this.#books.page(now);
    const holds = (symbol: string) => page.holdings.some((h) => h.symbol === symbol);
    const traded = Object.values(session?.markets ?? {}).some((m) => m.side);
    return {
      ...page, paused: this.#paused, versions: this.#store.get<Record<string, Start>>("versions") ?? {},
      crypto: crypto && {
        hour: crypto.hour * HOUR, lookbacks: this.#config.crypto.lookbacks,
        coins: Object.entries(crypto.coins).map(([pair, c]) => ({
          pair, legs: c.legs.map((l) => l.long), volatility: c.view.volatility,
          target: c.weight * this.#config.crypto.share,
        })),
      },
      day: this.#config.day.markets.map(({ signal, up, down }) => {
        const side = session?.markets[signal]?.side ?? 0;
        return { signal, side, held: holds(side === 1 ? up : down) };
      }),
      /** Whether the last evening's look said to own the market at night, and whether it does right now. */
      night: { signal, on: night && night.weight > 0, held: !traded && holds(fund) },
    };
  }
}

const BENCHMARKS = ["SPY", "QQQ", "DBMF", "KMLM"];
