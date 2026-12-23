import assert from "node:assert/strict";
import { test } from "node:test";
import { headlines } from "../src/ai/headlines.ts";
import { type Message, Model } from "../src/ai/model.ts";
import { settings } from "../src/ai/settings.ts";
import { Trader } from "../src/ai/trader.ts";
import { Alpaca } from "../src/live/alpaca.ts";
import { Store } from "../src/live/store.ts";
import { Exchange, memorySql } from "./exchange.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Monday, half an hour after the US market has opened. */
const START = Date.parse("2026-12-14T15:00:30Z");

type Prices = (symbol: string, at: number) => number;
type Call = [tool: string, args: object];
/** What the model answers next: tools to use, plain words, or an error code. */
type Answer = Call[] | string | number;

const flat: Prices = () => 100;
/** The price of one symbol changes by `move` at a moment, and nothing else moves. */
const jump = (symbol: string, move: number, at: number): Prices => (s, t) => (s === symbol && t >= at ? 100 * (1 + move) : 100);
const buy = (symbol: string, share: number, more = {}): Call => ["trade", { symbol, share, why: "A test", ...more }];
const finish = (next_look = 60, more = {}): Call => ["finish", { comment: "Done.", notes: "", next_look, ...more }];

function setUp(price: Prices, script: Answer[] = [], cost = 0.001) {
  const exchange = new Exchange(START, price);
  exchange.active = ["NVDA", "TSLA", "AMD"];
  const store = new Store(memorySql());
  /** What the model was shown each time. */
  const asked: Message[][] = [];
  const language: typeof fetch = async (_url, init) => {
    const { messages } = JSON.parse(String(init?.body)) as { messages: Message[] };
    asked.push(messages);
    const answer = script.shift() ?? [finish()];
    if (typeof answer === "number") return new Response("a secret detail", { status: answer });
    const message: Message = typeof answer === "string" ? { role: "assistant", content: answer } : {
      role: "assistant", content: null,
      tool_calls: answer.map(([name, args], i) => ({ id: `call-${i}`, function: { name, arguments: JSON.stringify(args) } })),
    };
    return new Response(JSON.stringify({ choices: [{ message }], usage: { prompt_tokens: 1, completion_tokens: 1, estimated_cost: cost } }));
  };
  /** Public headlines. One feed is broken, and one isn't there. */
  const feeds: typeof fetch = async (url) => {
    exchange.requests.push(`GET ${url}`);
    if (String(url).includes("cnbc")) throw new Error("no connection");
    if (String(url).includes("investing")) return new Response("gone", { status: 404 });
    const item = (minutes: number, title: string) => `<item ><title>${title}</title><link>https://example.com</link><pubDate>${
      new Date(exchange.now - minutes * MINUTE).toUTCString()}</pubDate></item>`;
    return new Response(String(url).includes("federalreserve")
      ? `<rss><channel><title>Feed</title>${item(200, "<![CDATA[Rates stay where they are]]>")}${item(13 * 60, "Yesterday")}</channel></rss>`
      : `<rss><channel>${item(-5, "Tomorrow")}${item(7, "Oil &amp; gas prices jump, and China&#x2019;s don&#39;t")}</channel></rss>`);
  };
  const trader = new Trader({
    store, alpaca: new Alpaca("key", "secret", exchange.fetch), model: new Model("key", settings.model, language),
    paused: false, headlines: (now) => headlines(now, feeds), now: () => exchange.now, wait: async () => {},
  });
  /** The most requests that any single step needed. */
  let busiest = 0;
  const run = async (minutes: number) => {
    for (let i = 0; i < minutes; i++) {
      const next = exchange.now + MINUTE;
      let before = exchange.requests.length;
      const count = () => {
        busiest = Math.max(busiest, exchange.requests.length - before + 1);
        before = exchange.requests.length;
      };
      let more = await trader.tick();
      count();
      while (more) {
        more = await trader.step();
        count();
      }
      exchange.now = next;
    }
  };
  const share = (symbol: string) => ((exchange.units.get(symbol) ?? 0) * price(symbol, exchange.now)) / exchange.equity;
  /** The answers of the tools in the last look. */
  const answers = () => asked.at(-1)!.filter((m) => m.role === "tool").map((m) => m.content!);
  return { exchange, store, trader, asked, script, run, share, answers, busiest: () => busiest };
}

test("reads the market, trades, explains itself and comes back when it said it would", async () => {
  const { exchange, trader, asked, run, share, answers, busiest } = setUp(flat, [
    [["look_up", { symbols: ["NVDA", "BTC/USD"] }], ["read_chart", { symbols: ["NVDA"], bars: "1Day" }], ["read_news", { symbols: ["NVDA"], hours: 24 }]],
    [buy("NVDA", 20, { stop: 5, goal: 10, why: "Chips are in demand." }), buy("BTC/USD", 10)],
    [finish(90, { comment: "Bought a chip maker.", notes: "Watch the results on Thursday." })],
  ]);
  exchange.articles.push({ at: START - HOUR, symbols: ["NVDA"], headline: "Chip maker raises its forecast", content: "<p>Sales &amp; profit rose.</p>" });
  await run(89);
  assert.equal(asked.length, 3);
  assert.match(asked[0]![1]!.content!, /Monday 2026-12-14, 10:00 in New York. The US market is open until 16:00/);
  assert.match(asked[0]![1]!.content!, /60 min ago, NVDA: Chip maker raises its forecast/);
  assert.match(asked[0]![1]!.content!, /LAST 12 HOURS\n7 min ago, Bloomberg: Oil & gas prices jump, and China’s don't\n7 min ago, Wall Street Journal: .*\n7 min ago, Cointelegraph: .*\n3 hours ago, Federal Reserve: Rates stay where they are\n\n/);
  const [looked, chart, news] = answers();
  assert.match(looked!, /NVDA \| 100\.00 \| today \+0\.0%.*NVDA Inc\., can be sold short\nBTC\/USD/);
  assert.equal(chart!.split("\n").length, 41);
  assert.match(news!, /Sales profit rose\./);
  assert.ok(Math.abs(share("NVDA") - 0.2) < 1e-6 && Math.abs(share("BTCUSD") - 0.1) < 1e-6);
  const page = trader.state(exchange.now);
  assert.deepEqual(page.holdings.map((h) => [h.symbol, h.why]), [["NVDA", "Chips are in demand."], ["BTCUSD", "A test"]]);
  assert.equal(page.diary.length, 1);
  assert.equal(page.diary[0]!.comment, "Bought a chip maker.");
  assert.deepEqual(page.diary[0]!.trades.map((t) => [t.symbol, t.from, Number(t.to.toFixed(6))]), [["NVDA", 0, 0.2], ["BTC/USD", 0, 0.1]]);
  assert.ok(Math.abs(page.spent - 0.003) < 1e-9);
  await run(2);
  assert.equal(asked.length, 4, "the next look comes after 90 minutes");
  assert.match(asked[3]![1]!.content!, /Watch the results on Thursday\./);
  assert.match(asked[3]![1]!.content!, /NVDA: \+20\.0% of the account.*stop -5\.0%, goal \+10\.0%\. Chips are in demand\./);
  assert.ok(busiest() <= 50);
});

test("stops and goals work while the model sleeps, and stocks wait for the market to open", async () => {
  const night = Date.parse("2026-12-15T02:00:00Z");
  const price: Prices = (s, t) => (s === "NVDA" && t >= START + 10 * MINUTE ? 94 : s === "AMD" && t >= night ? 90 : s === "ETHUSD" && t >= night ? 112 : 100);
  const { exchange, store, asked, run } = setUp(price, [
    [buy("NVDA", 20, { stop: 5 }), buy("AMD", 20, { stop: 5 }), buy("ETH/USD", 20, { goal: 10 })], [finish(4320)],
  ]);
  await run(12);
  assert.deepEqual([...exchange.units.keys()], ["AMD", "ETHUSD"]);
  await run(11 * 60);
  assert.deepEqual([...exchange.units.keys()], ["AMD"], "a coin can be sold at night");
  await run(13 * 60);
  assert.equal(exchange.units.size, 0);
  assert.equal(asked.length, 2, "the model wasn't asked");
  assert.deepEqual(store.diary(9).map((e) => [e.by, e.trades[0]?.symbol, e.trades[0]?.gain?.toFixed(2)]).slice(0, 3),
    [["stop", "AMD", "-0.10"], ["goal", "ETH/USD", "0.12"], ["stop", "NVDA", "-0.06"]]);
});

test("bets on a fall in whole shares, and turns around in one go", async () => {
  const { exchange, trader, script, run, share } = setUp((s, t) => (s === "TSLA" ? (t < START + HOUR ? 300 : 270) : 100), [
    [buy("TSLA", -20)], [finish(60)],
  ]);
  await run(59);
  assert.equal(exchange.units.get("TSLA"), -66);
  assert.equal(trader.state(exchange.now).holdings[0]!.weight.toFixed(3), "-0.198");
  script.push([buy("TSLA", 10)], [finish(60)]);
  await run(3);
  assert.ok(exchange.equity > 101_900, "the fall made money");
  assert.ok(Math.abs(share("TSLA") - 0.1) < 0.001);
  const [last] = trader.state(exchange.now).diary;
  assert.deepEqual(last!.trades.map((t) => [Number(t.from.toFixed(2)), Number(t.to.toFixed(2)), t.gain?.toFixed(2)]), [[-0.17, 0, "0.10"], [0, 0.1, undefined]]);
});

test("the risk manager cuts what is too large and refuses what is too small, too wide or can't be borrowed", async () => {
  const { exchange, run, share, answers, busiest } = setUp((s) => (s === "PENNY" ? 2 : 100), [
    [buy("NVDA", 90), buy("AMD", -90), buy("TSLA", 90), buy("SPY", 50)],
    [buy("PENNY", 5), buy("THIN", 5), buy("WIDE", 5), buy("HARD", -5), buy("SOL/USD", 5)],
    [buy("ETH/USD", -5), buy("NVDA", 10, { stop: 60 }), buy("NOPE", 5), buy("NVDA", 10)],
    [buy("NVDA", 0.2), finish()],
  ]);
  exchange.volumes.set("THIN", 1000);
  exchange.spreads.set("WIDE", 0.02);
  exchange.assets.set("HARD", { easy_to_borrow: false });
  exchange.assets.set("NOPE", { tradable: false });
  exchange.assets.set("ETHUSD", { easy_to_borrow: false });
  await run(1);
  assert.ok(Math.abs(share("AMD") + 0.35) < 0.001 && Math.abs(share("TSLA") - 0.3) < 0.001);
  assert.ok(Math.abs(share("NVDA") - 0.1) < 0.001, "cut to 35% first, then to 10% because the model asked");
  const expected = [/now \+35\.0%/, /now -35\.0%/, /now \+30\.0%/, /no room left/, /too small/, /too small/, /too wide/, /can't be sold short/, /4 things at once/,
    /can't be sold short|doesn't trade/, /stop has to be from 1 to 25/, /doesn't trade NOPE/, /now \+10\.0%/, /has to be 0 or at least 1/, /Done/];
  for (const [i, answer] of answers().entries()) assert.match(answer, expected[i]!);
  assert.ok(busiest() <= 50);
});

test("a bad day closes everything, and the model stays away until tomorrow", async () => {
  const crash = START + 20 * MINUTE;
  const { exchange, store, asked, run } = setUp((s, t) => (["NVDA", "AMD", "TSLA"].includes(s) && t >= crash ? 90 : 100), [
    [buy("NVDA", 35, { stop: 25 }), buy("AMD", 35, { stop: 25 }), buy("TSLA", 30, { stop: 25 })], [finish(30)],
  ]);
  await run(22);
  assert.equal(exchange.units.size, 0);
  assert.deepEqual(store.diary(9).map((e) => e.by), ["limit", "limit", "limit", "model"]);
  await run(8 * 60);
  assert.equal(asked.length, 2);
  await run(2 * 60);
  assert.ok(asked.length > 2, "a new day begins at midnight UTC");
});

test("looks stop when the day's money for the model is spent, and the rest is saved", async () => {
  const { store, asked, run } = setUp(flat, [], 0.01);
  await run(12 * 60);
  assert.equal(asked.length, 4, "a day's money to begin with, and half of the next");
  await run(36 * 60);
  assert.ok(store.get<number>("spent")! <= 3 * settings.allowance);
  assert.equal(asked.length, 9);
});

test("an alarm wakes the model early, and only once", async () => {
  const { asked, run } = setUp(jump("NVDA", 0.04, START + 30 * MINUTE), [
    [finish(600, { alarms: [{ symbol: "NVDA", above: 99 }] })],
    [finish(600, { alarms: [{ symbol: "NVDA", above: 103 }, { symbol: "BTC/USD", below: 90 }] })],
    [finish(600)],
  ]);
  await run(29);
  assert.equal(asked.length, 2, "an alarm that would go off at once is refused");
  await run(60);
  assert.equal(asked.length, 3);
  assert.match(asked[2]![1]!.content!, /You were woken by an alarm: NVDA is at 104\./);
});

test("a broken answer is explained to the model, and a broken model is reported once without details", async () => {
  const { store, script, asked, run, answers } = setUp(flat, [
    [["dance", {}], ["trade", { symbol: "NVDA", share: "a lot" }], ["look_up", { symbols: ["DROP TABLE"] }], ["read_chart", { symbols: ["NVDA"], bars: "1Year" }]],
    "I would rather wait.",
  ]);
  await run(1);
  const expected = [/no tool called dance/, /share has to be a number/, /symbols look like/, /bars has to be one of/];
  for (const [i, answer] of answers().entries()) assert.match(answer, expected[i]!);
  assert.equal(store.diary(1)[0]!.comment, "I would rather wait.");
  script.push(402, 402);
  await run(90);
  assert.equal(asked.length, 5, "it tries again every half hour");
  const events = store.events(9).map((e) => e.text);
  assert.deepEqual(events, ["AI trader: the language model has no credit left"]);
});

test("the public never sees a price, an amount of money or a link in what it writes", async () => {
  const { trader, exchange, run } = setUp(flat, [
    [buy("NVDA", 10, { why: "Broke $187.20, target 1,250 or 98000.5. See https://example.com/x now" })],
    [finish(60, { comment: "Up 4.2% in 2026, about $1.5 million a day.\nHappy." })],
  ]);
  await run(2);
  const { diary, holdings } = trader.state(exchange.now);
  assert.equal(diary[0]!.comment, "Up 4.2% in 2026, about … a day. Happy.");
  assert.equal(holdings[0]!.why, "Broke …, target … or …. See now");
});

test("stock orders wait for the market to open, and coins for settled money", async () => {
  const { exchange, run, script, answers } = setUp(flat, [[buy("SPY", 35), buy("QQQ", 35), buy("IWM", 30)], [finish(60)]]);
  await run(1);
  script.push([["trade", { symbol: "SPY", share: 0, why: "" }], buy("BTC/USD", 30)], [finish(5)]);
  await run(61);
  assert.match(answers()[1]!, /no settled money is left/);
  assert.ok(!exchange.units.has("BTCUSD"));
});

test("can look around in the evening, when it is already tomorrow in UTC", async () => {
  const { exchange, store, asked, answers, run } = setUp(flat, [
    [["look_up", { symbols: ["NVDA"] }], ["read_chart", { symbols: ["NVDA"], bars: "1Day" }]], [finish()],
  ]);
  exchange.now = Date.parse("2026-12-15T00:10:30Z");
  await run(1);
  assert.match(asked[0]![1]!.content!, /Monday 2026-12-14, 19:10 in New York/);
  assert.match(answers()[0]!, /week \+0\.0%/);
  assert.deepEqual(store.events(9), []);
});

test("only coins trade at the weekend", async () => {
  const { exchange, run, answers } = setUp(flat, [[buy("NVDA", 10), buy("BTC/USD", 10)], [finish()]]);
  exchange.now = Date.parse("2026-12-12T15:00:30Z");
  await run(1);
  assert.match(answers()[0]!, /the US market is closed/);
  assert.deepEqual([...exchange.units.keys()], ["BTCUSD"]);
});
