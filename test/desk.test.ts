import assert from "node:assert/strict";
import { test } from "node:test";
import { type Config, config } from "../src/config.ts";
import { Alpaca } from "../src/live/alpaca.ts";
import { Desk } from "../src/live/desk.ts";
import { Store } from "../src/live/store.ts";
import { Exchange, memorySql } from "./exchange.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const MONDAY = Date.parse("2026-12-14T00:00:30Z");

const both: Config = {
  ...config, crypto: { ...config.crypto, share: 0.6 }, day: { ...config.day, share: 0.4 },
};

/** Prices that wobble around a trend, so volatility is never zero. */
const drift = (perDay: number) => (symbol: string, at: number) => {
  const days = (at - MONDAY) / (24 * HOUR);
  return 100 * Math.exp(perDay * days + 0.02 * Math.sin(days * 2.1 + symbol.length));
};

function setUp(price: (symbol: string, at: number) => number, settings: Config = config) {
  const exchange = new Exchange(MONDAY, price);
  const store = new Store(memorySql());
  const open = (paused = false) => new Desk({
    store, config: settings, paused, wait: async () => {},
    alpaca: new Alpaca("key", "secret", exchange.fetch),
  });
  return { exchange, store, open };
}

async function run(desk: Desk, exchange: Exchange, minutes: number) {
  for (let i = 0; i < minutes; i++) {
    await desk.tick(exchange.now);
    exchange.now += MINUTE;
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

test("day trades a rise and a fall at once and is flat before the close", async () => {
  // Quiet days, then the Nasdaq rises and chip stocks fall from 11:00 New York time on Monday.
  const start = Date.parse("2026-12-14T16:00:00Z");
  const moves: Record<string, number> = { QQQ: 0.03, TQQQ: 0.09, SQQQ: -0.09, SOXX: -0.03, SOXL: -0.09, SOXS: 0.09 };
  const price = (symbol: string, at: number) => {
    if (!(symbol in moves)) return 100 * Math.exp(-0.005 * (at - MONDAY) / (24 * HOUR));
    const quiet = 100 * (1 + 0.003 * Math.sin(at / (7 * HOUR)));
    return quiet * (1 + moves[symbol]! * Math.max(0, Math.min(1, (at - start) / (4 * HOUR))));
  };
  const { exchange, open } = setUp(price, both);
  const desk = open();
  const held = new Set<string>();
  for (let i = 0; i < 24 * 60; i++) {
    await desk.tick(exchange.now);
    if (exchange.now >= Date.parse("2026-12-14T20:56:00Z")) assert.equal(exchange.units.size, 0);
    for (const s of exchange.units.keys()) held.add(s);
    exchange.now += MINUTE;
  }
  assert.deepEqual(held, new Set(["TQQQ", "SOXS"]));
  assert.ok(exchange.equity > 100_000);
});

const stocksOnly: Config = {
  ...config, crypto: { ...config.crypto, share: 0 },
  stocks: { ...config.stocks, share: 0.8, universe: 60, hold: 20 },
};

/** Sixty companies. The higher the number, the faster it rises. `fall` is when SPY collapses. */
function stockMarket(settings: Config = stocksOnly, fall = Infinity) {
  const made = setUp((symbol, at) => {
    const days = (at - MONDAY) / (24 * HOUR);
    if (symbol === "SPY") return 100 * Math.exp(0.0005 * days) * (at >= fall ? 0.7 : 1);
    if (!/^S[A-Z]{2}$/.test(symbol)) return drift(0.01)(symbol, at);
    const n = (symbol.charCodeAt(1) - 65) * 26 + symbol.charCodeAt(2) - 65;
    // The leaders change places at the start of the year.
    const late = at > Date.parse("2026-12-31T00:00:00Z") ? 60 - n : n;
    return 50 * Math.exp(0.0001 * late * days);
  }, settings);
  made.exchange.listed = Array.from({ length: 60 }, (_, n) =>
    `S${String.fromCharCode(65 + Math.floor(n / 26))}${String.fromCharCode(65 + (n % 26))}`);
  return made;
}

test("owns the strongest companies in equal parts, bought once and by name", async () => {
  const { exchange, store, open } = stockMarket();
  const desk = open();
  await run(desk, exchange, 14 * 60 + 40);
  assert.equal(exchange.units.size, 0, "nothing before the open has settled, 14:45 in London");
  await run(desk, exchange, 120);
  assert.deepEqual([...exchange.units.keys()].sort(), exchange.listed.slice(-20).sort());
  assert.equal(exchange.orders.length, 20);
  assert.ok(exchange.orders.every((o) => Math.abs(o.value - 4000) < 1));
  await run(desk, exchange, 4 * 24 * 60);
  assert.equal(exchange.orders.length, 20, "no more trades until the next month");
  assert.equal(desk.state(exchange.now).stocks.picks!.length, 20);
  assert.equal(desk.state(exchange.now).names["SCH"], "SCH");
  assert.equal(store.events(9).filter((e) => e.text.startsWith("Ranked 60")).length, 1);
});

test("sells every stock when the market falls under its average, and waits for next month", async () => {
  const { exchange, open } = stockMarket(stocksOnly, MONDAY + 2.9 * 24 * HOUR);
  const desk = open();
  await run(desk, exchange, 2 * 24 * 60);
  assert.equal(exchange.units.size, 20);
  await run(desk, exchange, 3 * 24 * 60);
  assert.equal(exchange.units.size, 0);
  assert.equal(exchange.orders.length, 40);
});

test("a stock that is refused is reported once and doesn't hold up the others", async () => {
  const { exchange, store, open } = stockMarket();
  exchange.refuse = exchange.listed.at(-1)!;
  await run(open(), exchange, 18 * 60);
  assert.equal(exchange.units.size, 19);
  assert.equal(store.events(50).filter((e) => e.text.includes("refused")).length, 1);
});

test("coins and stocks together never use more than the account or Cloudflare's 50 requests", async () => {
  const { exchange, open } = stockMarket({ ...stocksOnly, crypto: { ...config.crypto, share: 0.7 } });
  const desk = open();
  let most = 0;
  for (let i = 0; i < 3 * 24 * 60; i++) {
    exchange.requests = 0;
    await desk.tick(exchange.now);
    most = Math.max(most, exchange.requests);
    exchange.now += MINUTE;
    assert.ok(exchange.cash >= 0);
  }
  assert.ok(most <= 48, `${most} requests in one minute`);
  assert.equal([...exchange.units.keys()].filter((s) => s.startsWith("S") && s !== "SOLUSD").length, 20);
  assert.ok(exchange.units.has("BTCUSD"));
});

test("reports every holding, what each trade cost and what each sale made", async () => {
  const crash = MONDAY + 26 * HOUR;
  const { exchange, open } = setUp((s, at) => drift(0.01)(s, at) * (at >= crash ? 0.85 : 1));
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
  const { exchange, open } = setUp(drift(0.01), both);
  const desk = open();
  await run(desk, exchange, 70);
  const { limits: _, ...shown } = desk.state(exchange.now);
  assert.doesNotMatch(JSON.stringify(shown), /"(price|stop|high|low|close|previousClose)"/);
  assert.equal(desk.state(exchange.now).trades.length, exchange.orders.length);
});
