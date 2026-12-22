/**
 * A dress rehearsal: the live desk in real time on Alpaca's real data, with a pretend account.
 * Only reads ever reach Alpaca. Orders fill here, at the price that Alpaca shows.
 */

import { config } from "../src/config.ts";
import { Alpaca, plain } from "../src/live/alpaca.ts";
import { Desk } from "../src/live/desk.ts";
import { Store } from "../src/live/store.ts";
import { memorySql } from "../test/exchange.ts";

/** How long it runs, in minutes. */
const until = Date.now() + 60_000 * Number(process.argv[2] ?? 60);
const [key, secret] = ["ALPACA_KEY_ID", "ALPACA_SECRET_KEY"].map((k) => process.env[k]!.trim());
const market = new Alpaca(key!, secret!);
const units = new Map<string, number>();
const paid = new Map<string, number>();
const orders: Record<string, string>[] = [];
let cash = 100_000;
const pair = (s: string) => config.crypto.pairs.find((p) => plain(p) === s) ?? s;
const price = async (s: string) => (await market.prices([pair(s)])).get(pair(s))!.price;
const worth = async () => {
  if (!units.size) return new Map<string, number>();
  const prices = await market.prices([...units.keys()].map(pair));
  return new Map([...units].map(([s, u]) => [s, u * prices.get(pair(s))!.price]));
};
const fill = async (symbol: string, side: string, dollars: number | null) => {
  const p = await price(symbol);
  const amount = dollars === null ? -units.get(symbol)! : (side === "buy" ? dollars : -dollars) / p;
  cash -= amount * p;
  units.set(symbol, (units.get(symbol) ?? 0) + amount);
  paid.set(symbol, (paid.get(symbol) ?? 0) + amount * p);
  if (dollars === null) units.delete(symbol);
  orders.push({ id: String(orders.length), symbol, side, status: "filled", filled_qty: "1", filled_avg_price: String(p) });
  console.log(new Date().toISOString().slice(11, 19), side, symbol, `${((100 * Math.abs(amount * p)) / 100_000).toFixed(1)}%`);
  return orders.at(-1);
};
let reads = 0;
const slow: string[] = [];
const fetcher: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const path = url.pathname;
  const answer = (body: unknown) => new Response(JSON.stringify(body));
  if (url.hostname === "paper-api.alpaca.markets" && !/clock|calendar/.test(path)) {
    if (path === "/v2/account") {
      const total = [...(await worth()).values()].reduce((a, b) => a + b, cash);
      return answer({ equity: String(total), cash: String(cash), non_marginable_buying_power: String(cash) });
    }
    if (init?.method === "DELETE") return answer(await fill(path.split("/").at(-1)!, "sell", null));
    if (init?.method === "POST") {
      const o = JSON.parse(String(init.body)) as Record<string, string>;
      return answer(await fill(plain(o["symbol"]!), o["side"]!, Number(o["notional"])));
    }
    if (path === "/v2/orders") return answer(orders);
    return answer([...await worth()].map(([symbol, v]) => ({ symbol, market_value: String(v), unrealized_plpc: String(v / paid.get(symbol)! - 1) })));
  }
  if (init?.method) throw new Error(`the rehearsal tried to send ${init.method} ${path}`);
  reads++;
  const began = Date.now();
  const r = await fetch(input, init);
  if (path.endsWith("/bars")) {
    const body = await r.clone().json() as { bars?: Record<string, { t: string }[]> };
    slow.push(`${path.includes("crypto") ? "coins" : "funds"} ${url.searchParams.get("timeframe")} ${r.status} in ${Date.now() - began} ms, last bar ${
      Object.entries(body.bars ?? {}).map(([s, b]) => `${s} ${b.at(-1)?.t.slice(5, 16)} (${b.length})`).join(", ")}`);
  }
  return r;
};

const store = new Store(memorySql());
const desk = new Desk({ store, config, paused: false, alpaca: new Alpaca(key!, secret!, fetcher) });
while (Date.now() < until) {
  const now = Date.now();
  reads = 0;
  slow.length = 0;
  await desk.tick(now);
  const { holdings, day, crypto } = desk.state(Date.now());
  console.log(new Date(now).toISOString().slice(11, 19), `${Date.now() - now} ms`, reads, "reads |",
    holdings.map((h) => `${h.symbol} ${(100 * h.weight).toFixed(1)}%`).join(" ") || "nothing held", "|",
    day.map((d) => `${d.signal} ${d.side}`).join(" "), "|",
    crypto?.coins.map((c) => `${c.pair} ${(100 * c.target).toFixed(1)}%`).join(" "));
  for (const line of slow) console.log("   ", line);
  await new Promise((done) => setTimeout(done, 60_000 - (Date.now() % 60_000) + 3000));
}
console.log(store.events(50).map((e) => `${new Date(e.at).toISOString().slice(11, 19)} ${e.level} ${e.text}`).join("\n"));
console.log(store.trades(50).map((t) => JSON.stringify(t)).join("\n"));
