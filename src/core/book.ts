/** Turns target weights into orders. The backtest and the live bot both use this. */

export interface OrderPlan {
  symbol: string;
  side: "buy" | "sell";
  /** Dollars to trade. */
  value: number;
  /** Sell the whole position, whatever it is worth by the time the order arrives. */
  close: boolean;
}

export interface Bands {
  /** Ignore changes smaller than this share of the position... */
  relative: number;
  /** ...or smaller than this share of the account. */
  absolute: number;
}

export function planOrders(
  equity: number,
  held: ReadonlyMap<string, number>,
  targets: ReadonlyMap<string, number>,
  bands: Bands,
  /** A position that has grown past this share of the account is cut, however small the excess. */
  cap = Infinity,
): OrderPlan[] {
  const orders: OrderPlan[] = [];
  for (const symbol of new Set([...held.keys(), ...targets.keys()])) {
    const now = held.get(symbol) ?? 0;
    const target = Math.max(0, targets.get(symbol) ?? now / equity) * equity;
    const change = target - now;
    if (target === 0) {
      if (now > 0) orders.push({ symbol, side: "sell", value: now, close: true });
    } else if (
      (now > cap * equity && change < 0) || Math.abs(change) > Math.max(bands.relative * Math.max(target, now), bands.absolute * equity)
    ) {
      orders.push({
        symbol, side: change > 0 ? "buy" : "sell", value: Math.abs(change), close: false,
      });
    }
  }
  // Sells first, because their cash pays for the buys.
  return orders.sort((a, b) => Number(a.side === "buy") - Number(b.side === "buy"));
}
