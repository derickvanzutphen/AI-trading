/** Details of the paper account and of the funds that only a request can tell. */

const headers = {
  "APCA-API-KEY-ID": process.env["ALPACA_KEY_ID"]!.trim(), "APCA-API-SECRET-KEY": process.env["ALPACA_SECRET_KEY"]!.trim(),
};
const get = async (url: string) => (await fetch(url, { headers })).json() as Promise<Record<string, unknown>>;
const account = await get("https://paper-api.alpaca.markets/v2/account");
const SHOWN = ["status", "crypto_status", "multiplier", "shorting_enabled", "cash", "buying_power", "regt_buying_power",
  "daytrading_buying_power", "non_marginable_buying_power", "intraday_buying_power", "effective_buying_power", "bod_dtbp"];
console.log("fields", Object.keys(account).join(" "));
console.log(SHOWN.map((k) => `${k}: ${String(account[k])}`).join("\n"));
for (const s of ["TQQQ", "SQQQ", "BITX", "BITU", "SBIT", "ETHU", "ETHT", "ETHD"]) {
  const a = await get(`https://paper-api.alpaca.markets/v2/assets/${s}`);
  console.log(s, a["name"], "| tradable", a["tradable"], "fractionable", a["fractionable"], "marginable", a["marginable"],
    "requirement", a["margin_requirement_long"]);
}
const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
const bars = await get(`https://data.alpaca.markets/v1beta3/crypto/us/bars?symbols=BTC/USD,ETH/USD&timeframe=30Min&start=${day}T14:00:00Z&limit=40`) as
  { bars?: Record<string, Record<string, unknown>[]> };
for (const [s, rows] of Object.entries(bars.bars ?? {})) {
  console.log(s, rows.slice(0, 14).map((b) => `${String(b["t"]).slice(11, 16)} volume ${String(b["v"])} trades ${String(b["n"])} vwap ok ${String(Math.abs(Number(b["vw"]) / Number(b["c"]) - 1) < 0.02)}`).join("\n    "));
}
