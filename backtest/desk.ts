/** The whole desk exactly as configured, in one simulated account. */

import { config } from "../src/config.ts";
import type { DayMarket } from "../src/core/daytrade.ts";
import { loadCalendar, loadMinutes, sessions } from "./alpaca.ts";
import { type Hourly, loadHourly } from "./binance.ts";
import { type DayResult, dayTrade, realFunds } from "./daytrade.ts";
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

/** The day trades as configured, one pod for each market. */
export async function dayPods(calendar: ReadonlyMap<string, number>): Promise<Pod[]> {
  const pods: Pod[] = [];
  for (const market of config.day.markets) {
    pods.push({ name: market.signal, intraday: true, ...await dayPod(market, calendar) });
  }
  return pods;
}

/** The desk with all its sources of profit, and each of them alone in the same account. */
export async function simulateDesk() {
  const { crypto } = config;
  const hourly: Hourly = await loadHourly(crypto.pairs.map((p) => p.replace("/USD", "")), "2018-01", END.slice(0, 7));
  const calendar = await loadCalendar(END);
  const pods = await dayPods(calendar);
  const run = (shares: number[]) => together(hourly, pods, shares, calendar);
  const shares = [crypto.share, ...pods.map(() => 1)];
  return {
    desk: run(shares),
    parts: shares.map((_, k) => ({ name: k ? pods[k - 1]!.name : "crypto", result: run(shares.map((s, i) => (i === k ? s : 0))) })),
  };
}
