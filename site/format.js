/** How numbers, dates and names are written, on every page. */

import { el } from "./chart.js";

export const DESK = "var(--desk)";
export const MARKET = "var(--market)";
export const QUIET = "var(--quiet)";
export const AI = "var(--ai)";

export const $ = (id) => document.getElementById(id);
export const percent = (x, digits = 0) => {
  const text = Math.abs(100 * x).toFixed(digits);
  return `${x < 0 && Number(text) ? "−" : ""}${text}%`;
};
export const signed = (x, digits = 1) =>
  (x > 0 && Number((100 * x).toFixed(digits)) ? "+" : "") + percent(x, digits);
export const date = (iso, options = { day: "numeric", month: "long", year: "numeric" }) =>
  new Date(`${iso}T12:00Z`).toLocaleDateString("en-GB", { ...options, timeZone: "UTC" });
export const clock = (ms, options = { dateStyle: "medium", timeStyle: "short" }) =>
  new Date(ms).toLocaleString("en-GB", options);
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** What a symbol stands for, and how to write it. Coins trade as pairs with the dollar. */
export const NAMES = {
  BTC: "Bitcoin", ETH: "Ether", SOL: "Solana", QQQ: "Nasdaq-100",
  TQQQ: "Nasdaq-100, 3× up", SQQQ: "Nasdaq-100, 3× down",
};
export const ticker = (symbol) => symbol.replace(/\/?USD$/, "");
export const nameOf = (symbol) => NAMES[ticker(symbol)] ?? ticker(symbol);
export const dollars = (x) => x.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

/** A share of the account with a bar. A bet on a fall has an outlined bar. */
export const share = (weight, widest, colour, digits = 1) => el("div", { class: "share" }, el("b", {}, percent(Math.abs(weight), digits)),
  el("i", { style: `width:${(100 * Math.abs(weight)) / widest}%;${weight < 0 ? `border:2px solid ${colour}` : `background:${colour}`}` }));

export const read = async (path) => {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response.json();
};
