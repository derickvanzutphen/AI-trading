/**
 * Crypto trend following with an ensemble of Donchian channels.
 *
 * Each lookback is its own small strategy: buy when price breaks above the highest daily close
 * of the last N days, then trail a stop at the middle of the channel that can only move up.
 * The coin's signal is the share of lookbacks that are currently long.
 *
 * After Zarattini, Pagani and Barbon, "Catching Crypto Trends" (2025).
 */

export interface Leg {
  long: boolean;
  stop: number;
}

export interface Channel {
  high: number;
  low: number;
}

/** Channels from completed daily closes, oldest first. Null where history is too short. */
export function channels(
  closes: readonly number[], lookbacks: readonly number[],
): (Channel | null)[] {
  return lookbacks.map((n) => {
    if (closes.length < n) return null;
    let high = -Infinity;
    let low = Infinity;
    for (let i = closes.length - n; i < closes.length; i++) {
      high = Math.max(high, closes[i]!);
      low = Math.min(low, closes[i]!);
    }
    return { high, low };
  });
}

export function stepLeg(leg: Leg, channel: Channel | null, price: number): Leg {
  if (!channel) return { long: false, stop: 0 };
  const middle = (channel.high + channel.low) / 2;
  if (leg.long) {
    const stop = Math.max(leg.stop, middle);
    return price <= stop ? { long: false, stop: 0 } : { long: true, stop };
  }
  return price >= channel.high ? { long: true, stop: middle } : leg;
}

export const signal = (legs: readonly Leg[]): number =>
  legs.filter((l) => l.long).length / legs.length;
