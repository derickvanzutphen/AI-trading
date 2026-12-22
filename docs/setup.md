# Set up your own desk

You need a GitHub account, a free [Alpaca](https://alpaca.markets/) account and a free [Cloudflare](https://dash.cloudflare.com/) account. Nothing here asks for a bank card.

## 1. Get paper-trading keys

1. Sign up at Alpaca with your email. Stop when it offers to open a live account. You don't need one.
2. Open the **Paper** account, find **API keys** and generate a pair. Copy both values, because the secret is shown only once.

## 2. Put the desk on Cloudflare

1. In Cloudflare, open **Workers & Pages**, choose **Create**, and import this repository from GitHub.
2. Keep the name `nightdesk`. Leave the build command empty and the deploy command as `npx wrangler deploy`.
3. Deploy. The site opens and says that the desk isn't trading yet.
4. Open the Worker's **Settings**, then **Variables and Secrets**. Add two entries of type **Secret**: `ALPACA_KEY_ID` and `ALPACA_SECRET_KEY`.
5. Reload the site after two minutes. It should say "Checked the market less than a minute ago".

It may hold only cash at first. That is a decision: it buys when a trend starts.

## 3. Let GitHub run the backtest

The backtest needs the same keys, because prices of US funds can't be downloaded without an account.

1. In the repository, open **Settings**, **Secrets and variables**, **Actions**.
2. Add `ALPACA_KEY_ID` and `ALPACA_SECRET_KEY`.
3. Open **Actions**, choose **Backtest** and press **Run workflow**. The first run takes about half an hour, because it downloads ten years of prices. The results land in `site/data`, and the website shows them.

After that it runs by itself whenever the rules change.

## Change something later

| To do this | Do that |
| --- | --- |
| Stop all trading at once | Add a variable `PAUSED` with the value `true` in the Worker's settings. It keeps what it holds. |
| Take more or less risk | Change `crypto.volatility` in `src/config.ts` |
| Restart after the hard stop | Raise `run` by one in `src/config.ts` |
