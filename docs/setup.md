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

## 4. Let an AI trade next to the rules

This part is optional, and it is the only one that costs money: about a dollar a month. A language model gets a paper account of its own and trades it by itself. It stays off until all three keys below exist.

1. In Alpaca, click the number of your paper account at the top left and choose **Open New Paper Account**. Switch to the new account and generate its own pair of API keys. The two desks can't share an account, because each would count the other's money as its own.
2. Create an account at [DeepInfra](https://deepinfra.com/), add a few dollars of credit and create an API key.
3. In the Worker's **Settings**, **Variables and Secrets**, add three entries of type **Secret**: `AI_ALPACA_KEY_ID`, `AI_ALPACA_SECRET_KEY` and `DEEPINFRA_API_KEY`.
4. Reload the site after five minutes. The section "Rules against AI" shows what the AI bought and why.

The model may spend 3.3 cents a day, so $5 lasts five months. When its money for the day is gone, it waits, while its stops keep working.

## Change something later

| To do this | Do that |
| --- | --- |
| Stop all trading at once | Add a variable `PAUSED` with the value `true` in the Worker's settings. It keeps what it holds. |
| Take more or less risk | Change `crypto.volatility` in `src/config.ts` |
| Give the AI more looks a day, or another model | Change `allowance` or `model` in `src/ai/settings.ts` |
| Restart after the hard stop | Raise `run` by one in `src/config.ts` |
| Change the rules | Add an entry to `site/data/versions.json` in the same commit. The website lists the change and measures the account from that moment. |
