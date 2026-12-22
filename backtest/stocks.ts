/**
 * The stock pod: once a month, own the companies that rose most over the last year.
 *
 * After Jegadeesh and Titman, "Returns to Buying Winners and Selling Losers" (1993). The last
 * month is left out, because very recent winners tend to fall back first.
 */

import { mean } from "../src/core/stats.ts";

export interface StockRules {
  /** How many of the most traded companies to choose from, and how many to own. */
  universe: number;
  hold: number;
  /** The rise is measured from `from` trading days ago to `to` trading days ago. */
  from: number;
  to: number;
  /** Own nothing while the S&P 500 is under its average of this many days. */
  average: number;
}

export interface Company {
  symbol: string;
  /** Dollars traded over the last three months. */
  dollars: number;
  /** Price at the start and at the end of the year that is measured. */
  before: number;
  after: number;
}

export interface Asset { symbol: string; name: string; exchange: string }

const NOT_A_COMPANY = new RegExp("\\b(ETF|ETN|ETP|Fund|Funds|Trust|Notes?|Warrants?|Units?|Rights?|Preferred|Pfd|" +
  "iShares|ProShares|Direxion|SPDR|Vanguard|Invesco|WisdomTree|Global X|First Trust|VanEck|GraniteShares|" +
  "Bond|Index|Acquisition|Debentures?|Series [A-Z])\\b", "i");

/** Leaves out funds, bonds, warrants and shell companies, which Alpaca lists as stocks too. */
export const isCompany = (a: Asset): boolean => ["NYSE", "NASDAQ", "AMEX"].includes(a.exchange) &&
  /^[A-Z]{1,5}(\.[A-Z])?$/.test(a.symbol) && !NOT_A_COMPANY.test(a.name);

/** "Rocket Lab Corporation Common Stock" becomes "Rocket Lab". */
export const shortName = (name: string): string => name
  .replace(/,?\s+(Class [A-Z]\b|Common (Stock|Shares?)|Ordinary Shares?|American Depositary|Sponsored|ADS|ADR|Subordinate Voting|- New York Registry).*$/i, "")
  .replace(/(,?\s+(Inc|Incorporated|Corp|Corporation|Company|Co|Ltd|Limited|plc|N\.?V|S\.?A|SE|AG)\.?)+$/i, "")
  .trim() || name;

export const rise = (c: Company): number => c.after / c.before - 1;

export function strongest<C extends Company>(companies: readonly C[], rules: StockRules): C[] {
  return [...companies].sort((a, b) => b.dollars - a.dollars).slice(0, rules.universe)
    .filter((c) => rise(c) > 0 && Number.isFinite(rise(c)))
    .sort((a, b) => rise(b) - rise(a)).slice(0, rules.hold);
}

/** Whether the market is above its long average. `closes` ends with the latest one. */
export const calm = (closes: readonly number[], days: number): boolean =>
  closes.length >= days && closes.at(-1)! > mean(closes.slice(-days));
