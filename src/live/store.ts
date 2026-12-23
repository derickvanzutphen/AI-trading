/** The bot's memory, kept in the Durable Object's own SQLite database. */

export interface Trade {
  at: number;
  pod: string;
  symbol: string;
  side: string;
  /** Size as a share of the account. */
  weight: number;
  status: string;
  /** For a sale: profit or loss since the purchase. */
  gain: number | null;
  /** What the trade cost, fee included, against the price on screen just before it. */
  cost: number | null;
}

export interface Event {
  at: number;
  level: "info" | "warning" | "critical";
  text: string;
}

export interface Day {
  day: string;
  equity: number;
  /** Daily returns of the benchmarks, filled in once the full-market data is out. */
  benchmarks: Record<string, number> | null;
}

/** One page of the AI trader's diary. */
export interface Entry {
  at: number;
  /** Who acted: the model in a look, or the minute check at a stop, a goal or a risk limit. */
  by: "model" | "stop" | "goal" | "limit";
  comment: string;
  /** Sizes are shares of the account, below zero for a bet on a fall. */
  trades: { symbol: string; name: string; from: number; to: number; gain: number | null; why: string }[];
  /** Dollars paid for the model. */
  cost: number;
}

/** The part of Cloudflare's SQLite interface that is used here. Tests put Node's SQLite behind it. */
export interface Sql {
  exec(query: string, ...values: (string | number | null)[]): {
    toArray(): Record<string, unknown>[];
    one(): Record<string, unknown>;
  };
}

export class Store {
  readonly #sql: Sql;

  constructor(sql: Sql) {
    this.#sql = sql;
    sql.exec(`
      CREATE TABLE IF NOT EXISTS memory (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS equity (at INTEGER PRIMARY KEY, value REAL NOT NULL);
      CREATE TABLE IF NOT EXISTS days (day TEXT PRIMARY KEY, equity REAL NOT NULL, benchmarks TEXT);
      CREATE TABLE IF NOT EXISTS trades (
        id TEXT PRIMARY KEY, at INTEGER NOT NULL, pod TEXT NOT NULL, symbol TEXT NOT NULL,
        side TEXT NOT NULL, weight REAL NOT NULL, status TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY, at INTEGER NOT NULL, level TEXT NOT NULL, text TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS diary (id INTEGER PRIMARY KEY, entry TEXT NOT NULL);
    `);
    // The desk opened with a smaller table of trades.
    const columns = sql.exec("SELECT name FROM pragma_table_info('trades')").toArray();
    for (const column of ["gain", "cost"]) {
      if (!columns.some((c) => c["name"] === column)) {
        sql.exec(`ALTER TABLE trades ADD COLUMN ${column} REAL`);
      }
    }
  }

  get<T>(key: string): T | null {
    const row = this.#sql.exec("SELECT value FROM memory WHERE key = ?", key).toArray()[0];
    return row ? (JSON.parse(row["value"] as string) as T) : null;
  }

  set(key: string, value: unknown): void {
    this.#sql.exec("INSERT OR REPLACE INTO memory VALUES (?, ?)", key, JSON.stringify(value));
  }

  addEquity(at: number, value: number): void {
    this.#sql.exec("INSERT OR REPLACE INTO equity VALUES (?, ?)", at, value);
  }

  equitySince(at: number): { at: number; value: number }[] {
    return this.#sql.exec("SELECT at, value FROM equity WHERE at >= ? ORDER BY at", at)
      .toArray() as unknown as { at: number; value: number }[];
  }

  setDay(day: string, equity: number): void {
    this.#sql.exec(
      `INSERT INTO days (day, equity) VALUES (?, ?)
       ON CONFLICT (day) DO UPDATE SET equity = excluded.equity`, day, equity);
  }

  setBenchmarks(day: string, returns: Record<string, number>): void {
    this.#sql.exec("UPDATE days SET benchmarks = ? WHERE day = ?", JSON.stringify(returns), day);
  }

  days(): Day[] {
    return this.#sql.exec("SELECT * FROM days ORDER BY day").toArray().map((r) => ({
      day: r["day"] as string, equity: r["equity"] as number,
      benchmarks: r["benchmarks"] ? JSON.parse(r["benchmarks"] as string) : null,
    }));
  }

  addTrade(id: string, t: Trade): void {
    this.#sql.exec("INSERT OR REPLACE INTO trades VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      id, t.at, t.pod, t.symbol, t.side, t.weight, t.status, t.gain, t.cost);
  }

  trades(limit: number): Trade[] {
    return this.#sql.exec(
      "SELECT at, pod, symbol, side, weight, status, gain, cost FROM trades ORDER BY at DESC LIMIT ?",
      limit).toArray() as unknown as Trade[];
  }

  /** Totals over every trade so far. The average cost counts each trade by its size. */
  tradeTotals(): { count: number; sales: number; wins: number; cost: number | null } {
    return this.#sql.exec(`
      SELECT count(*) AS count, count(gain) AS sales, coalesce(sum(gain > 0), 0) AS wins,
        sum(cost * weight) / sum(CASE WHEN cost IS NULL THEN NULL ELSE weight END) AS cost
      FROM trades`).one() as unknown as ReturnType<Store["tradeTotals"]>;
  }

  log(at: number, level: Event["level"], text: string): void {
    this.#sql.exec("INSERT INTO events (at, level, text) VALUES (?, ?, ?)", at, level, text);
  }

  events(limit: number): Event[] {
    return this.#sql.exec("SELECT at, level, text FROM events ORDER BY id DESC LIMIT ?", limit)
      .toArray() as unknown as Event[];
  }

  addEntry(entry: Entry): void {
    this.#sql.exec("INSERT INTO diary (entry) VALUES (?)", JSON.stringify(entry));
  }

  /** Latest first. */
  diary(limit: number): Entry[] {
    return this.#sql.exec("SELECT entry FROM diary ORDER BY id DESC LIMIT ?", limit).toArray()
      .map((r) => JSON.parse(r["entry"] as string) as Entry);
  }

  /** Minute-level history is only needed for the last month's chart. */
  prune(before: number): void {
    this.#sql.exec("DELETE FROM equity WHERE at < ?", before);
  }
}
