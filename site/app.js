/** The front page: the live desk, and how its rules compare with just holding. */

import { el, fillTable, lineChart } from "./chart.js";
import {
  $, AI, clock, date, DESK, dollars, MARKET, nameOf, percent, plural, QUIET, read, share, signed, ticker,
} from "./format.js";

/** The desk's last answer, once there is one. */
let latest = null;

/** The crypto rules next to simply holding the same coins. */
function showProof(b) {
  const rules = b.pods[0];
  const held = b.holding.all;
  const { behaviour: does } = b;
  const gentler = rules.maxDrawdown > held.maxDrawdown;
  const more = rules.annual > held.annual;
  $("proof-title").textContent = more
    ? `The coin rules made more than holding the coins, ${gentler ? "and fell less" : "but fell further"}`
    : gentler ? "Holding the coins made more, but fell much further" : "Holding the coins did better";
  $("proof-story").textContent =
    `In the backtest the rules got out of a coin completely about ${Math.round(does.exitsPerYear)} times a year. Half of those trips ended within ${
      plural(Math.round(does.medianDays), "day")}, which is how a trend that fails gets cut, and the longest ran ${
      plural(Math.round(does.longestDays), "day")}. It owned no coins at all ${percent(does.noCoins)} of the time.`;
  const whole = b.desk;
  const row = (label, pick, format = percent) => [label, ...[rules, held, whole, b.stocks].map((r, i) => format(pick(r, i)))];
  fillTable($("compare"), ["On past prices, after costs", "Coin rules", "Holding the same coins", "Whole desk", "S&P 500"], [
    row("Return a year", (r) => r.annual),
    row("Return a year since 2022", (_, i) => [rules.since2022, b.holding.since2022.annual, b.since2022.desk.annual, b.since2022.stocks.annual][i]),
    row("Deepest fall", (r) => r.maxDrawdown, (v) => percent(-v)),
    row("Worst day", (r) => r.worstDay, (v) => percent(-v)),
  ]);
  const { months, pods } = b.mix;
  const month = (i) => date(`${months[i]}-15`, { month: "short", year: "numeric" });
  lineChart($("invested"), {
    labels: months,
    lines: [{ name: "In coins", colour: DESK, main: true, values: pods[0].weights }],
    tick: percent, value: (v) => percent(v), axis: month, moment: month,
  });
}

function showGrowth(b) {
  const { desk, since2022: recent } = b;
  $("score").textContent = `${percent(desk.annual)} a year`;
  $("score-note").textContent = `${date(b.from, { month: "long", year: "numeric" })} to ${
    date(b.to, { month: "long", year: "numeric" })}, after costs. Since 2022 it is ${percent(recent.desk.annual)} a year. The deepest fall was ${
    percent(-desk.maxDrawdown)}.`;
  $("doubt").textContent =
    `Read this with care. Most of the profit came from the crypto boom of 2020 and 2021. About ${percent(1 - desk.positiveMonths)} of months lost money, ` +
    `and without its ten best days the desk would have made ${percent(b.withoutBestDays)} a year. Solana was also picked knowing that it had survived, which flatters the result.`;
  const { days, desk: ours, holding, stocks } = b.curve;
  lineChart($("growth"), {
    labels: days, log: true,
    lines: [
      { name: "Nightdesk", values: ours, colour: DESK, main: true },
      { name: "Holding coins", values: holding, colour: MARKET },
      { name: "S&P 500", values: stocks, colour: QUIET },
    ],
    tick: (v) => `$${v}`, value: (v) => `$${v.toFixed(2)}`,
    axis: (i) => date(days[i], { month: "short", year: "numeric" }), moment: (i) => date(days[i]),
  });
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
      el("div", {}, share(v.annual, widest, DESK, 0), share(v.since2022, widest, QUIET, 0)),
      from ? el("p", {}, el("b", {}, signed(until.equity / from.equity - 1)), ` live, in ${time}`) : "");
  }));
}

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
      { name: "S&P 500", colour: QUIET, values: growth(days, (d) => d.benchmarks?.SPY) },
      { name: "Quant funds", colour: "var(--ink)", dashed: true,
        values: growth(days, (d) => d.benchmarks?.DBMF === undefined ? 0 : (d.benchmarks.DBMF + d.benchmarks.KMLM) / 2) },
    ],
    tick: (v) => signed(v), value: (v) => signed(v, 2),
    axis: (i) => date(days[i].day, { day: "numeric", month: "short" }), moment: (i) => date(days[i].day),
  });
}

const what = (name, symbol) => el("div", { class: "what" }, el("b", {}, name), el("span", {}, ticker(symbol)));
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
    [el("b", {}, "Cash"), share(cash, widest, QUIET), "", ""],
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
    block("Trends it is riding", (crypto?.coins ?? []).map((c) => [nameOf(c.pair), squares(c)]),
      "Each square is one trend, from the last 5 days up to the last 360. A filled square is a trend the bot is riding. More filled squares mean a bigger position."),
    block("Nasdaq-100 day trades", day.map((m) => [nameOf(m.signal), trade(m)]),
    "Checked every half hour while the US market is open. It bets on a move that is too big for the time of day, and always sells before the close."),
    block("Nasdaq-100 nights", [[nameOf(night.signal), night.held ? "Owns it until the morning"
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
    trades.length ? trades.slice(0, 10).map((t) => [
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
        { name: "S&P 500", colour: QUIET, values: growth(both, (d) => d.rules.benchmarks?.SPY) },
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
  $("live-score").textContent = signed(gain);
  $("live-note").textContent = `Since ${date(start.day)}, on a ${dollars(start.equity)} paper account. ${plural(totals.count, "trade")} so far.`;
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
  );

  showHoldings(state);
  showVersions(versions, state);
  showLimits(state.limits, state);
  showTrades(state);
  $("events").replaceChildren(...(state.events.length
    ? state.events.slice(0, 12).map((e) => el("li", { class: e.level }, el("time", {}, clock(e.at)), e.text))
    : [el("li", {}, "Nothing to report.")]));
}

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
const [backtest, versions] = await Promise.all(["backtest", "versions"].map((name) => read(`data/${name}.json`)));
showGrowth(backtest);
showProof(backtest);
showVersions(versions, null);
showLimits(backtest.limits);
await refresh();
setInterval(() => {
  if (!document.hidden) refresh();
}, 120_000);
