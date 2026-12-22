/** The crypto pod: which coins to hold, and how much of each. */

import { std, sum } from "./stats.ts";
import { type Channel, channels, type Leg, signal, stepLeg } from "./trend.ts";

export interface CryptoRules {
  lookbacks: readonly number[];
  volatility: number;
  volatilityDays: number;
}

/** What a coin's completed days say. Recomputed once a day. */
export interface Outlook {
  channels: (Channel | null)[];
  /** Yearly volatility, or null when there is too little history to size a position. */
  volatility: number | null;
}

export function outlook(closes: readonly number[], rules: CryptoRules): Outlook {
  const recent = closes.slice(-rules.volatilityDays - 1);
  const returns = recent.slice(1).map((c, i) => c / recent[i]! - 1);
  const enough = returns.length >= (rules.volatilityDays * 2) / 3;
  return {
    channels: channels(closes, rules.lookbacks),
    volatility: enough ? std(returns) * Math.sqrt(365) : null,
  };
}

export const flat = (rules: CryptoRules): Leg[] =>
  rules.lookbacks.map(() => ({ long: false, stop: 0 }));

export const step = (legs: readonly Leg[], view: Outlook, price: number): Leg[] =>
  legs.map((leg, i) => stepLeg(leg, view.channels[i] ?? null, price));

/**
 * Share of the pod's capital for each of `slots` coins. Calm coins get bigger positions. Coins
 * passed as null get nothing. The total never passes 1, because the pod doesn't borrow.
 */
export function weigh(
  coins: readonly ({ legs: readonly Leg[]; view: Outlook } | null)[],
  rules: CryptoRules, slots = coins.length,
): number[] {
  const weights = coins.map((c) =>
    c?.view.volatility ? (signal(c.legs) * rules.volatility) / c.view.volatility / slots : 0);
  const gross = sum(weights);
  return gross > 1 ? weights.map((w) => w / gross) : weights;
}

/** Replay daily closes so a new bot starts with the positions it would already hold. */
export function warmUp(closes: readonly number[], rules: CryptoRules): Leg[] {
  const longest = Math.max(...rules.lookbacks);
  let legs = flat(rules);
  for (let d = Math.min(longest, closes.length - 1); d < closes.length; d++) {
    const past = closes.slice(Math.max(0, d - longest), d);
    legs = step(legs, { channels: channels(past, rules.lookbacks), volatility: null }, closes[d]!);
  }
  return legs;
}
