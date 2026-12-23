/** The night pod. Money that is idle in the evening owns the Nasdaq until the next morning. */

import { mean, std } from "./stats.ts";

export interface NightRules {
  /** The fund that is watched, the leveraged fund that is held, and how many times the daily move it makes. */
  signal: string;
  fund: string;
  leverage: number;
  /** Stay out while the signal is below its average of this many days. Zero for never. */
  average: number;
  /** Daily volatility a night is sized for, as a share of the account. Higher is riskier. */
  volatility: number;
}

/** How many daily moves tell how wild the market is. */
const RECENT = 20;

/** Share of the account to hold tonight. `closes` ends yesterday, and `price` is the price now. */
export function nightWeight(
  closes: readonly number[], price: number, { average, volatility, leverage }: Omit<NightRules, "signal" | "fund">,
): number {
  if (average && price <= mean([...closes.slice(1 - average), price])) return 0;
  const recent = [...closes.slice(-RECENT), price];
  const daily = std(recent.slice(1).map((c, i) => c / recent[i]! - 1));
  return Math.min(1, volatility / leverage / daily);
}
