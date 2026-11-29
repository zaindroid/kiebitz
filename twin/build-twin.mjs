#!/usr/bin/env node
// Kiebitz twin view: a figure.json -> one HTML file that shows ONLY the 3D model.
// No title, toolbar, command box, step bar, developer panel or footer.
// The host app drives it (iframe + postMessage, or window.figure in the same page).
//
// It reuses figure-kit's reader, mesher and runtime unchanged, and adds three tools:
//   set_marker   {x, y, z?, heading_deg?, label?}   "you are here" dot, in figure coordinates
//   clear_marker {}
//   set_hazards  {hazards: [{id, x, y, r, text}]}   set_marker then reports which ones the dot is inside
//   set_pins     {pins: [{id, x, y, z?, label, kind?}]}   tappable pins; a tap tells the host page which one
//
// The page only takes postMessage calls from its own origin.
//
// Usage:  node build-twin.mjs <figure.json> <out.html> [--kit <path to figure-kit>] [--labels off]
// From code: buildTwin(figure, {labels}) returns {html, scripts, parts}; `scripts` are the inline scripts,
// so a server can allow exactly those in its Content-Security-Policy.
// Zero dependencies. Node 18+.

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const KIT = fileURLToPath(new URL("../vendor/figure-kit", import.meta.url));

/** figure (the JSON object) -> {html, scripts, parts}. Throws an error listing what is wrong with the figure. */
export async function buildTwin(input, { kit = KIT, labels = true } = {}) {
// line endings are made plain: a browser hashes an inline script with them normalised, and the server's hash must match
const src = (name) => readFileSync(resolve(kit, "src", name), "utf8").replace(/\r\n?/g, "\n");
const { normalize } = await import(pathToFileURL(resolve(kit, "src", "spec.mjs")).href);

const result = normalize(input);
if (!result.ok || !result.figure) throw Object.assign(new Error("The figure has errors: " + result.errors.join(" ")), { errors: result.errors });
const fig = result.figure;

const strip = (source) => source.replace(/^export\s+(?=(?:async\s+)?(?:function|const|let|class)\b)/gm, "");
const scoped = (file, names) => `const { ${names} } = (() => {\n${strip(src(file))}\nreturn { ${names} };\n})();`;
const LS = String.fromCharCode(0x2028), PS = String.fromCharCode(0x2029);
const embed = (value) => JSON.stringify(value).replace(/</g, "\\u003c").split(LS).join("\\u2028").split(PS).join("\\u2029");
const esc = (text) => String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// Runs inside the same scope as the kit's runtime, after it. Adds the marker, hazards and host notifications.
const additions = String.raw`
// ---- Kiebitz additions ----
// the slide buttons: a tenth of the view's distance per tap
stage.querySelector(".ov-tools")?.addEventListener("click", (event) => {
  const b = event.target.closest("[data-pan]");
  if (!b) return;
  const s = now().dist * 0.1, side = b.dataset.pan;
  call("pan", { right: side === "left" ? -s : side === "right" ? s : 0, up: side === "up" ? s : side === "down" ? -s : 0 });
});
const ov = { at: null, heading: null, hazards: [], el: document.createElement("div") };
ov.el.className = "ov-marker";
ov.el.innerHTML = '<span class="ov-cone"></span><span class="ov-dot"></span><span class="ov-label"></span>';
ov.el.style.visibility = "hidden";
tagLayer.appendChild(ov.el);

function ovPlace() {
  const p = ov.at ? project(toView(ov.at)) : null;
  if (!p) { ov.el.style.visibility = "hidden"; return; }
  ov.el.style.visibility = "visible";
  ov.el.style.transform = "translate(" + p[0].toFixed(1) + "px," + p[1].toFixed(1) + "px)";
  const cone = ov.el.firstChild;
  if (ov.heading == null) { cone.style.display = "none"; return; }
  const h = ov.heading * DEG, reach = RADIUS * 0.08;
  const q = project(toView([ov.at[0] + Math.sin(h) * reach, ov.at[1] - Math.cos(h) * reach, ov.at[2]]));
  if (!q) { cone.style.display = "none"; return; }
  cone.style.display = "";
  cone.style.transform = "rotate(" + (Math.atan2(q[1] - p[1], q[0] - p[0]) / DEG + 90).toFixed(1) + "deg)";
}
// pins: places on the model that belong to an item of the checklist. A tap is reported to the host page.
const pins = { list: [], layer: document.createElement("div") };
pins.layer.className = "ov-pins";
tagLayer.appendChild(pins.layer);
function pinsPlace() {
  for (const pin of pins.list) {
    const p = project(toView([pin.x, pin.y, pin.z]));
    pin.el.style.visibility = p ? "visible" : "hidden";
    if (p) pin.el.style.transform = "translate(" + p[0].toFixed(1) + "px," + p[1].toFixed(1) + "px)";
  }
}
function pinsSet(list) {
  pins.layer.textContent = "";
  pins.list = list.slice(0, 40).map((raw, i) => ({ id: String(raw.id ?? i + 1), x: Number(raw.x), y: Number(raw.y), z: Number.isFinite(Number(raw.z)) ? Number(raw.z) : 0.5, label: String(raw.label ?? "").slice(0, 60), kind: raw.kind === "hazard" || raw.kind === "done" ? raw.kind : "open" }))
    .filter((pin) => Number.isFinite(pin.x) && Number.isFinite(pin.y));
  for (const pin of pins.list) {
    pin.el = document.createElement("button");
    pin.el.type = "button";
    pin.el.className = "ov-pin";
    pin.el.dataset.kind = pin.kind;
    pin.el.title = pin.label;
    const text = document.createElement("span");
    text.textContent = pin.label;
    pin.el.appendChild(text);
    pin.el.addEventListener("click", () => { if (window.parent !== window) window.parent.postMessage({ type: "figure.pin", id: pin.id }, window.location.origin); });
    pins.layer.appendChild(pin.el);
  }
  dirty = true;
}
const ovPlaceTags = placeTags;
placeTags = function () { ovPlaceTags(); ovPlace(); pinsPlace(); };

const ovNear = () => !ov.at ? [] : ov.hazards
  .map((z) => ({ id: z.id, text: z.text, distance: +Math.hypot(ov.at[0] - z.x, ov.at[1] - z.y).toFixed(2), r: z.r }))
  .filter((z) => z.distance <= z.r).map(({ r, ...z }) => z);

const ovCall = call;
call = function (name, args) {
  args = args && typeof args === "object" ? args : {};
  if (name === "set_marker") {
    const x = Number(args.x), y = Number(args.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return { ok: false, error: "set_marker needs numbers x and y in figure coordinates." };
    ov.at = [x, y, Number.isFinite(Number(args.z)) ? Number(args.z) : 0];
    ov.heading = Number.isFinite(Number(args.heading_deg)) ? Number(args.heading_deg) : null;
    ov.el.lastChild.textContent = String(args.label ?? "").slice(0, 40);
    dirty = true;
    return { ok: true, marker: { x, y, z: ov.at[2], heading_deg: ov.heading }, near: ovNear(), state: state() };
  }
  if (name === "clear_marker") { ov.at = null; dirty = true; return { ok: true, state: state() }; }
  if (name === "set_hazards") {
    const list = Array.isArray(args.hazards) ? args.hazards : [];
    ov.hazards = list.map((z, i) => ({ id: String(z.id ?? i + 1), x: Number(z.x), y: Number(z.y), r: Number(z.r) || 1, text: String(z.text ?? "") }))
      .filter((z) => Number.isFinite(z.x) && Number.isFinite(z.y));
    return { ok: true, hazards: ov.hazards.length, near: ovNear() };
  }
  if (name === "set_pins") { pinsSet(Array.isArray(args.pins) ? args.pins : []); return { ok: true, pins: pins.list.length }; }
  // In the app, picking a part must not throw the rest of the model out of view: stay put unless asked to fly.
  if (name === "highlight_part" && args.fly === undefined) args = { ...args, fly: false };
  if (name === "frame_all") { const c = now(); fly(fit([LO, HI], c.az, c.el)); return { ok: true, state: state() }; }
  if (name === "frame") {
    const boxes = (Array.isArray(args.parts) ? args.parts : []).map((id) => FIG.parts[partIndex.get(String(id))]).filter(Boolean).map((part) => boxView(part.bb));
    if (args.marker !== false && ov.at) { const m = toView(ov.at); boxes.push([m, m]); }
    const c = now();
    if (!boxes.length) { fly(fit([LO, HI], c.az, c.el)); return { ok: true, state: state() }; }
    const pad = RADIUS * 0.1;
    const lo = [0, 1, 2].map((k) => Math.min(...boxes.map((b) => b[0][k])) - pad), hi = [0, 1, 2].map((k) => Math.max(...boxes.map((b) => b[1][k])) + pad);
    fly(fit([lo, hi], c.az, c.el, 1.25));
    return { ok: true, state: state() };
  }
  return ovCall(name, args);
};
TOOLS.push(
  { name: "set_marker", description: "Show a 'you are here' dot at x, y (figure coordinates). heading_deg is clockwise from north (the back). Returns the hazards the dot is inside.", parameters: { type: "object", properties: { x: { type: "number" }, y: { type: "number" }, z: { type: "number" }, heading_deg: { type: "number" }, label: { type: "string" } }, required: ["x", "y"] } },
  { name: "clear_marker", description: "Hide the 'you are here' dot.", parameters: { type: "object", properties: {} } },
  { name: "set_hazards", description: "Set circular hazard zones. Each is {id, x, y, r, text}.", parameters: { type: "object", properties: { hazards: { type: "array", items: { type: "object" } } }, required: ["hazards"] } },
  { name: "set_pins", description: "Show tappable pins. Each is {id, x, y, z, label, kind}; kind is open, done or hazard.", parameters: { type: "object", properties: { pins: { type: "array", items: { type: "object" } } }, required: ["pins"] } },
  { name: "frame_all", description: "Bring the whole model back into view, keeping the current angle.", parameters: { type: "object", properties: {} } },
  { name: "frame", description: "Zoom so the listed parts, and the marker unless marker is false, all fit in view.", parameters: { type: "object", properties: { parts: { type: "array", items: { type: "string" } }, marker: { type: "boolean" } } } },
);
window.figure.call = call;
window.figure.tools = toOpenAI(TOOLS);
window.figure.toolsAnthropic = toAnthropic(TOOLS);

// tell the host page whenever the picked part or the step changes
const ovRefresh = refresh;
refresh = function (say) {
  ovRefresh(say);
  if (window.parent !== window) window.parent.postMessage({ type: "figure.state", state: state() }, window.location.origin === "null" ? "*" : window.location.origin);
};
${labels ? "" : "setLabels(false);"}
`;

const css = src("style.css") + `
html,body{height:100%;margin:0;background:transparent;overflow:hidden}
.fk-stage{display:block;height:100%}
.fk-view{height:100%;min-height:0;border:0;border-radius:0;background:var(--ov-bg,#f3f3ef)}
.fk-steps,.ov-stubs{display:none!important}
.fk-view{position:relative}
.fk-tags .fk-tag:first-child,.fk-tag .fk-num{display:none}
.ov-tools{position:absolute;left:8px;right:8px;bottom:8px;z-index:5;display:flex;flex-wrap:wrap;gap:6px;justify-content:center;pointer-events:none}
.ov-group{display:flex;gap:2px;padding:3px;border-radius:12px;background:rgba(255,255,255,.92);box-shadow:0 1px 4px rgba(0,0,0,.18);pointer-events:auto}
.ov-tools button{min-width:36px;height:36px;padding:0 6px;border:0;border-radius:9px;background:transparent;color:#1e2229;font:600 17px/1 system-ui,sans-serif;cursor:pointer;touch-action:manipulation}
.ov-tools button.ov-word{font-size:12px;padding:0 9px}
.ov-tools button:hover,.ov-tools button:active{background:#e0f7ff;color:#004d61}
.ov-tools button:focus-visible{outline:2px solid #007f9c;outline-offset:1px}
@media (max-width:520px){.ov-tools{left:4px;right:4px;bottom:4px;gap:4px}.ov-group{padding:2px;border-radius:10px}.ov-tools button{min-width:30px;height:30px;font-size:15px;padding:0 4px}.ov-tools button.ov-word{font-size:11px;padding:0 6px}}
.ov-marker{position:absolute;left:0;top:0;width:0;height:0;will-change:transform;z-index:2}
.ov-dot{position:absolute;left:-8px;top:-8px;width:16px;height:16px;border-radius:50%;background:#1c6dd0;border:3px solid #fff;box-shadow:0 0 0 2px rgba(28,109,208,.35),0 0 0 9px rgba(28,109,208,.14)}
.ov-cone{position:absolute;left:-13px;top:-34px;width:0;height:0;border-left:13px solid transparent;border-right:13px solid transparent;border-bottom:30px solid rgba(28,109,208,.38);transform-origin:13px 34px}
.ov-label{position:absolute;left:14px;top:-10px;white-space:nowrap;font:600 12px var(--fk-sans);color:#1c6dd0;paint-order:stroke;text-shadow:0 0 3px #fff,0 0 3px #fff}
.ov-label:empty{display:none}
.ov-pins{position:absolute;inset:0;pointer-events:none}
.ov-pin{position:absolute;left:0;top:0;width:0;height:0;padding:0;border:0;background:none;pointer-events:auto;cursor:pointer;will-change:transform}
.ov-pin::before{content:"";position:absolute;left:-11px;top:-30px;width:22px;height:22px;border-radius:50% 50% 50% 0;transform:rotate(-45deg);background:#b3261e;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.35)}
.ov-pin[data-kind="done"]::before{background:#17794a}
.ov-pin[data-kind="hazard"]::before{background:#8a5a00}
.ov-pin span{position:absolute;left:14px;top:-32px;white-space:nowrap;font:600 12px var(--fk-sans);color:#16181d;background:rgba(255,255,255,.92);padding:2px 6px;border-radius:6px;box-shadow:0 1px 3px rgba(0,0,0,.2)}
.ov-pin:focus-visible span{outline:2px solid #1c4fd0}
`;

const guard = `window.addEventListener("message", (event) => { if (event.origin !== window.location.origin) event.stopImmediatePropagation(); }, true);`;
const script = [guard, scoped("mesh.mjs", "meshOf, rayHit"), scoped("tools.mjs", "toolList, toOpenAI, toAnthropic"), src("runtime.js"), additions].join("\n");

// The kit's runtime looks these elements up, so they exist but are never shown.
const stubs = `<div class="ov-stubs" hidden><span data-name></span><span data-role></span><span data-readout></span><span data-status></span><form class="fk-ask"><input type="text"><span data-reply></span><button type="button" data-mic></button></form></div>`;
const steps = `<div class="fk-steps" hidden><button type="button" data-step-prev></button><div><span data-step-count></span><span data-step-title></span><div data-step-text></div></div><button type="button" data-step-next></button><div data-step-dots></div></div>`;

const data = `window.__FIGURE__=${embed(fig)};`, code = `(() => {\n${script}\n})();`;
const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(fig.title)}</title>
<style>${css}</style>
</head>
<body>
<div class="fk-stage" tabindex="0" role="group" aria-label="${esc(fig.title)}: 3D model with ${fig.parts.length} labelled parts.">
<div class="fk-view"><div class="fk-tools ov-tools" role="toolbar" aria-label="Move the view">
<div class="ov-group"><button type="button" data-act="left" aria-label="Turn left" title="Turn left">&#x21BA;</button><button type="button" data-act="right" aria-label="Turn right" title="Turn right">&#x21BB;</button></div>
<div class="ov-group"><button type="button" data-act="up" aria-label="Tilt up" title="Tilt up">&#x2B06;&#xFE0E;</button><button type="button" data-act="down" aria-label="Tilt down" title="Tilt down">&#x2B07;&#xFE0E;</button></div>
<div class="ov-group"><button type="button" data-act="in" aria-label="Zoom in" title="Zoom in">+</button><button type="button" data-act="out" aria-label="Zoom out" title="Zoom out">&#x2212;</button></div>
<div class="ov-group"><button type="button" data-pan="left" aria-label="Move left" title="Move left">&#x25C0;&#xFE0E;</button><button type="button" data-pan="up" aria-label="Move back" title="Move back">&#x25B2;&#xFE0E;</button><button type="button" data-pan="down" aria-label="Move forward" title="Move forward">&#x25BC;&#xFE0E;</button><button type="button" data-pan="right" aria-label="Move right" title="Move right">&#x25B6;&#xFE0E;</button></div>
<div class="ov-group"><button type="button" data-act="view-top" class="ov-word" title="Seen from above">Top</button><button type="button" data-act="view-3d" class="ov-word" title="Seen at an angle">3D</button><button type="button" data-act="reset" class="ov-word" title="Back to the start">Reset</button></div>
</div><canvas aria-hidden="true"></canvas><svg class="fk-flows" aria-hidden="true"></svg><div class="fk-tags" aria-hidden="true"></div><div class="fk-plan"></div>${steps}</div>
${stubs}
</div>
<script>${data}</script>
<script>${code}</script>
</body>
</html>
`;
return { html, scripts: [data, code], parts: fig.parts.length };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const flag = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : fallback; };
  const kit = resolve(flag("--kit", KIT));
  const labels = flag("--labels", "on") !== "off";
  const [input, output] = args;
  if (!input || !output) { console.error("Usage: node build-twin.mjs <figure.json> <out.html> [--kit <path>] [--labels off]"); process.exit(1); }
  try {
    const { html, parts } = await buildTwin(JSON.parse(readFileSync(input, "utf8")), { kit, labels });
    writeFileSync(output, html);
    console.log(`Built ${output}: ${parts} parts, ${(html.length / 1024).toFixed(0)} KB, labels ${labels ? "on" : "off"}.`);
  } catch (error) {
    console.error(error.errors ? "The figure has errors:\n  " + error.errors.join("\n  ") : error.message);
    process.exit(1);
  }
}
