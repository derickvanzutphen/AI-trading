/** Small chart helpers. No library, no build step. */

const SVG = "http://www.w3.org/2000/svg";

export function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attributes)) node.setAttribute(k, v);
  node.append(...children);
  return node;
}

function shape(tag, attributes, text) {
  const node = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attributes)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
}

function evenTicks(low, high, target) {
  const raw = (high - low) / target;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw);
  const out = [];
  for (let v = Math.ceil(low / step) * step; v <= high; v += step) out.push(Number(v.toFixed(8)));
  return out;
}

const redraws = new Map();
let frame = 0;
new ResizeObserver(() => {
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => {
    for (const draw of redraws.values()) draw();
  });
}).observe(document.body);

/** Draw now, and again whenever the page changes width. */
export function lineChart(box, options) {
  redraws.set(box, () => draw(box, options));
  draw(box, options);
}

/**
 * Lines over time with a crosshair. A null value leaves a gap at the start of a line. Stacked lines
 * become layers that share one whole.
 */
function draw(box, { labels, lines, tick, value, axis, moment, log = false, stacked = false }) {
  const width = box.clientWidth;
  const height = box.clientHeight;
  if (!width) return;
  const phone = width < 640;
  // Layers fill the whole chart, so on a phone their names go above it.
  const area = { left: 56, right: width - (phone ? 10 : 150), top: stacked && phone ? 56 : 12, bottom: height - 30 };
  const scale = log ? Math.log : (v) => v;
  const all = lines.flatMap((l) => l.values).filter((v) => v !== null);
  let low = scale(Math.min(...all));
  let high = scale(Math.max(...all));
  const room = (high - low || 0.01) * 0.06;
  low = stacked ? 0 : low - room;
  high = stacked ? 1 : high + room;
  const x = (i) => area.left + ((area.right - area.left) * i) / Math.max(labels.length - 1, 1);
  const y = (v) => area.bottom - ((area.bottom - area.top) * (scale(v) - low)) / (high - low);

  const svg = shape("svg", { width, height, "aria-hidden": "true" });
  const marks = log
    ? [0.25, 0.5, 1, 2, 5, 10, 20, 50, 100].filter((v) => scale(v) > low && scale(v) < high)
    : evenTicks(low, high, phone ? 4 : 6);
  for (const v of marks) {
    svg.append(
      shape("line", { x1: area.left, x2: area.right, y1: y(v), y2: y(v), stroke: "var(--line)" }),
      shape("text", { x: area.left - 8, y: y(v) + 5, "text-anchor": "end" }, tick(v)),
    );
  }
  const count = Math.min(phone ? 3 : 6, labels.length);
  for (let k = 0; k < count; k++) {
    const i = Math.round((k * (labels.length - 1)) / Math.max(count - 1, 1));
    const anchor = k === 0 ? "start" : k === count - 1 ? "end" : "middle";
    svg.append(shape("text", { x: x(i), y: height - 8, "text-anchor": anchor }, axis(i)));
  }
  /** The top of a number of layers. */
  const top = (layers, i) => lines.slice(0, layers).reduce((sum, l) => sum + l.values[i], 0);
  for (const [k, line] of stacked ? lines.entries() : []) {
    const edge = (layers) => labels.map((_, i) => `${x(i)},${y(top(layers, i))}`);
    svg.append(shape("polygon", {
      points: [...edge(k), ...edge(k + 1).reverse()].join(" "), fill: line.colour, stroke: "var(--ground)", "stroke-width": 1.5,
    }));
  }
  for (const line of stacked ? [] : lines) {
    const points = line.values.flatMap((v, i) => v === null ? [] : [`${x(i)},${y(v)}`]);
    svg.append(shape("polyline", {
      points: points.join(" "), fill: "none", stroke: line.colour,
      "stroke-width": line.main ? 3 : 2, "stroke-linejoin": "round", "stroke-linecap": "round",
      ...(line.dashed && { "stroke-dasharray": "2 5" }),
    }));
  }
  const last = labels.length - 1;
  const ends = lines.map((l, k) => ({ ...l, end: y(stacked ? (top(k, last) + top(k + 1, last)) / 2 : l.values[last]) }))
    .sort((a, b) => a.end - b.end);
  ends.forEach((l, k) => {
    l.at = k ? Math.max(l.end, ends[k - 1].at + 20) : l.end;
  });
  const overflow = Math.max(0, ends.at(-1).at - area.bottom);
  for (const l of ends) {
    if (!stacked) {
      svg.append(shape("circle", {
        cx: area.right, cy: l.end, r: 5, fill: l.colour, stroke: "var(--ground)", "stroke-width": 2,
      }));
    }
    if (!phone) {
      svg.append(shape("text", { x: area.right + 12, y: l.at - overflow + 5, class: "name" }, l.name));
    }
  }
  const hair = shape("line", { y1: area.top, y2: area.bottom, stroke: "var(--ink)", opacity: 0 });
  svg.append(hair);
  const tip = el("div", { class: "tip", hidden: "" });
  const legend = el("div", { class: "legend" }, ...lines.map((l) =>
    el("span", {}, el("i", { style: `background:${l.colour}` }), l.name)));
  box.replaceChildren(svg, tip, ...(lines.length > 1 && phone ? [legend] : []));

  box.onpointermove = (event) => {
    const share = (event.clientX - box.getBoundingClientRect().left - area.left) /
      (area.right - area.left);
    const i = Math.min(labels.length - 1, Math.max(0, Math.round(share * (labels.length - 1))));
    hair.setAttribute("x1", x(i));
    hair.setAttribute("x2", x(i));
    hair.setAttribute("opacity", 0.6);
    tip.replaceChildren(el("b", {}, moment(i)), ...lines.filter((l) => l.values[i] !== null)
      .map((l) => el("div", {}, `${l.name}: ${value(l.values[i])}`)));
    tip.hidden = false;
    const flip = x(i) + 14 + tip.offsetWidth > width;
    tip.style.left = `${Math.max(0, flip ? x(i) - tip.offsetWidth - 14 : x(i) + 14)}px`;
  };
  box.onpointerleave = () => {
    tip.hidden = true;
    hair.setAttribute("opacity", 0);
  };
}

/** Groups of labelled bars that share one scale, with losses to the left of the zero line. */
export function pairedBars(box, { groups, series, format }) {
  const values = groups.flatMap((g) => g.values);
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  // Room for the numbers at both ends of the longest bars.
  const span = (high - low) * (low < 0 ? 1.5 : 1.22);
  const zero = low < 0 ? (-low + (high - low) * 0.25) / span : 0;
  const legend = el("div", { class: "legend" }, ...series.map((s) =>
    el("span", {}, el("i", { style: `background:${s.colour}` }), s.name)));
  box.replaceChildren(
    ...(series.length > 1 ? [legend] : []),
    ...groups.map((g) => el("div", { class: "pair" }, el("span", {}, g.name),
      el("div", {}, ...g.values.map((v, i) => {
        const size = (100 * Math.abs(v)) / span;
        const start = 100 * zero - (v < 0 ? size : 0);
        const bar = el("i", {
          class: v < 0 ? "left" : "",
          style: `margin-left:${start}%;width:${size}%;background:${series[i].colour}`,
        });
        const label = el("b", {
          style: v < 0 ? `right:${100 - start}%` : `left:${start + size}%`,
        }, format(v));
        return el("div", { class: "track" }, bar, label);
      })))),
  );
}

export function fillTable(table, head, rows) {
  table.replaceChildren(
    el("thead", {}, el("tr", {}, ...head.map((h) => el("th", { scope: "col" }, h)))),
    el("tbody", {}, ...rows.map((r) => el("tr", {}, ...r.map((c) => el("td", {}, c))))),
  );
}
