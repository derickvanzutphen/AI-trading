/**
 * Every setting the desk trades by. The backtest and the live bot both read this file, so what
 * was tested is what runs.
 */

import type { CryptoRules } from "./core/crypto.ts";
import type { Bands } from "./core/book.ts";
import type { DayMarket } from "./core/daytrade.ts";
import type { Limits } from "./core/risk.ts";

export interface Config {
  run: number;
  crypto: CryptoRules & { share: number; pairs: string[] };
  day: { noiseDays: number; markets: DayMarket[] };
  limits: Limits;
  bands: Bands;
}

export const config: Config = {
  /** Raise by one to restart after a hard stop. The old peak is forgotten. */
  run: 1,

  crypto: {
    /** Share of the account this pod may use. */
    share: 1,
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
    markets: [
      { signal: "QQQ", up: "TQQQ", down: "SQQQ", leverage: 3, volatility: 0.02 },
      { signal: "BTC/USD", up: "BITX", down: "SBIT", leverage: 2, volatility: 0.01 },
      { signal: "ETH/USD", up: "ETHU", down: "ETHD", leverage: 2, volatility: 0.01 },
    ],
  },

  limits: {
    single: 0.7,
    /** No borrowing: positions never add up to more than the account. */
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
