/** The whole desk exactly as configured, in one simulated account. */

import { config } from "../src/config.ts";
import type { DayMarket } from "../src/core/daytrade.ts";
import { loadCalendar, loadMinutes, sessions } from "./alpaca.ts";
import { type Hourly, loadHourly } from "./binance.ts";
import { type DayResult, dayTrade, realFunds } from "./daytrade.ts";
import { nasdaqNights } from "./idle.ts";
import { type Pod, together } from "./pods.ts";
import { costOf, halfSpreads } from "./spreads.ts";

export const END = "2026-11-30";

/** Day trades in one market, at the spreads that were really quoted. */
async function dayPod(market: DayMarket, calendar: ReadonlyMap<string, number>): Promise<DayResult> {
  const { signal, up, down } = market;
  const [watched, ups, downs] = (await loadMinutes([signal, up, down], END)).map((m) => sessions(m, calendar));
  const cost = costOf(await halfSpreads([up, down], END));
  return dayTrade(watched!, realFunds(watched!, ups!, downs!), market, {
    cost: (day, side) => cost(side === 1 ? up : down, day),
  });
}

/**
 * The day trades as configured, one pod for each market. A dollar of a day trade ties up less than a
 * dollar of the desk's own money, and it is the money tied up that counts as exposure.
 */
export async function dayPods(calendar: ReadonlyMap<string, number>, margin = config.day.margin): Promise<Pod[]> {
  const pods: Pod[] = [];
  for (const market of config.day.markets) {
    const { days, returns, exposure } = await dayPod(market, calendar);
    const cut = exposure.map((x) => (x > config.limits.single ? config.limits.single / x : 1));
    pods.push({
      name: market.signal, intraday: true, days,
      returns: returns.map((r, i) => r * cut[i]!), exposure: exposure.map((x, i) => x * cut[i]! * margin),
    });
  }
  return pods;
}

/** The nights as configured, at the spreads that were really quoted. */
export async function nightPod(calendar: ReadonlyMap<string, number>, rules = config.night): Promise<Pod> {
  const { signal, fund } = rules;
  const [watched, held] = (await loadMinutes([signal, fund], END)).map((m) => sessions(m, calendar));
  const cost = costOf(await halfSpreads([fund], END));
  return { name: "night", night: true, turn: 1, ...nasdaqNights(watched!, held!, rules, (day) => cost(fund, day)) };
}

/** The desk with all its sources of profit, and each of them alone in the same account. */
export async function simulateDesk({ margin = config.day.margin, nights = true } = {}) {
  const { crypto } = config;
  const hourly: Hourly = await loadHourly(crypto.pairs.map((p) => p.replace("/USD", "")), "2018-01", END.slice(0, 7));
  const calendar = await loadCalendar(END);
  const pods = [...await dayPods(calendar, margin), ...(nights ? [await nightPod(calendar)] : [])];
  const run = (shares: number[]) => together(hourly, pods, shares, calendar);
  const shares = [crypto.share, ...pods.map(() => 1)];
  return {
    desk: run(shares),
    parts: shares.map((_, k) => ({ name: k ? pods[k - 1]!.name : "crypto", result: run(shares.map((s, i) => (i === k ? s : 0))) })),
  };
}
