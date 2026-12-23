/**
 * Public headline feeds. Alpaca's news is about single companies and comes in batches, so these add
 * the economy, politics and coins. Only the AI trader reads them. The website never repeats them.
 */

const HOUR = 3_600_000;
/** Some sites turn away visitors that don't say what they are. */
const AGENT = "Mozilla/5.0 (compatible; headline reader)";
const FEEDS: Readonly<Record<string, string>> = {
  Bloomberg: "https://feeds.bloomberg.com/markets/news.rss",
  "Wall Street Journal": "https://feeds.content.dowjones.io/public/rss/RSSMarketsMain",
  CNBC: "https://www.cnbc.com/id/100727362/device/rss/rss.html",
  "Investing.com": "https://www.investing.com/rss/news_14.rss",
  "Federal Reserve": "https://www.federalreserve.gov/feeds/press_all.xml",
  Cointelegraph: "https://cointelegraph.com/rss",
};
/** The most from one feed, so that none of them drowns out the others. */
const EACH = 6;

export interface Headline { at: number; source: string; title: string }

/** Headlines of the last 12 hours, latest first. A feed that doesn't answer is left out. */
export async function headlines(now: number, send: typeof fetch = fetch): Promise<Headline[]> {
  const lists = await Promise.all(Object.entries(FEEDS).map(async ([source, url]) => {
    try {
      const response = await send(url, { headers: { "user-agent": AGENT }, signal: AbortSignal.timeout(5000) });
      return response.ok ? read(source, await response.text()) : [];
    } catch {
      return [];
    }
  }));
  const latest = (list: Headline[]) => list.sort((a, b) => b.at - a.at);
  return latest(lists.flatMap((list) => latest(list.filter((h) => h.at <= now && now - h.at < 12 * HOUR)).slice(0, EACH)));
}

function read(source: string, feed: string): Headline[] {
  return feed.split(/<item[\s>]/).slice(1).map((item) => ({
    at: Date.parse(tag(item, "pubDate")), source, title: tag(item, "title").slice(0, 200),
  })).filter((h) => h.at && h.title);
}

const tag = (item: string, name: string): string =>
  (item.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1] ?? "").replace(/<!\[CDATA\[|\]\]>/g, "")
    .replace(/&#(x?)([\da-f]+);/gi, (_, hex, code) => String.fromCodePoint(parseInt(code, hex ? 16 : 10)))
    .replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&[a-z]+;/gi, " ").replace(/\s+/g, " ").trim();
