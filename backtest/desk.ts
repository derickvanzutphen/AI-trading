/** The whole desk exactly as configured, in one simulated account. */

import { config } from "../src/config.ts";
import type { DayMarket } from "../src/core/daytrade.ts";
import type { Side } from "../src/core/intraday.ts";
import { loadCalendar, loadMinutes, sessions } from "./alpaca.ts";
import { type Hourly, loadHourly } from "./binance.ts";
import { type DayResult, dayTrade, firstOf, madeUpFunds, realFunds } from "./daytrade.ts";
import type { Result } from "./engine.ts";
import { loadCoin, usSessions } from "./minutes.ts";
import { type Pod, together } from "./pods.ts";
import { costOf, halfSpreads } from "./spreads.ts";

export const END = "2026-11-30";
/** The funds that follow coins started in 2023 and 2024. */
export const COIN_FUNDS = "2024-07";

export type Calendar = ReadonlyMap<string, number>;

/**
 * Day trades in one market, at the spreads that were really quoted. Before a coin's funds existed,
 * they are made up from the coin's own price.
 */
export async function dayPod(market: DayMarket, calendar: Calendar): Promise<DayResult> {
  const coin = market.signal.endsWith("/USD") ? market.signal.replace("/USD", "") : null;
  const [up, down] = (await loadMinutes([market.up, market.down], END)).map((m) => sessions(m, calendar));
  const signal = coin ? usSessions(await loadCoin(coin, "2018-01", END.slice(0, 7)), calendar)
    : sessions((await loadMinutes([market.signal], END))[0]!, calendar);
  const real = realFunds(signal, up!, down!);
  const cost = costOf(await halfSpreads([market.up, market.down], END, coin ? COIN_FUNDS : undefined));
  return dayTrade(signal, coin ? firstOf(real, madeUpFunds(signal, market.leverage)) : real, market, {
    cost: (day: string, side: Side) => cost(side === 1 ? market.up : market.down, day),
  });
}

export interface Desk {
  result: Result;
  pods: Pod[];
  hourly: Hourly;
  calendar: Calendar;
}

export async function simulateDesk(): Promise<Desk> {
  const hourly = await loadHourly(config.crypto.pairs.map((p) => p.replace("/USD", "")), "2018-01", END.slice(0, 7));
  const calendar = await loadCalendar(END);
  const pods: Pod[] = [];
  for (const market of config.day.markets) {
    pods.push({ name: market.signal, intraday: true, ...await dayPod(market, calendar) });
  }
  const shares = [config.crypto.share, ...pods.map(() => 1)];
  return { result: together(hourly, pods, shares, calendar), pods, hourly, calendar };
}
