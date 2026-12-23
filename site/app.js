import { el, fillTable, lineChart, pairedBars } from "./chart.js";

const $ = (id) => document.getElementById(id);
/** The desk's last answer, once there is one. */
let latest = null;
const DESK = "var(--desk)";
const MARKET = "var(--market)";
const AI = "var(--ai)";

const percent = (x, digits = 0) => {
  const text = Math.abs(100 * x).toFixed(digits);
  return `${x < 0 && Number(text) ? "−" : ""}${text}%`;
};
const signed = (x, digits = 1) =>
  (x > 0 && Number((100 * x).toFixed(digits)) ? "+" : "") + percent(x, digits);
const date = (iso, options = { day: "numeric", month: "long", year: "numeric" }) =>
  new Date(`${iso}T12:00Z`).toLocaleDateString("en-GB", { ...options, timeZone: "UTC" });
const clock = (ms, options = { dateStyle: "medium", timeStyle: "short" }) =>
  new Date(ms).toLocaleString("en-GB", options);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** What a symbol stands for, and how to write it. Coins trade as pairs with the dollar. */
const NAMES = {
  BTC: "Bitcoin", ETH: "Ether", SOL: "Solana", QQQ: "Nasdaq-100",
  TQQQ: "Nasdaq-100, 3× up", SQQQ: "Nasdaq-100, 3× down",
};
const ticker = (symbol) => symbol.replace(/\/?USD$/, "");
const nameOf = (symbol) => NAMES[ticker(symbol)] ?? ticker(symbol);
const dollars = (x) => x.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

// The backtest and the risk report

function showEvidence(b, trials) {
  const { desk, bitcoin, stocks, since2022: recent } = b;
  $("evidence-title").textContent =
    `${percent(desk.annual)} a year since 2019, but only ${percent(recent.desk.annual)} since 2022`;
  $("story").textContent =
    `On real prices from ${date(b.from, { month: "long", year: "numeric" })} to ${
      date(b.to, { month: "long", year: "numeric" })}, today’s rules made ${percent(desk.annual)} a year after costs. ` +
    `Holding Bitcoin made ${percent(bitcoin.annual)}, and the S&P 500 ${percent(stocks.annual)}. The deepest fall was ${
      percent(-desk.maxDrawdown)}, against ${percent(-bitcoin.maxDrawdown)} for Bitcoin.`;
  $("doubt").textContent =
    `Most of that came from the crypto boom of 2020 and 2021. About ${percent(1 - desk.positiveMonths)} of months lost money, ` +
    `and without its ten best days the desk would have made ${percent(b.withoutBestDays)} a year. ` +
    "Solana was also picked knowing that it had survived, which flatters the result.";
  const { days, desk: ours, bitcoin: theirs, stocks: index } = b.curve;
  lineChart($("growth"), {
    labels: days, log: true,
    lines: [
      { name: "Nightdesk", values: ours, colour: DESK, main: true },
      { name: "Bitcoin", values: theirs, colour: MARKET },
      { name: "S&P 500", values: index, colour: "var(--quiet)" },
    ],
    tick: (v) => `$${v}`, value: (v) => `$${v.toFixed(2)}`,
    axis: (i) => date(days[i], { month: "short", year: "numeric" }), moment: (i) => date(days[i]),
  });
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
      { name: "Return a year", colour: DESK }, { name: "Return a year since 2022", colour: "var(--quiet)" },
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
    series: [{ name: "If trades were free", colour: "var(--quiet)" }, { name: "After real costs", colour: MARKET }],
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

/** Every version of the rules, with what it promised on past prices and what it did live. */
function showVersions(versions, live) {
  $("versions-title").textContent = `${plural(versions.length - 1, "change")} to the strategy so far, each one tested first`;
  const widest = Math.max(...versions.flatMap((v) => [v.annual, v.since2022]));
  $("versions-list").replaceChildren(...versions.map((v, i) => {
    const [from, next] = [live?.versions[v.since], live?.versions[versions[i + 1]?.since]];
    const until = next ?? { at: live?.now, equity: live?.equity };
    const hours = from ? (until.at - from.at) / 3_600_000 : 0;
    const time = hours < 48 ? plural(Math.max(1, Math.round(hours)), "hour") : plural(Math.round(hours / 24), "day");
    return el("li", {},
      el("time", {}, clock(from?.at ?? Date.parse(v.since))),
      el("div", {}, el("h3", {}, v.name), el("p", {}, `${v.change} ${v.why}`),
        el("p", { class: "note" }, `Sharpe ratio ${v.sharpe.toFixed(2)}, deepest fall ${percent(-v.fall)}. `,
          el("a", { href: `https://github.com/derickvanzutphen/AI-trading/commit/${v.commit}` }, "See the code"))),
      el("div", {}, share(v.annual, widest, DESK, 0), share(v.since2022, widest, "var(--quiet)", 0)),
      from ? el("p", {}, el("b", {}, signed(until.equity / from.equity - 1)), ` live, in ${time}`) : "");
  }));
}

// The live desk

function meter(name, value, limit, text) {
  const share = Math.min(1, Math.max(0, value / limit));
  return el("div", { class: "meter" }, el("h3", {}, name),
    el("div", { class: "bar" }, el("i", { style: `width:${100 * share}%` })), el("p", {}, text));
}

function showLimits(limits, state) {
  const { risk } = state ?? {};
  const weights = (state?.holdings ?? []).map((h) => h.weight);
  const invested = weights.reduce((a, b) => a + b, 0);
  const biggest = Math.max(0, ...weights);
  const now = (text) => risk ? `${text} ` : "";
  $("meters").replaceChildren(
    meter("Loss in one day", -(risk?.dayReturn ?? 0), limits.dailyLoss,
      `${now(`${signed(risk?.dayReturn ?? 0)} today.`)}At −${percent(limits.dailyLoss)} it sells everything and waits until tomorrow.`),
    meter("Fall from the peak", -(risk?.drawdown ?? 0), limits.stop,
      `${now(`${percent(risk?.drawdown ?? 0, 1)} now.`)}At −${percent(limits.stop)} it sells everything and closes for good.`),
    meter("Money at work", invested, limits.gross,
      `${now(`${percent(invested)} invested.`)}It holds nothing overnight with borrowed money. A day trade may borrow a third on top of idle cash until the close.`),
    meter("Biggest position", biggest, limits.single,
      `${now(`${percent(biggest)} now.`)}No single coin or fund may pass ${percent(limits.single)}.`),
  );
}

function growth(days, pick) {
  let value = 1;
  return days.map((d, i) => {
    if (i) value *= 1 + (pick(d) ?? 0);
    return value - 1;
  });
}

let period = "all";

function showRace(state) {
  const today = period === "day" || state.days.length < 2;
  $("all").setAttribute("aria-pressed", !today);
  $("day").setAttribute("aria-pressed", today);
  $("all").disabled = state.days.length < 2;
  if (today) {
    const first = state.today[0].value;
    $("race-title").textContent = "Gain or loss over the last 24 hours";
    lineChart($("race"), {
      labels: state.today.map((p) => p.at),
      lines: [{ name: "Nightdesk", colour: DESK, main: true, values: state.today.map((p) => p.value / first - 1) }],
      tick: (v) => signed(v), value: (v) => signed(v, 2),
      axis: (i) => clock(state.today[i].at, { timeStyle: "short" }), moment: (i) => clock(state.today[i].at),
    });
    return;
  }
  const { days, start } = state;
  $("race-title").textContent = `Gain or loss since ${date(start.day)}`;
  lineChart($("race"), {
    labels: days,
    lines: [
      { name: "Nightdesk", colour: DESK, main: true, values: days.map((d) => d.equity / start.equity - 1) },
      { name: "Bitcoin", colour: MARKET, values: growth(days, (d) => d.benchmarks?.BTC) },
      { name: "S&P 500", colour: "var(--quiet)", values: growth(days, (d) => d.benchmarks?.SPY) },
      { name: "Quant funds", colour: "var(--ink)", dashed: true,
        values: growth(days, (d) => d.benchmarks?.DBMF === undefined ? 0 : (d.benchmarks.DBMF + d.benchmarks.KMLM) / 2) },
    ],
    tick: (v) => signed(v), value: (v) => signed(v, 2),
    axis: (i) => date(days[i].day, { day: "numeric", month: "short" }), moment: (i) => date(days[i].day),
  });
}

const what = (name, symbol) => el("div", { class: "what" }, el("b", {}, name), el("span", {}, ticker(symbol)));
/** A share of the account with a bar. A bet on a fall has an outlined bar. */
const share = (weight, widest, colour, digits = 1) => el("div", { class: "share" }, el("b", {}, percent(Math.abs(weight), digits)),
  el("i", { style: `width:${(100 * Math.abs(weight)) / widest}%;${weight < 0 ? `border:2px solid ${colour}` : `background:${colour}`}` }));

function showHoldings({ holdings, crypto, day, night }) {
  const cash = Math.max(0, 1 - holdings.reduce((sum, h) => sum + h.weight, 0));
  const invested = Math.round(100 * (1 - cash));
  $("holdings-title").textContent = invested < 2 ? "All in cash, waiting for a chance"
    : `${invested}% invested, ${100 - invested}% in cash`;
  const widest = Math.max(cash, ...holdings.map((h) => h.weight));
  fillTable($("held"), ["Holding", "Share of the account", "Gain or loss so far", "Held since"], [
    ...holdings.map((h) => [
      what(nameOf(h.symbol), h.symbol), share(h.weight, widest, DESK), signed(h.gain), clock(h.since, { day: "numeric", month: "short" }),
    ]),
    [el("b", {}, "Cash"), share(cash, widest, "var(--quiet)"), "", ""],
  ]);

  const block = (title, rows, note) => el("div", {}, el("h3", {}, title),
    el("dl", {}, ...rows.flatMap(([name, what]) => [el("dt", {}, name), el("dd", {}, what)])),
    el("p", { class: "note" }, note));
  const squares = ({ legs }) => {
    const text = `${legs.filter(Boolean).length} of ${legs.length} trends point up`;
    return el("div", { class: "legs", role: "img", "aria-label": text, title: text },
      ...legs.map((on, i) => el("i", { class: on ? "on" : "", title: `${crypto.lookbacks[i]} days` })));
  };
  const trade = ({ side, held }) => {
    const move = side > 0 ? "rise" : "fall";
    return !side ? "No position" : held ? `Betting on a ${move}` : `Sees a ${move}, but no money is free`;
  };
  $("why").replaceChildren(
    block("Crypto trends", (crypto?.coins ?? []).map((c) => [nameOf(c.pair), squares(c)]),
      "Each square is one trend, from the last 5 days up to the last 360. A filled square is a trend the bot is riding. More filled squares mean a bigger position."),
    block("Day trades", day.map((m) => [nameOf(m.signal), trade(m)]),
    "Checked every half hour while the US market is open. It bets on a move that is too big for the time of day, and always sells before the close."),
    block("Nights", [[nameOf(night.signal), night.held ? "Owns it until the morning"
      : night.on === false ? "Stays out, because the market is below its average" : "Waits for the evening"]],
    "Money that is idle just before the US close owns the Nasdaq-100 until just after the next open, as long as it is above its average of 200 days."),
  );
}

function showTrades({ trades, totals }) {
  const { count, sales, wins, cost } = totals;
  $("trade-story").textContent = `${plural(count, "trade")} so far.` +
    (sales ? ` ${wins} of ${plural(sales, "sale")} made money.` : "") +
    (cost === null ? "" : ` A trade has cost ${percent(cost, 2)} on average, fee included.`);
  fillTable($("trades"), ["When", "What", "Share of the account", "Profit or loss", "Cost of the trade"],
    trades.length ? trades.slice(0, 20).map((t) => [
      clock(t.at),
      `${t.side === "buy" ? "Bought" : "Sold"} ${nameOf(t.symbol)}${t.status === "filled" ? "" : ` (${t.status.replaceAll("_", " ")})`}`,
      percent(t.weight, 1), t.gain === null ? "" : signed(t.gain), t.cost === null ? "" : percent(t.cost, 2),
    ]) : [["No trades yet", "", "", "", ""]]);
}

/** The AI's account next to the rules, from the first midnight at which both were open. */
function showDuel(ai, rules) {
  const { days, holdings, diary, risk } = ai;
  $("ai").hidden = $("ai-link").hidden = false;
  const both = days.map((d) => ({ ...d, rules: rules.days.find((r) => r.day === d.day) })).filter((d) => d.rules);
  const racing = both.length > 1;
  $("duel-figure").hidden = !racing;
  if (racing) {
    const own = both.map((d) => d.equity / both[0].equity - 1);
    const theirs = both.map((d) => d.rules.equity / both[0].rules.equity - 1);
    const lead = 100 * (own.at(-1) - theirs.at(-1));
    $("ai-title").textContent = Math.abs(lead) < 0.05 ? "Rules against AI: level so far"
      : `The ${lead > 0 ? "AI is" : "rules are"} ${plural(Math.abs(lead).toFixed(1), "point")} ahead of the ${lead > 0 ? "rules" : "AI"}`;
    $("duel-title").textContent = `Gain or loss since ${date(both[1].day)}`;
    lineChart($("duel"), {
      labels: both,
      lines: [
        { name: "The rules", colour: DESK, main: true, values: theirs },
        { name: "The AI", colour: AI, main: true, values: own },
        { name: "S&P 500", colour: "var(--quiet)", values: growth(both, (d) => d.rules.benchmarks?.SPY) },
      ],
      tick: (v) => signed(v), value: (v) => signed(v, 2),
      axis: (i) => date(both[i].day, { day: "numeric", month: "short" }), moment: (i) => date(both[i].day),
    });
  } else {
    $("ai-title").textContent = "Rules against AI: the race starts at midnight UTC";
  }

  const widest = Math.max(...holdings.map((h) => Math.abs(h.weight)));
  fillTable($("ai-held"), ["Its position", "Share of the account", "Gain or loss so far", "Its reason"], holdings.length ? holdings.map((h) => [
    el("div", {}, what(h.name, h.symbol), h.weight < 0 ? "Betting on a fall" : ""), share(h.weight, widest, AI), signed(h.gain), h.why,
  ]) : [["All in cash", "", "", ""]]);

  const story = ({ name, from, to, gain }, by) => {
    const size = `${percent(Math.abs(to))} of the account`;
    if (!to) return `Closed ${name} with ${signed(gain)}${{ stop: ", because it hit its stop", goal: ", because it reached its goal", limit: ", because of the daily loss limit" }[by] ?? ""}.`;
    if (!from) return to > 0 ? `Bought ${name} for ${size}.` : `Bet on a fall of ${name} with ${size}.`;
    return `Changed ${name} from ${percent(Math.abs(from))} to ${size}.`;
  };
  $("diary-title").hidden = !diary.length;
  $("diary").replaceChildren(...diary.slice(0, 8).map((e) => el("li", {}, el("time", {}, clock(e.at)), el("div", {},
    ...(e.comment ? [el("p", {}, e.comment)] : []),
    ...e.trades.map((t) => el("p", { class: "deed" }, el("b", {}, story(t, e.by)), t.why ? ` ${t.why}` : ""))))));
  const cost = ai.spent.toLocaleString("en-US", { style: "currency", currency: "USD" });
  const trouble = ai.events.find((e) => Date.now() - e.at < 86_400_000);
  $("ai-note").textContent = [
    `The model is ${ai.title}. It has cost ${cost} so far.`,
    risk.stopped ? "It hit its hard stop and holds only cash."
      : risk.benched ? "It hit its daily loss limit and is in cash until midnight UTC."
      : ai.next > Date.now() ? `It looks again at ${clock(ai.next, { timeStyle: "short" })} at the latest.` : "",
    trouble ? `Latest trouble: ${trouble.text}.` : "",
  ].join(" ");
}

function showLive(state) {
  const { start, equity, risk, totals } = state;
  const gain = equity / start.equity - 1;
  $("live").hidden = $("holdings").hidden = $("holdings-link").hidden = $("log").hidden = $("pulse").hidden = false;
  $("headline").textContent = Math.abs(gain) < 0.0005
    ? `Open since ${date(start.day)}`
    : `${gain > 0 ? "Up" : "Down"} ${percent(Math.abs(gain), 1)} since ${date(start.day)}`;
  const quiet = Math.round((Date.now() - state.heartbeat) / 1000);
  $("pulse").classList.toggle("late", quiet > 300);
  $("pulse").textContent = quiet > 300
    ? `The bot last checked the market on ${clock(state.heartbeat)}. Something is wrong.`
    : `Checked the market ${quiet < 60 ? "less than a minute" : `${Math.round(quiet / 60)} min`} ago`;
  const notice = risk.stopped ? "The hard stop was hit. The desk is closed and holds only cash."
    : risk.benched ? "The daily loss limit was hit. The desk is in cash until midnight UTC."
    : state.paused ? "Trading is paused by hand." : "";
  $("notice").textContent = notice;
  $("notice").hidden = !notice;
  showRace(state);
  const figure = (label, value, colour) => {
    const node = el("div", {}, el("dt", {}, label), el("dd", {}, value));
    if (colour) node.style.setProperty("--mark", colour);
    return node;
  };
  $("figures").replaceChildren(
    figure("Account value", dollars(equity), DESK), figure("Since the start", signed(gain)),
    figure("Today", signed(risk.dayReturn)), figure("Below its peak", percent(risk.drawdown, 1)),
    figure("Trades so far", String(totals.count)),
  );

  showHoldings(state);
  showVersions(versions, state);
  showLimits(state.limits, state);
  showTrades(state);
  $("events").replaceChildren(...(state.events.length
    ? state.events.slice(0, 12).map((e) => el("li", { class: e.level }, el("time", {}, clock(e.at)), e.text))
    : [el("li", {}, "Nothing to report.")]));
}

const read = async (path) => {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response.json();
};

async function refresh() {
  try {
    const state = await read("api/state");
    if (state.heartbeat && state.start) {
      latest = state;
      showLive(state);
      const ai = await read("api/ai");
      if (ai.heartbeat && ai.start) showDuel(ai, state);
      else if (ai.events?.length) {
        $("ai").hidden = $("ai-link").hidden = false;
        $("ai-title").textContent = "Rules against AI: the AI can’t start yet";
        $("ai-note").textContent = `${ai.events[0].text}.`;
      }
      return;
    }
    $("notice").textContent = "The desk isn’t trading yet. The results below are a backtest.";
    $("notice").hidden = false;
  } catch (error) {
    console.error(error);
    if (latest) return;
    $("notice").textContent = "The live results didn’t load. Everything below is the backtest.";
    $("notice").hidden = false;
  }
}

for (const id of ["all", "day"]) {
  $(id).onclick = () => {
    period = id;
    showRace(latest);
  };
}
const [backtest, versions, ...studies] = await Promise.all(
  ["backtest", "versions", "study", "study-2", "study-3"].map((name) => read(`data/${name}.json`)));
showEvidence(backtest, backtest.trials);
showVersions(versions, null);
showIdeas(studies);
showControls(studies[0].controls);
showLimits(backtest.limits);
await refresh();
setInterval(() => {
  if (!document.hidden) refresh();
}, 120_000);
