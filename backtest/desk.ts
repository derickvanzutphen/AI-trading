/** The whole desk exactly as configured: every pod with a share, in one simulated account. */

import { config } from "../src/config.ts";
import { calm, isCompany } from "../src/core/stocks.ts";
import { listings, loadCalendar, loadDaily, loadMinutes, loadTable, sessions, type Table } from "./alpaca.ts";
import { type Hourly, loadHourly } from "./binance.ts";
import { type DayResult, dayTrade, realFunds } from "./daytrade.ts";
import type { Result } from "./engine.ts";
import { stockMomentum, type StockResult } from "./momentum.ts";
import { type Pod, together } from "./pods.ts";
import { halfSpreads } from "./spreads.ts";

export const END = "2026-11-30";
/** Slippage and the regulatory fee on sales, on top of half the spread. */
const SLIPPAGE = 0.0001;
/** Cost of trading one of the most traded single stocks. */
const STOCK_COST = 0.001;

export type Calendar = ReadonlyMap<string, number>;

/** Day trades in one market at the spreads that were really quoted that year. */
export async function dayPod(market: (typeof config.day.markets)[number], calendar: Calendar, options: {
  width?: number; delay?: number;
} = {}): Promise<DayResult> {
  const symbols = [market.signal, market.up, market.down];
  const [signal, up, down] = (await loadMinutes(symbols, END)).map((m) => sessions(m, calendar));
  const half = await halfSpreads([market.up, market.down], END);
  return dayTrade(signal!, realFunds(signal!, up!, down!), config.day, {
    ...options, cost: (day, side) => half.get(side === 1 ? market.up : market.down)!.get(day.slice(0, 4))! + SLIPPAGE,
  });
}

/** Every US company since 2016, with those that were delisted later. */
export async function companies(calendar: Calendar): Promise<Table> {
  const symbols = (await listings()).filter(isCompany).map((a) => a.symbol);
  return loadTable([...new Set(symbols)].sort(), [...calendar.keys()], END);
}

export async function stockPod(calendar: Calendar, cost = STOCK_COST): Promise<StockResult> {
  const { market, average } = config.stocks;
  const table = await companies(calendar);
  const index = (await loadDaily([market], END)).get(market)!;
  const closes = table.days.map((d) => index.get(d) ?? NaN);
  const up = (day: number) => calm(closes.slice(Math.max(0, day - average + 1), day + 1), average);
  return stockMomentum(table, config.stocks, up, cost);
}

export interface Desk {
  result: Result;
  /** Every pod besides crypto, and the share of each, with crypto first. */
  pods: Pod[];
  shares: number[];
  hourly: Hourly;
  calendar: Calendar;
}

export async function simulateDesk(): Promise<Desk> {
  const hourly = await loadHourly(config.crypto.pairs.map((p) => p.replace("/USD", "")), "2018-01", END.slice(0, 7));
  const calendar = await loadCalendar(END);
  const pods: Pod[] = [];
  const shares = [config.crypto.share];
  if (config.day.share) {
    for (const market of config.day.markets) {
      pods.push({ name: `Day trades, ${market.signal}`, intraday: true, ...await dayPod(market, calendar) });
      shares.push(config.day.share);
    }
  }
  if (config.stocks.share) {
    pods.push({ name: "Strongest stocks", ...await stockPod(calendar) });
    shares.push(config.stocks.share);
  }
  return { result: together(hourly, pods, shares, calendar), pods, shares, hourly, calendar };
}
