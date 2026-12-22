/** What a live scan of every US company would need from Alpaca. */

import { isCompany } from "../src/core/stocks.ts";

const headers = {
  "APCA-API-KEY-ID": process.env["ALPACA_KEY_ID"]!.trim(), "APCA-API-SECRET-KEY": process.env["ALPACA_SECRET_KEY"]!.trim(),
};
interface Asset { symbol: string; name: string; exchange: string; status: string; tradable: boolean; fractionable: boolean; attributes?: string[] }
const began = Date.now();
const text = await (await fetch("https://paper-api.alpaca.markets/v2/assets?status=active&asset_class=us_equity", { headers })).text();
const assets = JSON.parse(text) as Asset[];
const list = assets.filter(isCompany);
console.log("assets", assets.length, "bytes", text.length, "ms", Date.now() - began, "| companies", list.length,
  "tradable", list.filter((a) => a.tradable).length, "fractionable", list.filter((a) => a.fractionable).length);
console.log(list.slice(0, 4000).filter((_, i) => i % 97 === 0).map((a) => `${a.symbol}: ${a.name}`).join("\n"));
const known = ["AAPL", "NVDA", "BRK.B", "TSM", "SPY", "QQQ", "O", "PLTR", "GOOGL", "GOOG"];
for (const s of known) console.log(s, JSON.stringify(assets.find((a) => a.symbol === s)));
const symbols = list.map((a) => a.symbol);
for (const count of [300, 1000, 2000]) {
  for (const [timeframe, start, end] of [["1Month", "2026-09-01", "2026-11-30"], ["1Day", "2026-10-28", "2026-10-30"]] as const) {
    let [pages, rows, token, status] = [0, 0, "", 0];
    const t0 = Date.now();
    let note = "";
    do {
      const q = new URLSearchParams({ symbols: symbols.slice(0, count).join(","), timeframe, start, end, feed: "sip", adjustment: "all", limit: "10000", ...(token && { page_token: token }) });
      const r = await fetch(`https://data.alpaca.markets/v2/stocks/bars?${q}`, { headers });
      status = r.status;
      pages++;
      if (!r.ok) { note = (await r.text()).slice(0, 200); break; }
      const page = await r.json() as { bars: Record<string, { t: string; vw: number; v: number }[]>; next_page_token: string | null };
      rows += Object.values(page.bars).reduce((n, b) => n + b.length, 0);
      if (pages === 1 && page.bars["AAPL"]) note = JSON.stringify(page.bars["AAPL"].map((b) => [b.t, Math.round(b.vw * b.v / 1e6)]));
      token = page.next_page_token ?? "";
    } while (token);
    console.log(count, timeframe, "status", status, "pages", pages, "rows", rows, "ms", Date.now() - t0, note);
  }
}
