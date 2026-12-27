/**
 * A dress rehearsal: both desks in real time on Alpaca's real data, each with a pretend account.
 * Only reads ever reach Alpaca. Orders fill here, at the price that Alpaca shows. The language model
 * is a script that uses every tool. What it reads isn't printed, because Alpaca's data can't be republished.
 */

import { type Message, Model } from "../src/ai/model.ts";
import { settings } from "../src/ai/settings.ts";
import { Trader } from "../src/ai/trader.ts";
import { config } from "../src/config.ts";
import { Alpaca, plain } from "../src/live/alpaca.ts";
import { Desk } from "../src/live/desk.ts";
import { Store } from "../src/live/store.ts";
import { memorySql } from "../test/exchange.ts";

/** How long it runs, in minutes. */
const until = Date.now() + 60_000 * Number(process.argv[2] ?? 60);
const [key, secret] = ["ALPACA_KEY_ID", "ALPACA_SECRET_KEY"].map((k) => process.env[k]!.trim());
const market = new Alpaca(key!, secret!);
const time = (at: number) => new Date(at).toISOString().slice(11, 19);

/** A `fetch` that answers for an account of its own and passes every other read on to Alpaca. */
function pretend(owner: string) {
  const units = new Map<string, number>();
  const paid = new Map<string, number>();
  const orders: Record<string, string>[] = [];
  let cash = 100_000;
  const log = { reads: 0, slow: [] as string[] };
  const name = (s: string) => s.replace(/^([A-Z]{3,5})USD$/, "$1/USD");
  const value = async () => {
    const prices = units.size ? await market.prices([...units.keys()].map(name)) : new Map();
    return new Map([...units].map(([s, u]) => [s, u * prices.get(name(s))!.price]));
  };
  /** Without an amount, the whole position goes. */
  const fill = async (symbol: string, side: string, amount?: { dollars?: string; shares?: string }) => {
    const p = (await market.prices([name(symbol)])).get(name(symbol))!.price;
    const had = units.get(symbol) ?? 0;
    const change = amount ? (side === "buy" ? 1 : -1) * Number(amount.shares ?? Number(amount.dollars) / p) : -had;
    cash -= change * p;
    paid.set(symbol, had * change >= 0 ? (paid.get(symbol) ?? 0) + change * p : (paid.get(symbol)! * (had + change)) / had);
    units.set(symbol, had + change);
    if (!amount) units.delete(symbol);
    orders.push({ id: `${owner}-${orders.length}`, symbol, side, status: "filled", filled_qty: "1", filled_avg_price: `${p}` });
    console.log(time(Date.now()), owner, change > 0 ? "buy" : "sell", symbol, `${(Math.abs(change * p) / 1000).toFixed(1)}%`);
    return orders.at(-1);
  };
  const own = async (path: string, init?: RequestInit): Promise<unknown> => {
    if (path === "/v2/account") {
      const total = [...(await value()).values()].reduce((a, b) => a + b, cash);
      return { equity: `${total}`, cash: `${cash}`, non_marginable_buying_power: `${cash}` };
    }
    if (init?.method === "DELETE") return fill(path.split("/").at(-1)!, units.get(path.split("/").at(-1)!)! > 0 ? "sell" : "buy");
    if (init?.method === "POST") {
      const { symbol, side, notional, qty } = JSON.parse(String(init.body)) as Record<string, string>;
      return fill(plain(symbol!), side!, notional ? { dollars: notional } : { shares: qty! });
    }
    if (path === "/v2/orders") return orders;
    return [...await value()].map(([symbol, v]) => ({
      symbol, asset_class: name(symbol) === symbol ? "us_equity" : "crypto",
      market_value: `${v}`, cost_basis: `${paid.get(symbol)!}`, unrealized_pl: `${v - paid.get(symbol)!}`,
    }));
  };
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === "paper-api.alpaca.markets" && !/clock|calendar|assets/.test(url.pathname)) {
      return new Response(JSON.stringify(await own(url.pathname, init)));
    }
    if (init?.method) throw new Error(`the rehearsal tried to send ${init.method} ${url.pathname}`);
    log.reads++;
    const began = Date.now();
    const response = await fetch(input, init);
    if (Date.now() - began > 2000 || !response.ok) log.slow.push(`${url.pathname} ${response.status} in ${Date.now() - began} ms`);
    return response;
  };
  return { fetcher, log };
}

/** Looks around, trades something, and comes back five minutes later. */
const script: ((open: boolean) => [string, object][])[] = [
  () => [
    ["look_up", { symbols: ["NVDA", "SPY", "SQQQ", "TQQQ", "BTC/USD", "DOGE/USD"] }], ["read_chart", { symbols: ["NVDA", "BTC/USD"], bars: "1Hour" }],
    ["read_chart", { symbols: ["SPY", "ETH/USD"], bars: "1Day" }], ["read_news", { symbols: ["NVDA", "TSLA", "AAPL"], hours: 24 }],
  ],
  (open) => [["trade", { symbol: "ETH/USD", share: 10, stop: 3, why: "Rehearsal" }], ...(open ? [
    ["trade", { symbol: "NVDA", share: 10, stop: 3, why: "Rehearsal" }], ["trade", { symbol: "SPY", share: -10, stop: 3, why: "Rehearsal" }],
  ] as [string, object][] : [])],
  () => [["finish", { comment: "Rehearsal", notes: "Rehearsal", next_look: 5, alarms: [{ symbol: "BTC/USD", below: 1 }] }]],
  () => [["look_up", { symbols: ["ETH/USD"] }]],
  () => [["trade", { symbol: "ETH/USD", share: 0, why: "Rehearsal" }], ["trade", { symbol: "SPY", share: 0, why: "Rehearsal" }]],
  () => [["finish", { comment: "Rehearsal", notes: "", next_look: 5 }]],
];
let asked = 0;
const actor: typeof fetch = async (_url, init) => {
  const { messages } = JSON.parse(String(init?.body)) as { messages: Message[] };
  const told = messages.slice(messages.findLastIndex((m) => m.role === "assistant") + 1).filter((m) => m.role !== "system");
  // Only the size: what the model reads holds headlines and prices, and workflow logs can be public.
  for (const m of told) console.log(`    the model was told ${m.content!.length} characters`);
  const open = messages[1]!.content!.includes("market is open");
  const calls = script[asked++ % script.length]!(open);
  return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: null, tool_calls: calls.map(([name, args], i) => ({
    id: `${asked}-${i}`, function: { name, arguments: JSON.stringify(args) },
  })) } }], usage: { estimated_cost: 0.0001 } }));
};

const accounts = { rules: pretend("rules"), ai: pretend("ai") };
const [store, diary] = [new Store(memorySql()), new Store(memorySql())];
const desk = new Desk({ store, config, paused: false, alpaca: new Alpaca(key!, secret!, accounts.rules.fetcher) });
const trader = new Trader({
  store: diary, paused: false, alpaca: new Alpaca(key!, secret!, accounts.ai.fetcher), model: new Model("", settings.model, actor),
});
const held = (list: { symbol: string; weight: number }[]) => list.map((h) => `${h.symbol} ${(100 * h.weight).toFixed(1)}%`).join(" ") || "nothing held";
const report = (owner: keyof typeof accounts, began: number, what: string) => {
  const { log } = accounts[owner];
  console.log(time(began), owner, `${Date.now() - began} ms`, log.reads, "reads |", what);
  for (const line of log.slow) console.log("   ", line);
  Object.assign(log, { reads: 0, slow: [] });
};
while (Date.now() < until) {
  const now = Date.now();
  await desk.tick(now);
  const { holdings, day, crypto } = desk.state(now);
  report("rules", now, [held(holdings), day.map((d) => `${d.signal} ${d.side}`).join(" "),
    crypto?.coins.map((c) => `${c.pair} ${(100 * c.target).toFixed(1)}%`).join(" ")].join(" | "));
  let began = Date.now();
  let more = await trader.tick();
  report("ai", began, held(trader.state(now).holdings));
  while (more) {
    began = Date.now();
    more = await trader.step();
    report("ai", began, "a step of a look");
  }
  await new Promise((done) => setTimeout(done, 60_000 - (Date.now() % 60_000) + 3000));
}
for (const [owner, s] of [["rules", store], ["ai", diary]] as const) {
  console.log(owner, "events and trades");
  for (const e of s.events(50)) console.log(time(e.at), e.level, e.text);
  for (const t of s.trades(50)) console.log(JSON.stringify(t));
}
console.log(JSON.stringify(trader.state(Date.now()).diary, null, 1));
