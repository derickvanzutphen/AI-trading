import { el, fillTable, lineChart, pairedBars } from "./chart.js";

const $ = (id) => document.getElementById(id);
const DESK = "var(--desk)";
const MARKET = "var(--market)";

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
const dollars = (x) => x.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

// The backtest and the risk report

function showEvidence(b, trials) {
  const { desk, bitcoin, since2022: recent } = b;
  $("evidence-title").textContent =
    `${percent(desk.annual)} a year since 2019, but only ${percent(recent.desk.annual)} since 2022`;
  $("story").textContent =
    `On real prices from ${date(b.from, { month: "long", year: "numeric" })} to ${
      date(b.to, { month: "long", year: "numeric" })}, today’s rules made ${percent(desk.annual)} a year after costs. ` +
    `Holding Bitcoin made ${percent(bitcoin.annual)}. The deepest fall was ${percent(-desk.maxDrawdown)}, against ${
      percent(-bitcoin.maxDrawdown)} for Bitcoin.`;
  $("doubt").textContent =
    `Most of that came from the crypto boom of 2020 and 2021. About ${percent(1 - desk.positiveMonths)} of months lost money: ` +
    "a few large wins pay for many small losses. Solana was also picked knowing that it had survived, which flatters the result.";
  const { days, desk: ours, bitcoin: theirs } = b.curve;
  lineChart($("growth"), {
    labels: days, log: true,
    lines: [
      { name: "Nightdesk", values: ours, colour: DESK, main: true },
      { name: "Bitcoin", values: theirs, colour: MARKET },
    ],
    tick: (v) => `$${v}`, value: (v) => `$${v.toFixed(2)}`,
    axis: (i) => date(days[i], { month: "short", year: "numeric" }), moment: (i) => date(days[i]),
  });
  const years = Object.keys(b.years);
  fillTable($("years"), ["", ...years], [
    ["Nightdesk", ...years.map((y) => signed(b.years[y].desk, 0))],
    ["Bitcoin", ...years.map((y) => signed(b.years[y].bitcoin, 0))],
  ]);

  const size = (t) => t.name.match(/\d+%/)[0];
  const levels = trials.filter((t) => t.group === "Risk level" && ["50%", "100%", "200%", "400%"].includes(size(t)));
  const [, used, , top] = levels;
  $("risk-story").textContent =
    `Taking four times the risk barely raised the return over the full history, from ${percent(used.annual)} to ${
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
  fillTable($("stress"), ["Crash", "Nightdesk", "Bitcoin"], b.stress.map((s) => [
    `${s.name}, ${date(s.from, { month: "short", year: "numeric" })}`, signed(s.desk, 0), signed(s.bitcoin, 0),
  ]));

  const { luck } = b;
  $("luck-story").textContent =
    `${luck.versions} versions were tried, and the best of many always looks good. After correcting for that, the chance ` +
    `that the edge is more than luck is ${percent(luck.deflatedSharpe)} over the full history, and 95% is the usual bar. ` +
    `On the years since 2022 alone it is only ${percent(luck.deflatedSince2022)}, so the edge may be fading.`;
  fillTable($("trials"), ["Version", "Return a year", "Since 2022", "Sharpe ratio", "Deepest fall"],
    trials.map((t) => [t.name, percent(t.annual), percent(t.since2022), t.sharpe.toFixed(2), percent(t.drawdown)]));
}

// The live desk

function meter(name, value, limit, text) {
  const share = Math.min(1, Math.max(0, value / limit));
  return el("div", { class: "meter" }, el("h3", {}, name),
    el("div", { class: "bar" }, el("i", { style: `width:${100 * share}%` })), el("p", {}, text));
}

function showLimits(limits, state) {
  const { risk } = state ?? {};
  const invested = Object.values(state?.positions ?? {}).reduce((a, b) => a + b, 0);
  const biggest = Math.max(0, ...Object.values(state?.positions ?? {}));
  const now = (text) => risk ? `${text} ` : "";
  $("meters").replaceChildren(
    meter("Loss in one day", -(risk?.dayReturn ?? 0), limits.dailyLoss,
      `${now(`${signed(risk?.dayReturn ?? 0)} today.`)}At −${percent(limits.dailyLoss)} it sells everything and waits until tomorrow.`),
    meter("Fall from the peak", -(risk?.drawdown ?? 0), limits.stop,
      `${now(`${percent(risk?.drawdown ?? 0, 1)} now.`)}At −${percent(limits.stop)} it sells everything and closes for good.`),
    meter("Money at work", invested, limits.gross,
      `${now(`${percent(invested)} invested.`)}It never borrows, so 100% is the most.`),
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

function showLive(state) {
  const { start, equity, risk, positions } = state;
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
    figure("Trades so far", String(state.tradeCount)),
  );

  const cash = Math.max(0, 1 - Object.values(positions).reduce((a, b) => a + b, 0));
  const NAMES = { "BTC/USD": "Bitcoin", "ETH/USD": "Ether", "SOL/USD": "Solana" };
  $("holdings-title").textContent = cash > 0.98 ? "All in cash, waiting for a trend" : `${percent(1 - cash)} invested now`;
  $("coins").replaceChildren(
    ...(state.crypto?.coins ?? []).map((c) => el("li", {},
      el("b", {}, percent(positions[c.pair.replace("/", "")] ?? 0)), el("span", {}, NAMES[c.pair] ?? c.pair),
      el("div", { class: "legs", role: "img", "aria-label": `Riding ${c.legs.filter(Boolean).length} of ${c.legs.length} trends` },
        ...c.legs.map((on, i) => el("i", { class: on ? "on" : "", title: `${state.crypto.lookbacks[i]} days` }))),
      el("p", {}, `Riding ${c.legs.filter(Boolean).length} of ${c.legs.length} trends`))),
    el("li", {}, el("b", {}, percent(cash)), el("span", {}, "Cash")),
    ...(state.nasdaq.share ? [el("li", {},
      el("b", {}, percent((positions.TQQQ ?? 0) + (positions.SQQQ ?? 0))), el("span", {}, "Nasdaq day trade"),
      el("p", {}, state.nasdaq.side ? `Betting on a ${state.nasdaq.side > 0 ? "rise" : "fall"}` : "No position"))] : []),
  );
  showLimits(state.limits, state);
  fillTable($("trades"), ["When", "What", "Size", "Result"], state.trades.length
    ? state.trades.slice(0, 20).map((t) => [clock(t.at), `${t.side === "buy" ? "Bought" : "Sold"} ${t.symbol}`,
      percent(t.weight, 1), t.status])
    : [["No trades yet", "", "", ""]]);
  $("events").replaceChildren(...(state.events.length
    ? state.events.slice(0, 12).map((e) => el("li", { class: e.level }, el("time", {}, clock(e.at)), e.text))
    : [el("li", {}, "Nothing to report.")]));
}

const read = async (path) => {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response.json();
};

let latest = null;
async function refresh() {
  try {
    const state = await read("api/state");
    if (state.heartbeat && state.start) {
      latest = state;
      showLive(state);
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
const backtest = await read("data/backtest.json");
showEvidence(backtest, backtest.trials);
showLimits(backtest.limits);
await refresh();
setInterval(() => {
  if (!document.hidden) refresh();
}, 120_000);
