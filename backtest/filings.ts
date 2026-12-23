/**
 * When each company reported something itself, from the public archive of the US regulator, the SEC.
 *
 * Results, deals, new managers and lawsuits have to be filed at once, and the archive keeps the
 * second at which each filing came out. It is free, complete, and includes companies that are gone.
 */

import { execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
const DIR = "data/filings";
const TEMPORARY = `${DIR}/temporary`;
const NEWS = new Set(["8-K", "6-K", "10-Q", "10-K"]);
const FIRST = "2015-12-01";

export interface Company {
  /** The company's number at the SEC. */
  cik: number;
  /** Its industry, as a four-digit code. The first two digits name the group. */
  industry: number;
  /** When it filed news, in milliseconds, oldest first. */
  news: number[];
}

interface Filings { form: string[]; acceptanceDateTime: string[] }
interface Submissions { sic: string; filings: { recent: Filings; files: { name: string; filingTo: string }[] } }

async function download(url: string, file: string): Promise<boolean> {
  for (let attempt = 1; ; attempt++) {
    const r = await fetch(url, { headers: { "user-agent": "research-client/1.0" } });
    if (r.status === 404) return false;
    if (r.ok) {
      await pipeline(Readable.fromWeb(r.body as Parameters<typeof Readable.fromWeb>[0]), createWriteStream(file));
      return true;
    }
    if (attempt === 4) throw new Error(`${url}: HTTP ${r.status}`);
    await new Promise((done) => setTimeout(done, 10_000 * attempt));
  }
}

const letters = (symbol: string) => symbol.toUpperCase().replace(/[^A-Z]/g, "");
const quarterOf = (day: string) => Number(day.slice(0, 4)) * 4 + Math.floor((Number(day.slice(5, 7)) - 1) / 3);

/**
 * Which company used a symbol in which quarter. Managers have to report trades in their own shares,
 * and those forms name both the symbol and the company.
 */
async function issuers(end: string): Promise<Map<string, Map<number, Map<number, number>>>> {
  const out = new Map<string, Map<number, Map<number, number>>>();
  const folders = ["structureddata", "datastandardsinnovation"];
  for (let q = quarterOf("2016-01-01"); q < quarterOf(end); q++) {
    const name = `${Math.floor(q / 4)}q${(q % 4) + 1}_form345.zip`;
    const file = `${TEMPORARY}/${name}`;
    let found = false;
    for (const folder of folders) {
      found ||= await download(`https://www.sec.gov/files/${folder}/data/insider-transactions-data-sets/${name}`, file);
    }
    if (!found) throw new Error(`${name} isn't in the archive`);
    const { stdout } = await run("unzip", ["-p", file, "SUBMISSION.tsv"], { maxBuffer: 1 << 28 });
    const [head, ...lines] = stdout.split("\n");
    const columns = head!.trim().split("\t");
    const [cikAt, symbolAt] = ["ISSUERCIK", "ISSUERTRADINGSYMBOL"].map((c) => columns.indexOf(c));
    for (const line of lines) {
      const fields = line.split("\t");
      const cik = Number(fields[cikAt!]);
      for (const symbol of new Set((fields[symbolAt!] ?? "").split(/[\s,;:()[\]]+/).map(letters))) {
        if (!symbol || symbol.length > 6) continue;
        if (!out.has(symbol)) out.set(symbol, new Map());
        const quarters = out.get(symbol)!;
        if (!quarters.has(q)) quarters.set(q, new Map());
        const counts = quarters.get(q)!;
        counts.set(cik, (counts.get(cik) ?? 0) + 1);
      }
    }
    await rm(file);
  }
  return out;
}

/** The company behind a symbol that traded until `last`, judging by the forms filed closest to that day. */
export function owner(quarters: ReadonlyMap<number, ReadonlyMap<number, number>> | undefined, last: string): number | null {
  if (!quarters) return null;
  const [nearest] = [...quarters.keys()].sort((a, b) => Math.abs(a - quarterOf(last)) - Math.abs(b - quarterOf(last)));
  return [...quarters.get(nearest!)!].sort((a, b) => b[1] - a[1])[0]![0];
}

const nameOf = (cik: number) => `CIK${String(cik).padStart(10, "0")}.json`;

/** Every company's news. `symbols` gives the last day on which each of them traded. */
export async function loadCompanies(symbols: ReadonlyMap<string, string>, end: string): Promise<Map<string, Company>> {
  await mkdir(TEMPORARY, { recursive: true });
  const file = `${DIR}/companies-${symbols.size}-${end}.json`;
  try {
    return new Map(JSON.parse(await readFile(file, "utf8")) as [string, Company][]);
  } catch { /* not downloaded yet */ }
  // Symbols that are in use today. Foreign companies file no forms on their managers' trades.
  await download("https://www.sec.gov/files/company_tickers.json", `${TEMPORARY}/tickers.json`);
  const today = new Map((Object.values(JSON.parse(await readFile(`${TEMPORARY}/tickers.json`, "utf8"))) as
    { cik_str: number; ticker: string }[]).map((c) => [letters(c.ticker), c.cik_str]));
  const forms = await issuers(end);
  const ciks = new Map<string, number>();
  for (const [symbol, last] of symbols) {
    const active = last >= end;
    const cik = (active ? today.get(letters(symbol)) : undefined) ?? owner(forms.get(letters(symbol)), last);
    if (cik) ciks.set(symbol, cik);
  }

  const zip = `${TEMPORARY}/submissions.zip`;
  await download("https://www.sec.gov/Archives/edgar/daily-index/bulkdata/submissions.zip", zip);
  const extract = async (names: string[]) => {
    // A missing file only makes unzip complain, with exit code 11.
    if (names.length) await run("unzip", ["-q", "-o", zip, ...names, "-d", TEMPORARY]).catch(() => null);
  };
  const read = async <T>(name: string) => JSON.parse(await readFile(`${TEMPORARY}/${name}`, "utf8").catch(() => "null")) as T | null;
  const wanted = [...new Set(ciks.values())];
  await extract(wanted.map(nameOf));
  const found = new Map<number, Submissions>();
  for (const cik of wanted) {
    const s = await read<Submissions>(nameOf(cik));
    if (s) found.set(cik, s);
  }
  const older = (s: Submissions) => s.filings.files.filter((f) => f.filingTo >= FIRST).map((f) => f.name);
  await extract([...found.values()].flatMap(older));
  const companies = new Map<number, Company>();
  for (const [cik, s] of found) {
    const parts = [s.filings.recent];
    for (const name of older(s)) {
      const part = await read<Filings>(name);
      if (part) parts.push(part);
    }
    const news = parts.flatMap((p) => p.form.flatMap((form, i) => {
      const at = Date.parse(p.acceptanceDateTime[i]!);
      return NEWS.has(form) && at >= Date.parse(FIRST) ? [at] : [];
    }));
    companies.set(cik, { cik, industry: Number(s.sic) || 0, news: news.sort((a, b) => a - b) });
  }
  await rm(TEMPORARY, { recursive: true });
  const out = [...ciks].flatMap(([symbol, cik]): [string, Company][] => {
    const company = companies.get(cik);
    return company ? [[symbol, company]] : [];
  });
  await writeFile(file, JSON.stringify(out));
  return new Map(out);
}

/** How many times from a sorted list fall after `from` and up to `to`. */
export function between(times: readonly number[], from: number, to: number): number {
  const until = (x: number) => {
    let [low, high] = [0, times.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (times[middle]! <= x) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  return until(to) - until(from);
}
