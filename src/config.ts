/**
 * Every setting the desk trades by. The backtest and the live bot both read this file, so what
 * was tested is what runs.
 */

import type { CryptoRules } from "./core/crypto.ts";
import type { Bands } from "./core/book.ts";
import type { DayMarket } from "./core/daytrade.ts";
import type { NightRules } from "./core/night.ts";
import type { Limits } from "./core/risk.ts";

export interface Config {
  run: number;
  crypto: CryptoRules & { share: number; pairs: string[] };
  day: { noiseDays: number; margin: number; markets: DayMarket[] };
  night: NightRules;
  limits: Limits;
  bands: Bands;
}

export const config: Config = {
  /** Raise by one to restart after a hard stop. The old peak is forgotten. */
  run: 1,

  crypto: {
    /** Share of the account this pod may use. Set so that the day trades add no extra risk. */
    share: 0.95,
    /** The coins whose bid-ask spread on Alpaca was under 0.12% when measured in Dec 2026. */
    pairs: ["BTC/USD", "ETH/USD", "SOL/USD"],
    lookbacks: [5, 10, 20, 30, 60, 90, 150, 250, 360],
    /** Yearly volatility each coin is sized for. 1 means 100%. Higher is riskier. */
    volatility: 1,
    volatilityDays: 90,
  },

  day: {
    /** Sessions that tell what a normal move is. */
    noiseDays: 14,
    /** What Alpaca wants to see for each dollar of a fund that moves three times as much. The rest is
     *  borrowed until the close, which costs nothing. */
    margin: 0.75,
    markets: [{ signal: "QQQ", up: "TQQQ", down: "SQQQ", leverage: 3, volatility: 0.04 }],
  },

  /** From five minutes before the close to five minutes after the next open, with idle money only. */
  night: { signal: "QQQ", fund: "TQQQ", leverage: 3, average: 200, volatility: 0.02 },

  limits: {
    single: 0.7,
    /** The share of the desk's own money that may be in use. Nothing is borrowed overnight. */
    gross: 1,
    dailyLoss: 0.08,
    stop: 0.5,
    /** Tested and left off: braking from a 20% fall cost 4 points of return a year and
     *  barely changed the deepest fall. */
    brake: null,
  },

  /** Skip trades that would change a position by less than this. */
  bands: { relative: 0.25, absolute: 0.02 },
};
