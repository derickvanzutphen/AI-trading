/**
 * The AI trader: a language model with a paper account of its own.
 *
 * Every minute a check without the model keeps the books, obeys the risk manager and watches stops,
 * goals and alarms. When it is time, the model gets a look: it reads the market, asks for more,
 * trades, and says when it wants to look again. Every order passes the limits here first.
 */

import {
  type Alpaca, type Article, type Clock, isCoin, newYork, plain, type Position,
} from "../live/alpaca.ts";
import { Books, type Holding, settle, utcDay } from "../live/books.ts";
import type { Entry, Store } from "../live/store.ts";
import { line, type Past, past, pct, table } from "./figures.ts";
import { headlines } from "./headlines.ts";
import type { Message, Model, ToolCall } from "./model.ts";
import { BARS, PROMPT, TOOLS } from "./prompt.ts";
import { settings } from "./settings.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** A change in size smaller than this share of the account isn't worth an order. */
const SMALLEST = 0.005;
/** The stop of a position for which the model didn't choose one. */
const STOP = 0.08;
/** A look that takes longer than this has got stuck. */
const LONGEST = 12 * MINUTE;
/** Cloudflare allows 50 requests to other sites in one step. This many questions and orders always fit. */
const AT_ONCE = 4;
/** What a look is expected to cost before there is any experience, in dollars. */
const FIRST_GUESS = 0.004;
const OVERVIEW: Readonly<Record<string, string>> = {
  SPY: "S&P 500", QQQ: "Nasdaq-100", IWM: "small US companies", SMH: "chip makers", XLE: "energy companies",
  XLF: "banks", TLT: "long US government bonds", GLD: "gold", USO: "oil", VIXY: "VIX futures, which rise with fear",
  "BTC/USD": "Bitcoin", "ETH/USD": "Ether", "SOL/USD": "Solana",
};

interface Plan { name: string; stop: number; goal: number | null; why: string }
interface Alarm { symbol: string; above: number | null; below: number | null }
type Args = Record<string, unknown>;

/** One time that the model looks at the market. */
interface Look {
  began: number;
  clock: Clock;
  steps: number;
  messages: Message[];
  entry: Entry;
}

/** An order or a question that can't be carried out, with a reason that the model gets to read. */
class Refusal extends Error {}

export interface Tools {
  store: Store;
  alpaca: Alpaca;
  model: Model;
  paused: boolean;
  headlines?: typeof headlines;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}

export class Trader {
  readonly #store: Store;
  readonly #books: Books;
  readonly #alpaca: Alpaca;
  readonly #model: Model;
  readonly #paused: boolean;
  readonly #headlines: typeof headlines;
  readonly #now: () => number;
  readonly #wait: (ms: number) => Promise<void>;
  #checking = false;
  #look: Look | null = null;
  /** Stops and the model's own orders wait for each other. */
  #line: Promise<unknown> = Promise.resolve();

  constructor(tools: Tools) {
    this.#store = tools.store;
    this.#books = new Books(tools.store, settings.limits, settings.run);
    this.#alpaca = tools.alpaca;
    this.#model = tools.model;
    this.#paused = tools.paused;
    this.#headlines = tools.headlines ?? headlines;
    this.#now = tools.now ?? Date.now;
    this.#wait = tools.wait ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  }

  /** Once a minute, also while the model is looking. True means that a look has begun: call `step` until it is over. */
  async tick(): Promise<boolean> {
    if (this.#checking) return false;
    this.#checking = true;
    try {
      const now = this.#now();
      const { due, clock } = await this.#check(now);
      if (this.#look && now - this.#look.began > LONGEST) this.#close(this.#look);
      if (!due || this.#look) return false;
      this.#look = { began: now, clock, steps: 0, messages: [], entry: { at: now, by: "model", comment: "", trades: [], cost: 0 } };
      // Written down first, so a look that breaks is tried again in half an hour and not every minute.
      this.#store.set("next", now + 30 * MINUTE);
      return true;
    } finally {
      this.#checking = false;
    }
  }

  /** The next part of a look. False when it is over. */
  async step(): Promise<boolean> {
    const look = this.#look;
    if (!look) return false;
    const part = look.messages.length ? "AI trader" : "AI trader, reading the market";
    const more = await this.#books.guard(this.#now(), part, () => this.#think(look));
    if (!more) this.#close(look);
    return more;
  }

  #close(look: Look): void {
    if (look.entry.cost || look.entry.trades.length) this.#store.addEntry(look.entry);
    if (this.#look === look) this.#look = null;
  }

  // The check, without the model

  async #check(now: number): Promise<{ due: boolean; clock: Clock }> {
    const [account, positions, clock] = await Promise.all([
      this.#alpaca.account(), this.#alpaca.positions(), this.#alpaca.clock(),
    ]);
    const ruling = this.#books.update(now, account, positions);
    if (this.#store.get("opened") === null) this.#store.set("opened", now);
    if (now % DAY < HOUR) this.#store.prune(now - 35 * DAY);
    const nothing = { due: false, clock };
    if (this.#paused) return nothing;

    const plans = this.#plans();
    for (const p of positions) {
      if (!clock.open && !isCoin(p.name)) continue;
      const { stop, goal } = plans[p.symbol] ?? unplanned(p);
      const by = !ruling.size ? "limit" : p.gain <= -stop ? "stop" : goal !== null && p.gain >= goal ? "goal" : null;
      if (!by) continue;
      await this.#books.guard(now, `closing ${p.name}`, () => this.#inLine(async () => {
        const trade = await this.#end(now, p, account.equity, "");
        if (trade) this.#store.addEntry({ at: now, by, comment: "", trades: [trade], cost: 0 });
        return true;
      }));
    }
    if (!ruling.size) return nothing;
    await this.#books.guard(now, "alarms", () => this.#ring(clock));
    const woken = this.#store.get<string[]>("woken") ?? [];
    const time = now >= (this.#store.get<number>("next") ?? 0) || woken.length > 0;
    return { due: time && this.#savings(now) >= this.#typical(), clock };
  }

  /** Wake the model for every alarm that went off, and forget the alarm. */
  async #ring(clock: Clock): Promise<boolean> {
    const alarms = this.#store.get<Alarm[]>("alarms") ?? [];
    const awake = alarms.filter((a) => clock.open || isCoin(a.symbol));
    if (!awake.length) return false;
    const prices = await this.#alpaca.prices([...new Set(awake.map((a) => a.symbol))]);
    const rung = awake.filter((a) => rings(a, prices.get(a.symbol)?.price));
    if (!rung.length) return false;
    this.#store.set("alarms", alarms.filter((a) => !rung.includes(a)));
    this.#store.set("woken", rung.map((a) => `${a.symbol} is at ${prices.get(a.symbol)!.price}`));
    return true;
  }

  /** What the model may still spend. Every day adds the same amount. */
  #savings(now: number): number {
    const days = (now - (this.#store.get<number>("opened") ?? now)) / DAY;
    return (days + 1) * settings.allowance - (this.#store.get<number>("spent") ?? 0);
  }

  /** What a look has cost lately. */
  #typical(): number {
    const costs = this.#store.diary(30).filter((e) => e.by === "model").slice(0, 10).map((e) => e.cost);
    return costs.length ? costs.reduce((a, b) => a + b, 0) / costs.length : FIRST_GUESS;
  }

  // The look, with the model

  /** One question to the model, and everything it asks for in its answer. */
  async #think(look: Look): Promise<boolean> {
    const { messages, entry } = look;
    if (!messages.length) {
      messages.push({ role: "system", content: PROMPT }, { role: "user", content: await this.#briefing(look) });
      return true;
    }
    look.steps++;
    const { message, cost } = await this.#model.ask(messages, TOOLS);
    entry.cost += cost;
    this.#store.set("spent", (this.#store.get<number>("spent") ?? 0) + cost);
    messages.push(message);
    const calls = message.tool_calls ?? [];
    // An answer without a tool ends the look too.
    if (!calls.length) entry.comment ||= publish(message.content, 500);
    let done = !calls.length;
    for (const [i, call] of calls.entries()) {
      const answer = i < AT_ONCE ? await this.#use(look, call) : `Not done: ask for ${AT_ONCE} things at once at most`;
      done ||= call.function.name === "finish" && !answer.startsWith("Not done");
      messages.push({ role: "tool", tool_call_id: call.id, content: answer });
    }
    if (look.steps === settings.steps - 1) messages.push({ role: "user", content: "You have one step left. Call finish now." });
    return !done && look.steps < settings.steps;
  }

  async #use(look: Look, { function: { name, arguments: given } }: ToolCall): Promise<string> {
    try {
      const args = JSON.parse(given || "{}") as Args;
      const now = this.#now();
      if (name === "look_up") return await this.#lookUp(now, symbols(args, 6));
      if (name === "read_chart") return await this.#charts(now, symbols(args, 3), String(args["bars"]));
      if (name === "read_news") return await this.#news(now, symbols(args, 8), number(args, "hours") ?? 24);
      if (name === "trade") return await this.#inLine(() => this.#trade(now, args, look));
      if (name === "finish") return await this.#finish(now, args, look.entry);
      throw new Refusal(`there is no tool called ${name}`);
    } catch (error) {
      return `Not done: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  async #lookUp(now: number, list: string[]): Promise<string> {
    const [views, pasts, assets] = await Promise.all([
      this.#alpaca.views(list, now), this.#pasts(list, now), Promise.all(list.map((s) => this.#alpaca.asset(s))),
    ]);
    return list.map((s, i) => {
      const [view, asset] = [views.get(s), assets[i]];
      if (!view || !asset?.tradable) return `${s}: Alpaca has no such stock, fund or coin`;
      return `${line(s, view, pasts.get(s) ?? null)} | spread ${pct(view.spread, 2).slice(1)} | ${asset.name}, ${
        asset.shortable ? "can" : "can't"} be sold short`;
    }).join("\n");
  }

  async #charts(now: number, list: string[], bars: string): Promise<string> {
    const days = BARS[bars];
    if (!days) throw new Refusal(`bars has to be one of ${Object.keys(BARS).join(", ")}`);
    const charts = await Promise.all(list.map((s) => this.#alpaca.chart(s, bars, utcDay(now - days * DAY), 40)));
    return list.map((s, i) => (charts[i]!.length ? table(s, charts[i]!) : `${s}: no bars`)).join("\n\n");
  }

  async #news(now: number, list: string[], hours: number): Promise<string> {
    const articles = await this.#alpaca.news(now - Math.min(72, Math.max(1, hours)) * HOUR, list, 15);
    return articles.map((a) => `${headline(now, a)}\n${a.text.slice(0, 600)}`).join("\n\n") || "No articles.";
  }

  // Orders

  async #trade(now: number, args: Args, { clock, entry }: Look): Promise<string> {
    const [symbol] = symbols({ symbols: [args["symbol"]] }, 1);
    const share = (number(args, "share") ?? NaN) / 100;
    if (Number.isNaN(share)) throw new Refusal("share has to be a number");
    const coin = isCoin(symbol!);
    if (!coin && !(clock.open ? now < clock.closes : now >= clock.opens)) throw new Refusal("the US market is closed");
    const [{ equity, settled }, positions] = await Promise.all([this.#alpaca.account(), this.#alpaca.positions()]);
    if (this.#store.get<{ size: number }>("ruling")?.size === 0) throw new Refusal("the risk manager has closed the account for today");
    let held = positions.find((p) => p.name === symbol);
    const why = publish(args["why"], 240);
    if (!share) {
      if (!held) throw new Refusal(`there is no position in ${symbol}`);
      const trade = await this.#end(now, held, equity, why);
      if (trade) entry.trades.push(trade);
      return `${symbol} is closed with ${pct(held.gain)}.`;
    }

    if (Math.abs(share) < 0.01) throw new Refusal("share is in percent, so it has to be 0 or at least 1");
    const old = this.#plans()[plain(symbol!)];
    const stop = (number(args, "stop") ?? 100 * (old?.stop ?? STOP)) / 100;
    const goal = number(args, "goal");
    if (stop < 0.01 || stop > 0.25) throw new Refusal("stop has to be from 1 to 25");
    if (goal !== null && goal <= 0) throw new Refusal("goal has to be above 0");
    const [asset, view] = await Promise.all([
      this.#alpaca.asset(symbol!), this.#alpaca.views([symbol!], now).then((v) => v.get(symbol!)),
    ]);
    const { liquid, limits } = settings;
    if (!asset?.tradable || !view) throw new Refusal(`Alpaca doesn't trade ${symbol}`);
    if (share < 0 && !asset.shortable) throw new Refusal(`${symbol} can't be sold short`);
    if (view.spread > liquid.spread) throw new Refusal(`the spread of ${symbol} is ${pct(view.spread, 2).slice(1)}, which is too wide`);
    if (!coin && (view.price < liquid.price || view.dollars < liquid.dollars)) {
      throw new Refusal(`${symbol} is too small. Look for a price of $${liquid.price} and $${liquid.dollars / 1e6} million a day`);
    }

    const others = positions.filter((p) => p !== held).reduce((sum, p) => sum + Math.abs(p.value), 0) / equity;
    const size = Math.min(Math.abs(share), limits.single, limits.gross - others);
    if (size < 0.01) throw new Refusal("there is no room left. Close something first");
    const target = Math.sign(share) * size * equity;
    if (held && held.value * target < 0) {
      const trade = await this.#end(now, held, equity, why);
      if (trade) entry.trades.push(trade);
      held = undefined;
    }
    const from = held?.value ?? 0;
    const name = asset.name.replace(/ \/ US Dollar$| (Class [A-Z] )?(Common|Ordinary|Capital) (Stock|Shares?).*$/i, "");
    const plan: Plan = { name, stop, goal: goal === null ? null : goal / 100, why };
    const plans = `Stop at -${(100 * stop).toFixed(1)}%${goal === null ? "" : `, goal at +${goal.toFixed(1)}%`}.`;
    let change = target - from;
    if (Math.abs(change) < SMALLEST * equity) {
      this.#store.set("plans", { ...this.#plans(), [plain(symbol!)]: plan });
      return `${symbol} stays at ${pct(from / equity)} of the account. ${plans}`;
    }
    if (coin && change > 0) {
      change = Math.min(change, 0.99 * settled);
      if (change < SMALLEST * equity) throw new Refusal("no settled money is left for coins. Money from the sale of a stock settles the next day");
    }
    const side = change > 0 ? "buy" : "sell";
    const id = `ai-${settings.run}-${now}-${plain(symbol!)}-${side}`;
    const shares = Math.floor(Math.abs(change) / view.price);
    // Bets on a fall only come in whole shares.
    const whole = target < 0 || !asset.divisible;
    if (whole && !shares) throw new Refusal(`one share of ${symbol} costs more than that`);
    const sent = whole ? await this.#alpaca.trade(symbol!, side, shares, id) : await this.#alpaca[side](symbol!, Math.abs(change), id);
    const [order] = await settle(this.#alpaca, [sent], this.#wait);
    if (["canceled", "expired", "rejected"].includes(order!.status)) throw new Refusal(`the order was ${order!.status}`);
    const weight = (whole ? shares * view.price : Math.abs(change)) / equity;
    const to = from / equity + (side === "buy" ? weight : -weight);
    this.#store.set("plans", { ...this.#plans(), [plain(symbol!)]: plan });
    this.#books.trade(now, { ...order!, side }, view.price, {
      pod: "ai", symbol: symbol!, weight, gain: Math.abs(to) < Math.abs(from / equity) ? held!.gain : null,
    });
    entry.trades.push({ symbol: symbol!, name, from: from / equity, to, gain: null, why });
    return `${symbol} is now ${pct(to)} of the account. ${plans}${
      order!.status === "filled" ? "" : ` The order is ${order!.status} and should fill soon.`}`;
  }

  /** End a position. Null if it was gone already. */
  async #end(now: number, p: Position, equity: number, why: string): Promise<Entry["trades"][number] | null> {
    const seen = (await this.#alpaca.prices([p.name])).get(p.name)?.price;
    const sent = await this.#alpaca.close(p.symbol);
    if (!sent) return null;
    const [order] = await settle(this.#alpaca, [sent], this.#wait);
    const weight = p.value / equity;
    this.#books.trade(now, { ...order!, side: weight > 0 ? "sell" : "buy" }, seen, {
      pod: "ai", symbol: p.name, weight: Math.abs(weight), gain: p.gain,
    });
    const { [p.symbol]: plan = unplanned(p), ...plans } = this.#plans();
    this.#store.set("plans", plans);
    return { symbol: p.name, name: plan.name, from: weight, to: 0, gain: p.gain, why };
  }

  async #finish(now: number, args: Args, entry: Entry): Promise<string> {
    const minutes = number(args, "next_look");
    if (minutes === null) throw new Refusal("next_look has to be a number of minutes");
    const alarms = (Array.isArray(args["alarms"]) ? args["alarms"] as Args[] : []).slice(0, 8).map((a): Alarm => ({
      symbol: symbols({ symbols: [a["symbol"]] }, 1)[0]!, above: number(a, "above"), below: number(a, "below"),
    }));
    const prices = alarms.length ? await this.#alpaca.prices([...new Set(alarms.map((a) => a.symbol))]) : new Map();
    const early = alarms.find((a) => rings(a, prices.get(a.symbol)?.price));
    if (early) throw new Refusal(`the price of ${early.symbol} is past your alarm already`);
    entry.comment = publish(args["comment"], 500);
    this.#store.set("alarms", alarms);
    this.#store.set("notes", String(args["notes"] ?? "").slice(0, 2000));
    this.#store.set("next", now + Math.min(4320, Math.max(5, minutes)) * MINUTE);
    return "Done.";
  }

  #inLine<T>(work: () => Promise<T>): Promise<T> {
    const turn = this.#line.then(work);
    this.#line = turn.catch(() => {});
    return turn;
  }

  #plans(): Record<string, Plan> {
    return this.#store.get<Record<string, Plan>>("plans") ?? {};
  }

  // What the model reads at the start of a look

  async #briefing({ began: now, clock }: Look): Promise<string> {
    const woken = this.#store.get<string[]>("woken") ?? [];
    this.#store.set("woken", []);
    const [account, positions, busiest, top] = await Promise.all([
      this.#alpaca.account(), this.#alpaca.positions(), this.#alpaca.busiest(), this.#headlines(now),
    ]);
    const held = positions.map((p) => p.name);
    const known = [...new Set([...Object.keys(OVERVIEW), ...held])];
    const diary = this.#store.diary(60);
    const last = diary.find((e) => e.by === "model");
    const [views, pasts, articles] = await Promise.all([
      this.#alpaca.views([...new Set([...known, ...busiest])], now), this.#pasts(known, now),
      this.#alpaca.news(Math.max(last?.at ?? 0, now - 16 * HOUR), [...new Set([...held.filter((s) => !isCoin(s)), ...busiest])].slice(0, 60)),
    ]);
    const { liquid } = settings;
    const moves = busiest.flatMap((symbol) => {
      const view = views.get(symbol);
      return view && !known.includes(symbol) && view.price >= liquid.price && view.dollars >= 4 * liquid.dollars
        ? [{ symbol, view, move: Math.abs(view.price / view.before - 1) }] : [];
    }).sort((a, b) => b.move - a.move).slice(0, 20);
    const section = (title: string, lines: readonly string[], none = "None.") => `${title}\n${lines.join("\n") || none}`;
    return [
      this.#hello(now, clock, woken),
      section("YOUR ACCOUNT", this.#account(now, account.equity, positions)),
      section("YOUR POSITIONS", this.#positions(positions, account.equity)),
      section("CLOSED WHILE YOU WERE ASLEEP", diary.filter((e) => e.by !== "model" && e.at > (last?.at ?? 0)).map((e) =>
        `${e.trades[0]!.symbol} with ${pct(e.trades[0]!.gain ?? 0)}, ${REASON[e.by]}`)),
      section("YOUR NOTES", [this.#store.get<string>("notes") ?? ""].filter(Boolean)),
      section("YOUR LAST LOOKS", diary.filter((e) => e.by === "model").slice(0, 5).map((e) =>
        `${stamp(e.at)}: ${e.trades.map((t) => `${t.symbol} from ${pct(t.from)} to ${pct(t.to)}`).join(", ") || "no trades"}. ${e.comment}`)),
      section("THE MARKET", known.flatMap((s) => {
        const view = views.get(s);
        return view ? [`${line(s, view, pasts.get(s) ?? null)}${OVERVIEW[s] ? ` | ${OVERVIEW[s]}` : ""}`] : [];
      })),
      section("BIGGEST MOVES AMONG THE BUSIEST STOCKS AND FUNDS", moves.map((m) => line(m.symbol, m.view, null))),
      section("TOP NEWS OF THE LAST 12 HOURS", top.map((h) => `${ago(now, h.at)}, ${h.source}: ${h.title}`)),
      section("HEADLINES ABOUT THE BUSIEST STOCKS SINCE YOUR LAST LOOK", articles.slice(0, 40).map((a) => headline(now, a))),
    ].join("\n\n");
  }

  #hello(now: number, clock: Clock, woken: readonly string[]): string {
    const weekday = new Date(now).toLocaleDateString("en-GB", { weekday: "long", timeZone: "America/New_York" });
    const { day, time } = newYork(now);
    return `It is ${weekday} ${day}, ${time} in New York. The US market is ${
      clock.open ? `open until ${newYork(clock.closes).time}` : `closed. It opens at ${stamp(clock.opens)}`}.${
      woken.length ? ` You were woken by an alarm: ${woken.join(", ")}.` : ""}`;
  }

  #account(now: number, equity: number, positions: readonly Position[]): string[] {
    const start = this.#store.get<{ day: string; equity: number }>("start");
    const ruling = this.#store.get<{ dayReturn: number; drawdown: number }>("ruling");
    const side = (sign: number) => positions.filter((p) => sign * p.value > 0).reduce((sum, p) => sum + Math.abs(p.value), 0) / equity;
    const gains = this.#store.trades(200).flatMap((t) => (t.gain === null ? [] : [t.gain]));
    const average = (list: number[]) => (list.length ? pct(list.reduce((a, b) => a + b, 0) / list.length) : "none yet");
    const looks = Math.max(1, Math.floor((this.#savings(now) + settings.allowance) / this.#typical()));
    return [
      `Worth $${equity.toFixed(0)}. ${pct(equity / (start?.equity ?? equity) - 1)} since ${start?.day}, ${
        pct(ruling?.dayReturn ?? 0)} today, ${pct(ruling?.drawdown ?? 0)} from the peak.`,
      `Long ${pct(side(1)).slice(1)}, short ${pct(side(-1)).slice(1)}.`,
      `Closed so far: ${gains.length}. Average winner ${average(gains.filter((g) => g > 0))}, average loser ${average(gains.filter((g) => g <= 0))}.`,
      `You can afford about ${looks} more looks in the next 24 hours.`,
    ];
  }

  #positions(positions: readonly Position[], equity: number): string[] {
    const plans = this.#plans();
    const holdings = this.#store.get<Holding[]>("holdings") ?? [];
    return positions.map((p) => {
      const { stop, goal, why } = plans[p.symbol] ?? unplanned(p);
      const since = holdings.find((h) => h.symbol === p.symbol)?.since;
      return `${p.name}: ${pct(p.value / equity)} of the account, ${pct(p.gain)}${since ? ` since ${stamp(since)}` : ""}, stop -${
        (100 * stop).toFixed(1)}%, ${goal === null ? "no goal" : `goal ${pct(goal)}`}. ${why}`;
    });
  }

  async #pasts(list: readonly string[], now: number): Promise<Map<string, Past | null>> {
    const { day } = newYork(now);
    const [stocks, coins] = [list.filter((s) => !isCoin(s)), list.filter(isCoin)];
    const start = utcDay(now - 370 * DAY);
    const closes = await Promise.all([
      stocks.length ? this.#alpaca.stockDaily(stocks, start, utcDay(now - DAY)) : [],
      coins.length ? this.#alpaca.cryptoDaily(coins, start, utcDay(now)) : [],
    ]);
    return new Map(closes.flatMap((c) => [...c]).map(([s, c]) => [s, past(c, isCoin(s) ? utcDay(now) : day)]));
  }

  /** Everything the website shows. The model's own words are cleaned before they are stored. */
  state(now: number) {
    const plans = this.#plans();
    const page = this.#books.page(now);
    return {
      ...page, title: settings.title, paused: this.#paused,
      holdings: page.holdings.map((h) => ({ ...h, name: plans[h.symbol]?.name ?? h.symbol, why: plans[h.symbol]?.why ?? "" })),
      next: this.#store.get<number>("next"), spent: this.#store.get<number>("spent") ?? 0,
      diary: this.#store.diary(25),
    };
  }
}

const unplanned = (p: Position): Plan => ({ name: p.name, stop: STOP, goal: null, why: "" });

const REASON: Record<Entry["by"], string> = {
  model: "by you", stop: "because it hit its stop", goal: "because it reached its goal",
  limit: "because the risk manager closed everything",
};

const rings = ({ above, below }: Alarm, price: number | undefined): boolean => price !== undefined &&
  ((above !== null && price >= above) || (below !== null && price <= below));

const stamp = (ms: number): string => {
  const { day, time } = newYork(ms);
  return `${day} ${time}`;
};

const ago = (now: number, at: number): string => {
  const minutes = Math.round((now - at) / MINUTE);
  return `${minutes < 120 ? `${minutes} min` : `${Math.round(minutes / 60)} hours`} ago`;
};

const headline = (now: number, a: Article): string => `${ago(now, a.at)}, ${a.symbols.slice(0, 6).join(" ")}: ${a.headline}`;

/** One line without links, amounts of money or large numbers, because market prices can't be republished. */
function publish(words: unknown, longest: number): string {
  return String(words ?? "").replace(/(https?:\/\/|www\.)\S+/gi, "")
    .replace(/[$€£]\s?\d([\d,.]*\d)?(\s?(k|m|bn|million|billion|trillion)\b)?/gi, "…")
    .replace(/\b(?!20\d\d\b)(\d{1,3}(,\d{3})+|\d{4,})(\.\d+)?k?\b/g, "…")
    .replace(/\s+/g, " ").trim().slice(0, longest);
}

function number(args: Args, name: string): number | null {
  const value = args[name];
  if (value === undefined || value === null || value === "") return null;
  if (!Number.isFinite(Number(value))) throw new Refusal(`${name} has to be a number`);
  return Number(value);
}

function symbols(args: Args, most: number): string[] {
  const list = args["symbols"];
  const names = (Array.isArray(list) ? list : [list]).map((s) => String(s ?? "").trim().toUpperCase()
    .replace(/^([A-Z]{2,6})-?USD$/, "$1/USD"));
  if (!names.length || names.some((s) => !/^[A-Z]{1,6}(\.[A-Z])?$|^[A-Z]{2,6}\/USD$/.test(s))) {
    throw new Refusal("symbols look like NVDA or BTC/USD");
  }
  return [...new Set(names)].slice(0, most);
}
