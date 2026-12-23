import assert from "node:assert/strict";
import { test } from "node:test";
import { type Config, config } from "../src/config.ts";
import { Alpaca, newYork } from "../src/live/alpaca.ts";
import { Desk } from "../src/live/desk.ts";
import { Store } from "../src/live/store.ts";
import { Exchange, memorySql } from "./exchange.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const MONDAY = Date.parse("2026-12-14T00:00:30Z");

/** Prices that wobble around a trend, so volatility is never zero. */
const drift = (perDay: number) => (symbol: string, at: number) => {
  const days = (at - MONDAY) / (24 * HOUR);
  return 100 * Math.exp(perDay * days + 0.02 * Math.sin(days * 2.1 + symbol.length));
};

function setUp(price: (symbol: string, at: number) => number, settings: Config = config) {
  const exchange = new Exchange(MONDAY, price);
  const store = new Store(memorySql());
  const open = (paused = false) => new Desk({
    store, config: settings, paused, wait: async (ms) => { exchange.now += ms; },
    alpaca: new Alpaca("key", "secret", exchange.fetch),
  });
  return { exchange, store, open };
}

async function run(desk: Desk, exchange: Exchange, minutes: number) {
  for (let i = 0; i < minutes; i++) {
    const began = exchange.now;
    await desk.tick(began);
    exchange.now = began + MINUTE;
  }
}

test("buys coins that are trending up and stays fully inside its limits", async () => {
  const { exchange, open } = setUp(drift(0.01));
  await run(open(), exchange, 3);
  assert.deepEqual(new Set(exchange.units.keys()), new Set(["BTCUSD", "ETHUSD", "SOLUSD"]));
  assert.ok(exchange.cash >= 0);
  assert.equal(exchange.orders.length, 3, "one decision an hour, not one a minute");
});

test("stays in cash when everything is falling", async () => {
  const { exchange, open } = setUp(drift(-0.01));
  await run(open(), exchange, 130);
  assert.equal(exchange.orders.length, 0);
});

test("a crash hits the daily limit, sells everything within a minute and sits out the day", async () => {
  const crash = MONDAY + 90 * MINUTE;
  const { exchange, store, open } = setUp((s, at) => drift(0.01)(s, at) * (at >= crash ? 0.85 : 1));
  await run(open(), exchange, 90);
  assert.equal(exchange.units.size, 3);
  await run(open(), exchange, 1);
  assert.equal(exchange.units.size, 0);
  const orders = exchange.orders.length;
  await run(open(), exchange, 300);
  assert.equal(exchange.orders.length, orders, "no buying back the same day");
  assert.match(store.events(5).map((e) => e.text).join(), /Daily loss limit/);
});

test("a refused sale is tried again a minute later", async () => {
  const crash = MONDAY + 10 * MINUTE;
  const { exchange, store, open } = setUp((s, at) => drift(0.01)(s, at) * (at >= crash ? 0.85 : 1));
  await run(open(), exchange, 10);
  exchange.refuse = true;
  await run(open(), exchange, 1);
  assert.equal(exchange.units.size, 3);
  exchange.refuse = false;
  await run(open(), exchange, 1);
  assert.equal(exchange.units.size, 0);
  assert.match(store.events(9).map((e) => e.text).join(), /refused/);
});

test("doesn't trade on old prices, and says so once", async () => {
  const { exchange, store, open } = setUp(drift(0.01));
  exchange.delay = 30 * MINUTE;
  await run(open(), exchange, 5);
  assert.equal(exchange.orders.length, 0);
  assert.equal(store.events(9).filter((e) => e.text.includes("no fresh price")).length, 1);
  exchange.delay = 0;
  await run(open(), exchange, 1);
  assert.equal(exchange.orders.length, 3);
});

test("a restart in the middle of an hour doesn't repeat any trade", async () => {
  const { exchange, open } = setUp(drift(0.01));
  await run(open(), exchange, 5);
  const orders = exchange.orders.length;
  await run(open(), exchange, 40);
  assert.equal(exchange.orders.length, orders);
});

test("paused means no orders at all", async () => {
  const { exchange, store, open } = setUp(drift(0.01));
  await run(open(true), exchange, 120);
  assert.equal(exchange.orders.length, 0);
  assert.equal(store.get("heartbeat"), exchange.now - MINUTE);
});

/** Quiet days, then moves of this size spread over four hours from 11:00 New York time on Monday. */
const session = (moves: Record<string, number>, from = Date.parse("2026-12-14T16:00:00Z")) =>
  (symbol: string, at: number) => {
    const quiet = 100 * (1 + 0.003 * Math.sin(at / (7 * HOUR)));
    const drop = symbol.endsWith("USD") ? Math.exp(-0.004 * (at - MONDAY) / (24 * HOUR)) : 1;
    return quiet * drop * (1 + (moves[symbol] ?? 0) * Math.max(0, Math.min(1, (at - from) / (4 * HOUR))));
  };
const NASDAQ_UP = { QQQ: 0.03, TQQQ: 0.09, SQQQ: -0.09 };
const SMALL_DOWN = { IWM: -0.03, TNA: -0.09, TZA: 0.09 };
/** The rules without the night pod, and without day trades. */
const DAYS: Config = { ...config, night: { ...config.night, volatility: 0 } };
const NIGHTS: Config = { ...config, day: { ...config.day, markets: config.day.markets.map((m) => ({ ...m, volatility: 0 })) } };
const TWO_MARKETS: Config = { ...DAYS, day: { ...config.day, markets: [
  { signal: "QQQ", up: "TQQQ", down: "SQQQ", leverage: 3, volatility: 0.01 },
  { signal: "IWM", up: "TNA", down: "TZA", leverage: 3, volatility: 0.01 },
] } };

test("day trades a rise and a fall at once and is flat before the close", async () => {
  const { exchange, open } = setUp(session({ ...NASDAQ_UP, ...SMALL_DOWN }), TWO_MARKETS);
  const desk = open();
  const held = new Set<string>();
  for (let i = 0; i < 24 * 60; i++) {
    await run(desk, exchange, 1);
    if (exchange.now === Date.parse("2026-12-14T19:00:30Z")) {
      assert.deepEqual(desk.state(exchange.now).day,
        [{ signal: "QQQ", side: 1, held: true }, { signal: "IWM", side: -1, held: true }]);
    }
    if (exchange.now > Date.parse("2026-12-14T20:56:00Z")) assert.equal(exchange.units.size, 0);
    for (const s of exchange.units.keys()) held.add(s);
  }
  assert.deepEqual(held, new Set(["TQQQ", "TZA"]));
  assert.equal(exchange.orders.length, 4, "each trade is opened once, never resized, and closed once");
  assert.ok(exchange.equity > 100_000);
});

test("looks again for a bar that is late, and trades the other market meanwhile", async () => {
  const { exchange, store, open } = setUp(session({ ...NASDAQ_UP, ...SMALL_DOWN }), TWO_MARKETS);
  exchange.late.set("QQQ", 8000);
  exchange.late.set("IWM", 20 * MINUTE);
  const bought = new Map<string, number>();
  const desk = open();
  for (let i = 0; i < 21 * 60; i++) {
    const before = exchange.now;
    await run(desk, exchange, 1);
    for (const s of exchange.units.keys()) if (!bought.has(s)) bought.set(s, (before / MINUTE) % 30);
  }
  assert.ok(bought.get("TQQQ")! < 1, "within the minute");
  assert.ok(bought.get("TZA")! >= 20 && bought.get("TZA")! < 22, "as soon as the bar is out");
  assert.ok(store.events(50).some((e) => /bar for IWM isn't out yet/.test(e.text)));
});

/** Coins that rise all day beside a rising Nasdaq, with 40% of the money left over for day trades. */
function bothRise() {
  const rising = drift(0.01);
  return setUp((s, at) => s.endsWith("USD") ? rising(s, at) : session(NASDAQ_UP)(s, at),
    { ...DAYS, crypto: { ...config.crypto, share: 0.6 } });
}

test("coins get the money first, a day trade borrows a little on what is idle, and pays it back by the close", async () => {
  const { exchange, store, open } = bothRise();
  const desk = open();
  let most = 0;
  for (let i = 0; i < 24 * 60; i++) {
    await run(desk, exchange, 1);
    const trading = exchange.units.has("TQQQ");
    assert.ok(trading || exchange.cash >= 0, "nothing is borrowed without a day trade");
    most = Math.max(most, trading ? 1 - exchange.cash / exchange.equity : 0);
  }
  assert.ok(!exchange.units.has("TQQQ"));
  const coins = exchange.orders.filter((o) => o.symbol.endsWith("USD"));
  assert.ok(coins.every((o) => o.side === "buy"), "no coin was sold to pay for a day trade");
  assert.ok(most > 1.05 && most < 1.2, "the day trade used the idle money and a third more");
  assert.equal(store.events(50).filter((e) => e.text.includes("refused")).length, 0);
});

test("a day trade goes in without a loan when Alpaca doesn't lend for it", async () => {
  const { exchange, store, open } = bothRise();
  exchange.margin = 1;
  const desk = open();
  for (let i = 0; i < 24 * 60; i++) {
    await run(desk, exchange, 1);
    assert.ok(exchange.cash >= 0, "nothing is borrowed");
  }
  assert.ok(exchange.orders.some((o) => o.symbol === "TQQQ" && o.side === "buy"), "it still trades");
  assert.ok(store.events(50).some((e) => /didn't lend for TQQQ/.test(e.text)));
});

test("a coin waits for money from a fund sale to settle, and is bought the next trading day", async () => {
  // Coins fall until Monday evening and then take off, after a day trade has used most of the cash.
  const evening = Date.parse("2026-12-14T22:00:00Z");
  const price = (symbol: string, at: number) => session(NASDAQ_UP)(symbol, at) *
    (symbol.endsWith("USD") ? 1 + 0.6 * Math.max(0, Math.min(1, (at - evening) / HOUR)) : 1);
  const { exchange, store, open } = setUp(price, DAYS);
  const desk = open();
  const coins = () => [...exchange.units].filter(([s]) => s.endsWith("USD"))
    .reduce((sum, [s, u]) => sum + u * price(s, exchange.now), 0) / exchange.equity;
  await run(desk, exchange, 26 * 60);
  const [day] = exchange.orders.filter((o) => o.symbol === "TQQQ");
  const evening1 = coins();
  assert.ok(evening1 <= 1 - day!.value / 100_000 + 0.02, "only settled money was used");
  await run(desk, exchange, 14 * 60);
  assert.ok(coins() > evening1 + 0.05, "the rest followed on Tuesday");
  assert.equal(store.events(50).filter((e) => e.text.includes("refused")).length, 0);
});

/** Runs minute by minute, and notes in New York time when each order went out. */
async function diary(desk: Desk, exchange: Exchange, minutes: number) {
  const out: string[] = [];
  for (let i = 0; i < minutes; i++) {
    const [before, at] = [exchange.orders.length, newYork(exchange.now)];
    await run(desk, exchange, 1);
    out.push(...exchange.orders.slice(before).map((o) => `${at.day} ${at.time} ${o.side} ${o.symbol}`));
    assert.ok(exchange.units.has("TQQQ") || exchange.cash >= 0);
  }
  return out;
}

test("idle money owns the Nasdaq from the evening to the next morning, weekends included", async () => {
  const rising = (symbol: string, at: number) => session({})(symbol, at) * Math.exp(symbol.endsWith("USD") ? 0 : 0.0005 * (at - MONDAY) / (24 * HOUR));
  const { exchange, store, open } = setUp(rising, NIGHTS);
  exchange.now += 4 * 24 * HOUR;
  const desk = open();
  const orders = await diary(desk, exchange, 4 * 24 * 60);
  assert.deepEqual(orders, [
    "2026-12-18 15:55 buy TQQQ", "2026-12-21 09:35 sell TQQQ", "2026-12-21 15:55 buy TQQQ",
  ]);
  assert.ok(desk.state(exchange.now).night.held);
  assert.ok(exchange.orders[0]!.value <= config.limits.single * 100_000 * 1.01 && exchange.cash > 0, "with its own money only");
  assert.ok(store.trades(9).every((t) => t.pod === "night"));
  assert.deepEqual(store.events(9), []);
});

test("stays out at night while the Nasdaq is below its average", async () => {
  const falling = (symbol: string, at: number) => session({})(symbol, at) * Math.exp(-0.0005 * (at - MONDAY) / (24 * HOUR));
  const { exchange, open } = setUp(falling);
  const desk = open();
  assert.deepEqual(await diary(desk, exchange, 26 * 60), []);
  assert.deepEqual(desk.state(exchange.now).night, { signal: "QQQ", on: false, held: false });
});

test("a day trade ends and pays back its loan before the night pod buys the same fund", async () => {
  const { exchange, store, open } = setUp(session(NASDAQ_UP));
  const orders = await diary(open(), exchange, 40 * 60);
  const edges = orders.filter((o) => /15:5|09:3/.test(o));
  assert.deepEqual(edges.slice(0, 3), [
    "2026-12-14 15:55 sell TQQQ", "2026-12-14 15:56 buy TQQQ", "2026-12-15 09:35 sell TQQQ",
  ]);
  const pods = store.trades(50).reverse().map((t) => t.pod);
  assert.deepEqual(pods.slice(orders.indexOf(edges[0]!), orders.indexOf(edges[2]!) + 1), ["day", "night", "night"]);
});

test("a night position that can't be sold in the morning is sold as soon as it can", async () => {
  const { exchange, open } = setUp(session({}), NIGHTS);
  const desk = open();
  exchange.now = Date.parse("2026-12-14T20:50:30Z");
  await run(desk, exchange, 10);
  assert.ok(exchange.units.has("TQQQ"));
  exchange.refuse = true;
  exchange.now = Date.parse("2026-12-15T14:30:30Z");
  await run(desk, exchange, 60);
  exchange.refuse = false;
  await run(desk, exchange, 1);
  assert.ok(!exchange.units.has("TQQQ"));
});

test("compares each day with the benchmarks, an hour after it ends", async () => {
  const { exchange, store, open } = setUp(drift(0.01));
  await run(open(), exchange, 25 * 60 + 1);
  const [monday] = store.days();
  assert.deepEqual(Object.keys(monday!.benchmarks!).sort(), ["BTC", "DBMF", "KMLM", "QQQ", "SPY"]);
  assert.deepEqual(store.events(9), []);
});

test("reports every holding, what each trade cost and what each sale made", async () => {
  const crash = MONDAY + 26 * HOUR;
  const { exchange, open } = setUp((s, at) => drift(0.01)(s, at) * (at >= crash ? 0.85 : 1), DAYS);
  exchange.slippage = 0.0004;
  const desk = open();
  await run(desk, exchange, 26 * 60);
  const { holdings, totals } = desk.state(exchange.now);
  assert.deepEqual(new Set(holdings.map((h) => h.symbol)), new Set(["BTCUSD", "ETHUSD", "SOLUSD"]));
  assert.ok(holdings.every((h) => h.since < MONDAY + 2 * MINUTE && h.gain > 0));
  assert.ok(Math.abs(totals.cost! - 0.0029) < 1e-5, "0.04% worse than the screen, plus the 0.25% fee");
  await run(desk, exchange, 1);
  const after = desk.state(exchange.now);
  assert.equal(after.totals.sales, 3);
  assert.equal(after.totals.wins, 0);
  assert.ok(after.trades.slice(0, 3).every((t) => t.side === "sell" && t.gain! < -0.1));
  await run(desk, exchange, 1);
  assert.deepEqual(desk.state(exchange.now).holdings, []);
});

test("notes what the account was worth when each version of the rules took over", async () => {
  const { exchange, store } = setUp(drift(0.01), DAYS);
  const open = (versions: { since: string }[]) => new Desk({
    store, config: DAYS, paused: false, versions, wait: async () => {}, alpaca: new Alpaca("key", "secret", exchange.fetch),
  });
  const [before, first, second, third] = ["2026-12-13T09:00:00Z", "2026-12-14T00:00:10Z", "2026-12-14T00:20:00Z", "2026-12-14T00:40:00Z"].map((since) => ({ since }));
  await run(open([]), exchange, 45);
  const desk = open([before!, first!, second!, third!]);
  await run(desk, exchange, 10);
  const { versions } = desk.state(exchange.now);
  assert.deepEqual(Object.keys(versions).sort(), [first!.since, second!.since, third!.since]);
  assert.deepEqual(versions[first!.since], { at: MONDAY, equity: 100_000 });
  assert.equal(versions[second!.since]!.at, MONDAY + 20 * MINUTE);
  assert.equal(versions[third!.since]!.at, MONDAY + 45 * MINUTE, "the latest one starts when the desk first runs it");
});

test("a database from the first version gains the new columns and keeps its trades", () => {
  const sql = memorySql();
  sql.exec(`CREATE TABLE trades (
    id TEXT PRIMARY KEY, at INTEGER NOT NULL, pod TEXT NOT NULL, symbol TEXT NOT NULL,
    side TEXT NOT NULL, weight REAL NOT NULL, status TEXT NOT NULL)`);
  sql.exec("INSERT INTO trades VALUES (?, ?, ?, ?, ?, ?, ?)", "a", 1, "crypto", "ETH/USD", "buy", 0.06, "filled");
  const [trade] = new Store(sql).trades(5);
  assert.deepEqual({ ...trade }, {
    at: 1, pod: "crypto", symbol: "ETH/USD", side: "buy", weight: 0.06, status: "filled", gain: null, cost: null,
  });
  assert.deepEqual({ ...new Store(sql).tradeTotals() }, { count: 1, sales: 0, wins: 0, cost: null });
});

test("the public page never shows a market price", async () => {
  const { exchange, open } = setUp(drift(0.01));
  const desk = open();
  await run(desk, exchange, 15 * 60);
  const { limits: _, ...shown } = desk.state(exchange.now);
  assert.doesNotMatch(JSON.stringify(shown), /"(price|stop|high|low|close|previousClose)"/);
  assert.equal(desk.state(exchange.now).trades.length, exchange.orders.length);
});
