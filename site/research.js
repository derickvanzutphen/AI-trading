/** The research page: where the profit comes from, what was tried and how bad it could get. */

import { el, fillTable, lineChart, pairedBars } from "./chart.js";
import { $, date, DESK, MARKET, percent, QUIET, read, signed } from "./format.js";

function showEvidence(b, trials) {
  const { desk, since2022: recent } = b;
  const years = Object.keys(b.years);
  fillTable($("years"), ["", ...years], [
    ["Nightdesk", ...years.map((y) => signed(b.years[y].desk, 0))],
    ["Bitcoin", ...years.map((y) => signed(b.years[y].bitcoin, 0))],
    ["S&P 500", ...years.map((y) => signed(b.years[y].stocks, 0))],
  ]);

  const podName = (name) => ({ crypto: "Crypto trends", QQQ: "Nasdaq by day", night: "Nasdaq at night" })[name] ?? name;
  fillTable($("pods"), ["Source of profit", "Return a year", "Since 2022", "Sharpe ratio", "Deepest fall", "Worst day", "Correlation with crypto trends"], [
    ...b.pods.map((p, i) => [podName(p.name), percent(p.annual), percent(p.since2022), p.sharpe.toFixed(2),
      percent(-p.maxDrawdown), percent(-p.worstDay), i ? p.correlation.toFixed(2).replace("-", "−") : ""]),
    [el("b", {}, "The whole desk"), percent(desk.annual), percent(recent.desk.annual), desk.sharpe.toFixed(2),
      percent(-desk.maxDrawdown), percent(-desk.worstDay), ""],
  ]);

  const { months, pods } = b.mix;
  lineChart($("mix"), {
    labels: months, stacked: true,
    lines: pods.map((p, i) => ({ name: podName(p.name), values: p.weights, colour: `var(--part-${i + 1})` })),
    tick: percent, value: (v) => percent(v),
    axis: (i) => date(`${months[i]}-15`, { month: "short", year: "numeric" }),
    moment: (i) => date(`${months[i]}-15`, { month: "long", year: "numeric" }),
  });

  const size = (t) => t.name.match(/\d+%/)[0];
  const levels = trials.filter((t) => t.group === "Risk level" && ["50%", "100%", "200%", "400%"].includes(size(t)));
  const [, used, , top] = levels;
  $("risk-story").textContent =
    `Taking four times the risk in crypto barely raised the return over the full history, from ${percent(used.annual)} to ${
      percent(top.annual)} a year. Since 2022 it turned ${percent(used.since2022)} a year into ${
      percent(top.since2022)}, and the deepest fall grew from ${percent(-used.drawdown)} to ${percent(-top.drawdown)}.`;
  pairedBars($("dial"), {
    series: [
      { name: "Return a year", colour: DESK }, { name: "Return a year since 2022", colour: QUIET },
      { name: "Deepest fall", colour: MARKET },
    ],
    groups: levels.map((t) => ({ name: size(t), values: [t.annual, t.since2022, t.drawdown] })),
    format: (v) => percent(v),
  });

  const fast = trials.filter((t) => t.group === "Day trading crypto");
  const free = fast.filter((t) => t.name.endsWith("no costs"));
  const paid = free.map((t) => fast.find((p) =>
    p !== t && p.name.split(", ").slice(0, -1).join() === t.name.split(", ").slice(0, -1).join()));
  $("cost-story").textContent =
    `Fast trading on Bitcoin and Ether looks brilliant until you pay for it. The first strategy here makes ${
      percent(free[0].annual)} a year with free trades. It trades about ${
      Math.round(free[0].trades / 365)} times a day, and Alpaca’s fee and spread take 0.27% each time. After that it loses ${
      percent(-paid[0].annual)} a year.`;
  pairedBars($("costs"), {
    series: [{ name: "If trades were free", colour: QUIET }, { name: "After real costs", colour: MARKET }],
    groups: free.map((t, i) => ({
      name: t.name.replace(", no costs", "").replace("Day trading, ", "Noise area, ").replace("x noise area", "x"),
      values: [t.annual, paid[i].annual],
    })),
    format: (v) => signed(v, 0),
  });

  const { futures: f, futuresSince2022: g, day95, day99 } = b.risk;
  $("future-story").textContent =
    `Reshuffling history into 5,000 possible years gives a losing year ${percent(f.loses)} of the time, or ${
      percent(g.loses)} if the future looks like the years since 2022. One day in 20 loses ${
      percent(day95.valueAtRisk, 1)} or more. One day in 100 loses ${percent(day99.valueAtRisk, 1)} or more.`;
  fillTable($("falls"), ["Chance within a year of a fall of", "All years", "Since 2022"],
    f.drawdowns.map((d, i) => [percent(d.depth), percent(d.chance, 1), percent(g.drawdowns[i].chance, 1)]));
  fillTable($("stress"), ["Crash", "Nightdesk", "Bitcoin", "S&P 500"], b.stress.map((s) => [
    `${s.name}, ${date(s.from, { month: "short", year: "numeric" })}`,
    signed(s.desk, 0), signed(s.bitcoin, 0), signed(s.stocks, 0),
  ]));

  const { luck } = b;
  $("luck-story").textContent =
    `${luck.versions} versions were tried, and the best of many always looks good. After correcting for that, the chance ` +
    `that the edge is more than luck is ${percent(luck.deflatedSharpe)} over the full history, and 95% is the usual bar. ` +
    `On the years since 2022 alone it is only ${percent(luck.deflatedSince2022)}, so the edge may be fading.`;
  fillTable($("trials"), ["Version", "Return a year", "Since 2022", "Sharpe ratio", "Deepest fall"],
    trials.map((t) => [t.name, percent(t.annual), percent(t.since2022), t.sharpe.toFixed(2), percent(t.drawdown)]));
}

/** Why an idea was dropped, by the first pass mark it missed. */
const MISSED = [
  "Lost money", "Too risky for its return", "Dies at double costs", "Too fragile", "No gain for the desk",
  "Real spreads ate the profit", "Failed with the real funds",
];

function showControls(controls) {
  const inText = (name) => /\d/.test(name) ? `the ${name}` : /^(China|US)/.test(name) ? name : name.toLowerCase();
  const won = controls.filter((c) => c.paid > 0).map((c) => inText(c.market));
  $("control-story").textContent =
    `If that is the reason, the rules should fail on markets without such big funds. They do. Of ${
      controls.length} markets, only ${new Intl.ListFormat("en-GB").format(won)} made money after costs.`;
  pairedBars($("controls"), {
    series: [{ name: "After costs", colour: DESK }],
    groups: controls.toSorted((a, b) => b.paid - a.paid).map((c) => ({ name: c.market, values: [c.paid] })),
    format: (v) => signed(v),
  });
}

function showIdeas(studies) {
  const ideas = studies.flatMap((s) => s.ideas);
  const kept = ideas.filter((i) => i.used).length;
  $("ideas-title").textContent = `${new Set(ideas.map((i) => i.idea)).size} ideas tested to improve it, ${kept} kept`;
  const change = (i, x) => (i.sharpe === null ? `${signed(x).replace("%", "")} points` : percent(x, 1));
  fillTable($("ideas"), ["Idea", "A year to 2022", "A year since 2023", "Sharpe ratio", "Verdict"], ideas.map((i) => [
    i.name, change(i, i.early), change(i, i.late), i.sharpe === null ? "" : i.sharpe.toFixed(2).replace("-", "−"),
    i.used ? el("b", {}, "Joined the desk") : i.passed ? "Works, but gains too little"
      : i.sharpe === null ? "Worse than before" : MISSED[i.marks.indexOf(false)],
  ]).concat([["Let an AI trade the news", "", "", "", "Can’t be tested on the past, only live"]]));
  const [before, after] = [studies[0].desk.before, studies.at(-1).desk.after];
  $("ideas-result").textContent =
    `With the winners on board and about the same risk, the desk made ${percent(after.early)} a year to 2022 instead of ${
      percent(before.early)}, and ${percent(after.late)} a year since 2023 instead of ${percent(before.late)}.`;
}

const [backtest, ...studies] = await Promise.all(
  ["backtest", "study", "study-2", "study-3"].map((name) => read(`data/${name}.json`)));
showEvidence(backtest, backtest.trials);
showIdeas(studies);
showControls(studies[0].controls);
