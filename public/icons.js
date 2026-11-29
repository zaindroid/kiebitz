// The small line icons and the brand mark of the pages, drawn here so that nothing is loaded from elsewhere
// and the pages keep working with the network off. Built with DOM calls, never from markup in text.
const NS = "http://www.w3.org/2000/svg";
const PATHS = {
  mic: "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z M5 11a7 7 0 0 0 14 0 M12 18v3",
  camera: "M4 8h3l2-3h6l2 3h3v11H4z M12 17a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z",
  chat: "M4 5h16v11H9l-5 4z",
  cube: "M12 3l8 4.5v9L12 21l-8-4.5v-9z M4 7.5l8 4.5 8-4.5 M12 12v9",
  check: "M5 12.5l4.5 4.5L19 7.5",
  close: "M6 6l12 12 M18 6L6 18",
  play: "M8 5l11 7-11 7z",
  chevron: "M9 6l6 6-6 6",
  up: "M12 19V5 M6 11l6-6 6 6",
  bolt: "M13 3L5 14h6l-1 7 8-11h-6z",
  sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M12 2v3 M12 19v3 M2 12h3 M19 12h3 M5 5l2 2 M17 17l2 2 M19 5l-2 2 M7 17l-2 2",
  heat: "M12 3c1 3 5 5 5 10a5 5 0 0 1-10 0c0-2 1-3 2-4 0 2 1 3 2 3 0-3-1-5 1-9z",
  layers: "M12 4l9 5-9 5-9-5z M3 14l9 5 9-5",
  lock: "M6 11h12v9H6z M8.5 11V8a3.5 3.5 0 0 1 7 0v3",
  plus: "M12 5v14 M5 12h14",
  pen: "M4 20l1-4L16 5l3 3L8 19z",
  wave: "M4 10v4 M8 7v10 M12 4v16 M16 8v8 M20 10v4",
  list: "M8 6h12 M8 12h12 M8 18h12 M4 6h.01 M4 12h.01 M4 18h.01",
};
const svg = (size, kids) => {
  const node = document.createElementNS(NS, "svg");
  for (const [k, v] of Object.entries({ width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", class: "icon" })) node.setAttribute(k, v);
  node.append(...kids);
  return node;
};
const shape = (tag, attrs) => { const node = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v); return node; };

/** A line icon by name, in the colour of the text around it. */
export const icon = (name, size = 20) => svg(size, [shape("path", { d: PATHS[name] || PATHS.close })]);

/** The Kiebitz mark: a roof with a point under it, on a coloured square. */
export function brand(size = 32, dark = false) {
  const box = document.createElement("span");
  box.className = `mark${dark ? " dark" : ""}`;
  box.setAttribute("aria-hidden", "true");
  box.append(svg(Math.round(size * 0.56), [shape("path", { d: "M4 18L12 4L20 18H4Z", "stroke-width": "2" }), shape("circle", { cx: "12", cy: "14", r: "2.5", fill: "currentColor", stroke: "none" })]));
  return box;
}

/** A round progress ring. Returns {node, set(done, total)}. */
export function ring(size = 64) {
  const r = 26, around = 2 * Math.PI * r;
  const track = shape("circle", { cx: "32", cy: "32", r, fill: "none", class: "ring-track", "stroke-width": "6" });
  const bar = shape("circle", { cx: "32", cy: "32", r, fill: "none", class: "ring-bar", "stroke-width": "6", "stroke-linecap": "round", "stroke-dasharray": around.toFixed(2), "stroke-dashoffset": around.toFixed(2) });
  const node = document.createElementNS(NS, "svg");
  for (const [k, v] of Object.entries({ width: size, height: size, viewBox: "0 0 64 64", "aria-hidden": "true", class: "ring" })) node.setAttribute(k, v);
  node.append(track, bar);
  return { node, set(done, total) { bar.setAttribute("stroke-dashoffset", (around * (1 - (total ? Math.min(1, done / total) : 0))).toFixed(2)); } };
}
