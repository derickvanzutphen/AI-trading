/** Crypto prices for every minute since 2018, from Binance's public archive, cached on disk. */

import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import type { Session } from "./alpaca.ts";
import { newYorkTime } from "../src/live/alpaca.ts";

const run = promisify(execFile);
const ARCHIVE = "https://data.binance.vision/data/spot/monthly/klines";
const DIR = "data/minutes";
const MINUTE = 60_000;

export interface CoinMinutes {
  /** Start of the first minute, in milliseconds. */
  start: number;
  /** Price at the end of each minute. A minute without a trade keeps the last price. */
  close: Float32Array;
  high: Float32Array;
  low: Float32Array;
  /** Dollars and coins traded in each minute. */
  dollars: Float32Array;
  coins: Float32Array;
}

async function month(coin: string, ym: string): Promise<Float32Array> {
  const file = `${DIR}/${coin}-${ym}.bin`;
  try {
    const raw = await readFile(file);
    return new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  } catch { /* not cached yet */ }
  const start = Date.parse(`${ym}-01T00:00Z`);
  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth() + 1);
  const n = (end.getTime() - start) / MINUTE;
  const out = new Float32Array(n * 5).fill(NaN);
  const name = `${coin}USDT-1m-${ym}`;
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(`${ARCHIVE}/${coin}USDT/1m/${name}.zip`);
    if (r.status === 404) break;
    if (r.ok) {
      const zip = `${DIR}/${name}.zip`;
      await writeFile(zip, Buffer.from(await r.arrayBuffer()));
      const { stdout } = await run("unzip", ["-p", zip], { maxBuffer: 1 << 27 });
      await run("rm", [zip]);
      for (const line of stdout.split("\n")) {
        const f = line.split(",");
        let t = Number(f[0]);
        if (!t) continue;
        if (t > 1e14) t /= 1000;
        const i = Math.round((t - start) / MINUTE) * 5;
        out.set([Number(f[4]), Number(f[2]), Number(f[3]), Number(f[7]), Number(f[5])], i);
      }
      break;
    }
    if (attempt === 4) throw new Error(`${name}: HTTP ${r.status}`);
    await new Promise((f) => setTimeout(f, 1000 * 2 ** attempt));
  }
  await writeFile(file, new Uint8Array(out.buffer));
  return out;
}

export async function loadCoin(coin: string, from: string, to: string): Promise<CoinMinutes> {
  await mkdir(DIR, { recursive: true });
  const months: string[] = [];
  for (let d = new Date(`${from}-01T00:00Z`); d.toISOString().slice(0, 7) <= to; d.setUTCMonth(d.getUTCMonth() + 1)) {
    months.push(d.toISOString().slice(0, 7));
  }
  const parts: Float32Array[] = new Array(months.length);
  let next = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let i = next++; i < months.length; i = next++) parts[i] = await month(coin, months[i]!);
  }));
  const n = parts.reduce((s, p) => s + p.length / 5, 0);
  const [close, high, low, dollars, coins] = Array.from({ length: 5 }, () => new Float32Array(n)) as
    [Float32Array, Float32Array, Float32Array, Float32Array, Float32Array];
  let at = 0;
  let last = NaN;
  for (const p of parts) {
    for (let i = 0; i < p.length; i += 5, at++) {
      const traded = !Number.isNaN(p[i]!);
      close[at] = last = traded ? p[i]! : last;
      high[at] = traded ? p[i + 1]! : last;
      low[at] = traded ? p[i + 2]! : last;
      dollars[at] = traded ? p[i + 3]! : 0;
      coins[at] = traded ? p[i + 4]! : 0;
    }
  }
  return { start: Date.parse(`${from}-01T00:00Z`), close, high, low, dollars, coins };
}

/** The hours in which US funds trade, cut out of a coin's round-the-clock prices. */
export function usSessions(m: CoinMinutes, calendar: ReadonlyMap<string, number>): Session[] {
  const out: Session[] = [];
  for (const [day, length] of calendar) {
    const first = (newYorkTime(day, "09:30") - m.start) / MINUTE;
    if (first < 1 || first + length > m.close.length || Number.isNaN(m.close[first - 1]!)) continue;
    const s: Session = {
      day, length, open: m.close[first - 1]!,
      close: Float64Array.from(m.close.subarray(first, first + length)),
      high: Float64Array.from(m.high.subarray(first, first + length)),
      low: Float64Array.from(m.low.subarray(first, first + length)),
      dollars: new Float64Array(length), shares: new Float64Array(length),
    };
    let [dollars, shares] = [0, 0];
    for (let i = 0; i < length; i++) {
      s.dollars[i] = dollars += m.dollars[first + i]!;
      s.shares[i] = shares += m.coins[first + i]!;
    }
    out.push(s);
  }
  return out;
}
