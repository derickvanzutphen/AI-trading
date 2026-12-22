/** Hourly crypto history from Binance's public archive, cached on disk. */

import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
const ARCHIVE = "https://data.binance.vision/data/spot/monthly/klines";

export interface Hourly {
  coins: string[];
  /** Start of each hour, in milliseconds. */
  time: number[];
  /** Milliseconds from one price to the next, if it isn't an hour. */
  step?: number;
  /** close[coin][hour], NaN before listing. */
  close: Float64Array[];
  volume: Float64Array[];
}

async function month(coin: string, ym: string, dir: string): Promise<string> {
  const csv = `${dir}/${coin}-${ym}.csv`;
  try {
    return await readFile(csv, "utf8");
  } catch { /* not cached yet */ }
  const name = `${coin}USDT-1h-${ym}`;
  let text = "";
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(`${ARCHIVE}/${coin}USDT/1h/${name}.zip`);
    if (r.status === 404) break;
    if (r.ok) {
      const zip = `${dir}/${name}.zip`;
      await writeFile(zip, Buffer.from(await r.arrayBuffer()));
      text = (await run("unzip", ["-p", zip], { maxBuffer: 1 << 26 })).stdout;
      await run("rm", [zip]);
      break;
    }
    if (attempt === 4) throw new Error(`${name}: HTTP ${r.status}`);
    await new Promise((f) => setTimeout(f, 1000 * 2 ** attempt));
  }
  await writeFile(csv, text);
  return text;
}

export async function loadHourly(coins: string[], from: string, to: string): Promise<Hourly> {
  const dir = "data/binance";
  await mkdir(dir, { recursive: true });
  const months: string[] = [];
  for (let d = new Date(`${from}-01T00:00Z`); d <= new Date(`${to}-01T00:00Z`);) {
    months.push(d.toISOString().slice(0, 7));
    d.setUTCMonth(d.getUTCMonth() + 1);
  }
  const start = Date.parse(`${from}-01T00:00Z`);
  const end = new Date(`${to}-01T00:00Z`);
  end.setUTCMonth(end.getUTCMonth() + 1);
  const n = (end.getTime() - start) / 3_600_000;
  const time = Array.from({ length: n }, (_, i) => start + i * 3_600_000);
  const close = coins.map(() => new Float64Array(n).fill(NaN));
  const volume = coins.map(() => new Float64Array(n));
  const jobs = coins.flatMap((c, j) => months.map((m) => ({ c, j, m })));
  await Promise.all(Array.from({ length: 16 }, async () => {
    for (let job = jobs.pop(); job; job = jobs.pop()) {
      for (const line of (await month(job.c, job.m, dir)).split("\n")) {
        const f = line.split(",");
        let t = Number(f[0]);
        if (!t) continue;
        if (t > 1e14) t /= 1000; // microseconds since 2025
        const i = (t - start) / 3_600_000;
        close[job.j]![i] = Number(f[4]);
        volume[job.j]![i] = Number(f[7]);
      }
    }
  }));
  // Short exchange outages keep the last price, as a live bot would have seen.
  for (const c of close) {
    for (let i = 1, gap = 0; i < n; i++) {
      gap = Number.isNaN(c[i]!) ? gap + 1 : 0;
      if (gap && gap <= 48) c[i] = c[i - 1]!;
    }
  }
  return { coins, time, close, volume };
}
