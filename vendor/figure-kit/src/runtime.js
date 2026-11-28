// The page. Reads window.__FIGURE__ (a checked figure), draws it in 3D, and exposes every action as a function
// under window.figure so code, a voice agent or a language model can drive it.
// meshOf, rayHit, toolList, toOpenAI and toAnthropic are pasted in above this file by the build.

const FIG = window.__FIGURE__;
const DEG = Math.PI / 180;
const $ = (selector, root = document) => root.querySelector(selector);
const stage = $(".fk-stage"), view = $(".fk-view"), canvas = $("canvas", view);
const tagLayer = $(".fk-tags"), flowLayer = $(".fk-flows"), stepBar = $(".fk-steps"), plan = $(".fk-plan");
const nameEl = $("[data-name]"), roleEl = $("[data-role]"), readout = $("[data-readout]"), statusEl = $("[data-status]");
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const partIndex = new Map(FIG.parts.map((part, index) => [part.id, index]));
const numberOf = (index) => String(index + 1).padStart(2, "0");
const escapeHtml = (text) => String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// ---- what is selected ----
let picked = "";        // one part chosen by the user or an agent
let hovered = "";       // part under the mouse, only when nothing is chosen
let stepIndex = -1;     // step of the walkthrough being shown, or -1
let showTags = true;
const flowsOn = new Set(FIG.flows.filter((flow) => flow.always).map((flow) => flow.id));
const onParts = () => (picked ? [picked] : stepIndex >= 0 ? FIG.steps[stepIndex].parts : []);

// ---- small vector helpers (view coordinates: x right, y up, z towards the front) ----
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b, s = 1) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const toView = (p) => [p[0], p[2], p[1]];   // figure (x, y, z-up) -> view
const boxView = (bb) => [toView(bb[0]), toView(bb[1])];
const LO = toView(FIG.bb[0]), HI = toView(FIG.bb[1]);
const CENTRE = [(LO[0] + HI[0]) / 2, (LO[1] + HI[1]) / 2, (LO[2] + HI[2]) / 2];
const RADIUS = Math.hypot(HI[0] - LO[0], HI[1] - LO[1], HI[2] - LO[2]) / 2 || 1;
const FOV = 30 * DEG, T = Math.tan(FOV / 2);

// ---- camera: orbits a target. az turns it around the figure, el tilts it, dist zooms ----
const START = { az: (FIG.view && FIG.view.rotate != null ? FIG.view.rotate : -38) * DEG, el: (FIG.view && FIG.view.tilt != null ? FIG.view.tilt : 34) * DEG };
const cam = { az: START.az, el: START.el, dist: RADIUS * 4, t: CENTRE.slice() };
let goal = null, dirty = true, cssW = 1, cssH = 1, lift = 0; // lift: share of the view height kept clear at the bottom for the step bar
const mvp = new Float32Array(16);
const now = () => goal || cam;
const basis = (c = cam) => {
  const off = [Math.cos(c.el) * Math.sin(c.az), Math.sin(c.el), Math.cos(c.el) * Math.cos(c.az)];
  const eye = add(c.t, off, c.dist), f = norm(sub(c.t, eye)), r = norm(cross(f, [0, 1, 0])), u = cross(r, f);
  return { eye, f, r, u };
};
function clampCam(c) {
  c.el = Math.min(89.4 * DEG, Math.max(4 * DEG, c.el));
  c.dist = Math.min(RADIUS * 14, Math.max(RADIUS * 0.12, c.dist));
  for (let i = 0; i < 3; i++) c.t[i] = Math.min(HI[i] + RADIUS, Math.max(LO[i] - RADIUS, c.t[i]));
}
// distance at which a box fills the view from a given direction
function fit(box, az, el, margin = 1.1) {
  const [lo, hi] = box, t = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  const { f, r, u } = basis({ az, el, dist: 1, t });
  const aspect = cssW / cssH;
  let dist = 0;
  for (let i = 0; i < 8; i++) {
    const d = sub([i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]], t);
    dist = Math.max(dist, Math.abs(dot(d, r)) / (T * aspect) - dot(d, f), Math.abs(dot(d, u)) / (T * (1 - lift)) - dot(d, f));
  }
  return { t, dist: Math.max(dist * margin, RADIUS * 0.12) };
}
const PRESET = { "3d": () => [START.az, START.el], top: () => [0, 89.4 * DEG], front: () => [0, 14 * DEG], side: () => [90 * DEG, 18 * DEG] };
const viewOf = (name) => { const [az, el] = PRESET[name](); return { az, el, ...fit([LO, HI], az, el) }; };
function fly(to) {
  const next = { az: now().az, el: now().el, dist: now().dist, t: now().t.slice(), ...to };
  if (to.t) next.t = to.t.slice();
  next.az = cam.az + Math.atan2(Math.sin(next.az - cam.az), Math.cos(next.az - cam.az)); // the short way round
  clampCam(next);
  goal = next;
  dirty = true;
}
const jump = () => { goal = null; clampCam(cam); dirty = true; };
function focusOn(ids, zoom) {
  const boxes = ids.map((id) => FIG.parts[partIndex.get(id)]).filter(Boolean).map((part) => boxView(part.bb));
  if (!boxes.length) return;
  const lo = [0, 1, 2].map((k) => Math.min(...boxes.map((b) => b[0][k]))), hi = [0, 1, 2].map((k) => Math.max(...boxes.map((b) => b[1][k])));
  const pad = RADIUS * 0.12, c = now();
  const f = fit([lo.map((v) => v - pad), hi.map((v) => v + pad)], c.az, c.el, 1.5);
  // never closer than about half the whole figure, so the part stays in context
  fly({ t: f.t, dist: zoom ? f.dist / zoom : Math.max(f.dist, fit([LO, HI], c.az, c.el).dist * 0.55) });
}

// ---- header, labels, cards: everything that follows the selection ----
function describe(id) {
  const index = partIndex.get(id), part = FIG.parts[index];
  return { id, number: index + 1, name: part.name, size: part.size || null, role: part.role };
}
function refresh(say = true) {
  const on = onParts();
  stage.toggleAttribute("data-pick", on.length > 0);
  if (picked) {
    const p = describe(picked);
    nameEl.textContent = numberOf(p.number - 1) + " · " + p.name + (p.size ? " · " + p.size : "");
    roleEl.textContent = p.role;
    readout.textContent = numberOf(p.number - 1) + " · " + p.name.toLowerCase();
    if (say) statusEl.textContent = p.name + ". " + p.role;
  } else if (stepIndex >= 0) {
    const step = FIG.steps[stepIndex];
    nameEl.textContent = "Step " + (stepIndex + 1) + " of " + FIG.steps.length + " · " + step.title;
    roleEl.textContent = step.text;
    readout.textContent = "step " + (stepIndex + 1) + " / " + FIG.steps.length;
    if (say) statusEl.textContent = step.title + ". " + step.text;
  } else if (hovered) {
    const p = describe(hovered);
    nameEl.textContent = numberOf(p.number - 1) + " · " + p.name + (p.size ? " · " + p.size : "");
    roleEl.textContent = p.role;
    readout.textContent = numberOf(p.number - 1) + " · " + p.name.toLowerCase();
  } else {
    nameEl.textContent = FIG.title;
    roleEl.textContent = FIG.subtitle || "Drag to rotate and tilt, right-drag or Shift-drag to pan, scroll to zoom. Click a part to pick it out; double-click to fly to it.";
    readout.textContent = FIG.parts.length + " parts";
  }
  for (const el of plan.querySelectorAll("[data-part]")) el.toggleAttribute("data-on", on.includes(el.dataset.part));
  renderSteps();
  scene.setStates();
  dirty = true;
}
function pick(id, flyTo = false) {
  picked = picked === id && !flyTo ? "" : id;
  hovered = "";
  refresh();
  if (picked && flyTo) focusOn([picked]);
}
function stepPart(by) {
  const index = picked ? partIndex.get(picked) : by > 0 ? -1 : 0;
  picked = FIG.parts[(index + by + FIG.parts.length) % FIG.parts.length].id;
  refresh();
  focusOn([picked]);
}
function goStep(index) {
  if (!FIG.steps.length) return false;
  stepIndex = Math.min(FIG.steps.length - 1, Math.max(0, index));
  picked = "";
  const step = FIG.steps[stepIndex];
  for (const flow of FIG.flows) if (!flow.always) flowsOn.delete(flow.id);
  for (const id of step.flows) flowsOn.add(id);
  refresh();
  if (typeof step.view === "string") fly(viewOf(step.view));
  else if (step.view) {
    const az = step.view.rotate != null ? step.view.rotate * DEG : now().az, el = step.view.tilt != null ? step.view.tilt * DEG : now().el;
    const target = step.parts.length ? step.parts.map((id) => boxView(FIG.parts[partIndex.get(id)].bb)) : [[LO, HI]];
    const lo = [0, 1, 2].map((k) => Math.min(...target.map((b) => b[0][k]))), hi = [0, 1, 2].map((k) => Math.max(...target.map((b) => b[1][k])));
    const f = fit([lo, hi], az, el, 1.6);
    fly({ az, el, t: f.t, dist: Math.max(f.dist, fit([LO, HI], az, el).dist * 0.55) / (step.view.zoom || 1) });
  } else if (step.parts.length) focusOn(step.parts);
  return true;
}
function leaveSteps() {
  stepIndex = -1;
  for (const flow of FIG.flows) if (!flow.always) flowsOn.delete(flow.id);
}
function renderSteps() {
  if (!FIG.steps.length) return;
  stepBar.hidden = false;
  const active = stepIndex >= 0 ? FIG.steps[stepIndex] : null;
  $("[data-step-count]", stepBar).textContent = active ? stepIndex + 1 + " / " + FIG.steps.length : FIG.steps.length + " steps";
  $("[data-step-title]", stepBar).textContent = active ? active.title : "Walkthrough";
  $("[data-step-text]", stepBar).textContent = active ? active.text : "Press Next to go through it step by step.";
  $("[data-step-prev]", stepBar).disabled = stepIndex <= 0;
  $("[data-step-next]", stepBar).disabled = stepIndex >= FIG.steps.length - 1;
  for (const dot of stepBar.querySelectorAll("[data-step-dot]")) dot.setAttribute("aria-current", String(+dot.dataset.stepDot === stepIndex));
}
if (FIG.steps.length) {
  $("[data-step-dots]", stepBar).innerHTML = FIG.steps.map((step, i) => '<button type="button" data-step-dot="' + i + '" title="' + escapeHtml(step.title) + '" aria-label="Step ' + (i + 1) + ": " + escapeHtml(step.title) + '"><i></i>' + (step.time ? "<span>" + escapeHtml(step.time) + "</span>" : "") + "</button>").join("");
  stepBar.addEventListener("click", (event) => {
    const dotEl = event.target.closest("[data-step-dot]");
    if (dotEl) goStep(+dotEl.dataset.stepDot);
    else if (event.target.closest("[data-step-next]")) goStep(stepIndex + 1);
    else if (event.target.closest("[data-step-prev]")) goStep(stepIndex - 1);
  });
}

// ---- the 3D scene ----
const scene = (() => {
  const none = { ok: false, setStates() {}, partAt: () => "", draw() {} };
  const gl = canvas.getContext("webgl", { antialias: true, alpha: true }) || canvas.getContext("experimental-webgl");
  if (!gl) return none;
  const mesh = meshOf(FIG.parts);
  const BG = "vec3(.975,.975,.968)", TINT = "vec3(1.,.80,.60)";
  function program(vs, fs) {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    return p;
  }
  let solid, wire;
  try {
    // aState: 0 plain, 1 highlighted, 2 dimmed, 3 under the mouse
    solid = program(`attribute vec3 aPos,aNor,aCol;attribute float aState;uniform mat4 uMVP;uniform float uGhost;varying vec4 vCol;
void main(){
  float l=.58+.42*max(dot(normalize(aNor),vec3(.30,.87,.39)),0.);
  vec3 col=aCol*l;float a=1.;
  if(aState>.5&&aState<1.5)col=mix(col,${TINT}*l,.82);
  else if(aState>1.5&&aState<2.5)col=mix(col,${BG},.62);
  else if(aState>2.5)col=mix(col,${TINT}*l,.45);
  if(uGhost>.5)a=aState>.5&&aState<1.5?.5:aState>2.5?.3:.12;
  vCol=vec4(col*a,a);gl_Position=uMVP*vec4(aPos,1.);}`, `precision mediump float;varying vec4 vCol;void main(){gl_FragColor=vCol;}`);
    wire = program(`attribute vec3 aPos;attribute float aState;uniform mat4 uMVP;varying vec3 vCol;
void main(){
  vec3 col=vec3(.20,.20,.22);
  if(aState>.5&&aState<1.5)col=vec3(.85,.28,.06);else if(aState>1.5&&aState<2.5)col=mix(col,${BG},.72);
  vCol=col;gl_Position=uMVP*vec4(aPos,1.);gl_Position.z-=.0006*gl_Position.w;}`, `precision mediump float;varying vec3 vCol;void main(){gl_FragColor=vec4(vCol,1.);}`);
  } catch (error) {
    console.warn("3D view unavailable:", error.message);
    return none;
  }
  const loc = (p, names) => Object.fromEntries(names.map((n) => [n, n[0] === "a" ? gl.getAttribLocation(p, n) : gl.getUniformLocation(p, n)]));
  const S = loc(solid, ["aPos", "aNor", "aCol", "aState", "uMVP", "uGhost"]), W = loc(wire, ["aPos", "aState", "uMVP"]);
  // each list gets a fixed buffer of geometry and a small buffer of per-vertex state that changes with the selection
  function layer(data, stride, partAt) {
    const buffer = gl.createBuffer(), stateBuffer = gl.createBuffer(), count = data.length / stride;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
    const parts = new Uint16Array(count);
    for (let i = 0; i < count; i++) parts[i] = data[i * stride + partAt];
    return { buffer, stateBuffer, count, parts, states: new Float32Array(count) };
  }
  const layers = { solid: layer(mesh.solid, 10, 9), ghost: layer(mesh.ghost, 10, 9), line: layer(mesh.line, 4, 3) };
  function setStates() {
    const on = new Set(onParts().map((id) => partIndex.get(id))), hover = hovered ? partIndex.get(hovered) : -1;
    for (const l of Object.values(layers)) {
      for (let i = 0; i < l.count; i++) l.states[i] = on.size ? (on.has(l.parts[i]) ? 1 : 2) : l.parts[i] === hover ? 3 : 0;
      gl.bindBuffer(gl.ARRAY_BUFFER, l.stateBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, l.states, gl.DYNAMIC_DRAW);
    }
  }
  function bind(l, P, attrs, stride) {
    gl.bindBuffer(gl.ARRAY_BUFFER, l.buffer);
    for (const [name, size, offset] of attrs) { gl.enableVertexAttribArray(P[name]); gl.vertexAttribPointer(P[name], size, gl.FLOAT, false, stride, offset); }
    gl.bindBuffer(gl.ARRAY_BUFFER, l.stateBuffer);
    gl.enableVertexAttribArray(P.aState); gl.vertexAttribPointer(P.aState, 1, gl.FLOAT, false, 4, 0);
  }
  const SOLID_ATTRS = [["aPos", 3, 0], ["aNor", 3, 12], ["aCol", 3, 24]];
  function draw() {
    const dpr = Math.min(2, window.devicePixelRatio || 1), w = Math.round(cssW * dpr), h = Math.round(cssH * dpr);
    if (canvas.width !== w || canvas.height !== h) (canvas.width = w), (canvas.height = h);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST); gl.enable(gl.CULL_FACE); gl.disable(gl.BLEND); gl.depthMask(true);
    gl.useProgram(solid);
    gl.uniformMatrix4fv(S.uMVP, false, mvp);
    gl.uniform1f(S.uGhost, 0);
    bind(layers.solid, S, SOLID_ATTRS, 40);
    gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1, 1);
    gl.drawArrays(gl.TRIANGLES, 0, layers.solid.count);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.useProgram(wire);
    gl.uniformMatrix4fv(W.uMVP, false, mvp);
    bind(layers.line, W, [["aPos", 3, 0]], 16);
    gl.drawArrays(gl.LINES, 0, layers.line.count);
    if (layers.ghost.count) {
      gl.useProgram(solid);
      gl.uniform1f(S.uGhost, 1);
      bind(layers.ghost, S, SOLID_ATTRS, 40);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); gl.disable(gl.CULL_FACE);
      gl.drawArrays(gl.TRIANGLES, 0, layers.ghost.count);
      gl.depthMask(true); gl.disable(gl.BLEND);
    }
  }
  // what is under a point of the view: a solid part first, a see-through part only when nothing solid is there
  function partAt(px, py) {
    const { eye, dir } = rayAt(px, py);
    const hit = rayHit(mesh.solid, eye, dir) || rayHit(mesh.ghost, eye, dir);
    return hit ? FIG.parts[hit.part].id : "";
  }
  return { ok: true, setStates, partAt, draw };
})();

function matrices() {
  const { eye, f, r, u } = basis();
  const aspect = cssW / cssH, near = Math.max(RADIUS * 0.004, cam.dist / 60), far = cam.dist * 4 + RADIUS * 8;
  const P = [1 / (T * aspect), 0, 0, 0, 0, 1 / T, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0];
  const z = [-f[0], -f[1], -f[2]];
  const M = [r[0], u[0], z[0], 0, r[1], u[1], z[1], 0, r[2], u[2], z[2], 0, -dot(r, eye), -dot(u, eye), -dot(z, eye), 1];
  for (let c = 0; c < 4; c++) for (let row = 0; row < 4; row++) { let s = 0; for (let k = 0; k < 4; k++) s += P[k * 4 + row] * M[c * 4 + k]; mvp[c * 4 + row] = s; }
  for (let c = 0; c < 4; c++) mvp[c * 4 + 1] += lift * mvp[c * 4 + 3]; // slide the picture up by half the kept-clear strip
}
// the ray through a point of the view, in view coordinates
function rayAt(px, py) {
  const { eye, f, r, u } = basis();
  return { eye, dir: norm(add(add(f, r, ((px / cssW) * 2 - 1) * T * (cssW / cssH)), u, (1 - (py / cssH) * 2 - lift) * T)) };
}
const project = (p) => {
  const x = mvp[0] * p[0] + mvp[4] * p[1] + mvp[8] * p[2] + mvp[12], y = mvp[1] * p[0] + mvp[5] * p[1] + mvp[9] * p[2] + mvp[13], w = mvp[3] * p[0] + mvp[7] * p[1] + mvp[11] * p[2] + mvp[15];
  return w > 0 ? [((x / w) * 0.5 + 0.5) * cssW, (0.5 - (y / w) * 0.5) * cssH] : null;
};
function groundAt(px, py) {
  const { eye, dir } = rayAt(px, py);
  if (dir[1] > -1e-4) return null;
  const t = (cam.t[1] - eye[1]) / dir[1];
  return t > 0 && t < RADIUS * 60 ? add(eye, dir, t) : null;
}

// ---- name tags that follow the parts ----
const tags = FIG.parts.map((part, index) => {
  const el = document.createElement("div");
  el.className = "fk-tag";
  el.innerHTML = '<span class="fk-num">' + numberOf(index) + "</span> " + escapeHtml(part.name);
  tagLayer.appendChild(el);
  return { el, id: part.id, at: add(toView(part.anchor), [0, RADIUS * 0.012, 0]), w: 0, h: 0 };
});
function placeTags() {
  const taken = [], on = onParts();
  const order = tags.slice().sort((a, b) => on.includes(b.id) - on.includes(a.id));
  for (const tag of order) {
    const lit = on.includes(tag.id);
    const p = showTags || lit ? project(tag.at) : null;
    let ok = !!p && p[0] > 4 && p[0] < cssW - 4 && p[1] > 4 && p[1] < cssH - 4;
    if (ok) {
      if (!tag.w) (tag.w = tag.el.offsetWidth), (tag.h = tag.el.offsetHeight);
      const box = [p[0] - tag.w / 2 - 2, p[1] - tag.h - 8, p[0] + tag.w / 2 + 2, p[1] + 4];
      ok = !taken.some((t) => box[0] < t[2] && box[2] > t[0] && box[1] < t[3] && box[3] > t[1]);
      if (ok) { taken.push(box); tag.el.style.transform = "translate(" + p[0].toFixed(1) + "px," + p[1].toFixed(1) + "px) translate(-50%,-100%) translateY(-7px)"; }
    }
    tag.el.style.visibility = ok ? "visible" : "hidden";
    tag.el.toggleAttribute("data-on", lit);
    tag.el.toggleAttribute("data-dim", on.length > 0 && !lit);
  }
}

// ---- flow lines drawn over the figure (water, data, people ...) ----
const flowEls = FIG.flows.map((flow) => {
  const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
  g.setAttribute("class", "fk-flow");
  if (flow.color) g.style.setProperty("--fk-flow", flow.color);
  g.innerHTML = '<polyline class="fk-flow-under"/><polyline class="fk-flow-line"/><path class="fk-flow-head"/><text class="fk-flow-name"></text>';
  flowLayer.appendChild(g);
  const middle = (part) => toView([0, 1, 2].map((k) => (part.bb[0][k] + part.bb[1][k]) / 2));
  const points = flow.path.map((ref) => (ref.part ? middle(FIG.parts[partIndex.get(ref.part)]) : toView(ref.at)));
  return { flow, g, points };
});
function placeFlows() {
  flowLayer.setAttribute("viewBox", "0 0 " + cssW + " " + cssH);
  for (const item of flowEls) {
    const shown = flowsOn.has(item.flow.id), pts = shown ? item.points.map(project) : [];
    const ok = shown && pts.length > 1 && pts.every(Boolean);
    item.g.style.display = ok ? "" : "none";
    if (!ok) continue;
    const text = pts.map((p) => p[0].toFixed(1) + "," + p[1].toFixed(1)).join(" ");
    item.g.children[0].setAttribute("points", text);
    item.g.children[1].setAttribute("points", text);
    const a = pts[pts.length - 2], b = pts[pts.length - 1], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, ux = (b[0] - a[0]) / l, uy = (b[1] - a[1]) / l;
    item.g.children[2].setAttribute("d", "M" + b[0].toFixed(1) + " " + b[1].toFixed(1) + "L" + (b[0] - ux * 13 - uy * 6).toFixed(1) + " " + (b[1] - uy * 13 + ux * 6).toFixed(1) + "L" + (b[0] - ux * 13 + uy * 6).toFixed(1) + " " + (b[1] - uy * 13 - ux * 6).toFixed(1) + "Z");
    const label = item.g.children[3];
    label.textContent = item.flow.name;
    label.setAttribute("x", (pts[0][0] + 8).toFixed(1));
    label.setAttribute("y", (pts[0][1] - 10).toFixed(1));
  }
}

// ---- frame loop: only draws when something changed ----
function draw() {
  measure();
  matrices();
  scene.draw();
  placeTags();
  placeFlows();
  stage.dataset.cam = [cam.az / DEG, cam.el / DEG, cam.dist].map((n) => n.toFixed(1)).join(" ");
}
function measure() {
  cssW = Math.max(1, view.clientWidth); cssH = Math.max(1, view.clientHeight);
  lift = FIG.steps.length && scene.ok ? Math.min(0.45, (stepBar.offsetHeight + 14) / cssH) : 0;
}
let last = 0, started = false;
function frame(time) {
  const dt = Math.min(0.05, (time - last) / 1000 || 0.016);
  last = time;
  if (!started) { renderSteps(); measure(); Object.assign(cam, viewOf("3d")); started = true; dirty = true; }
  if (goal) {
    const k = reduced ? 1 : 1 - Math.exp(-dt * 9);
    cam.az += (goal.az - cam.az) * k; cam.el += (goal.el - cam.el) * k; cam.dist += (goal.dist - cam.dist) * k;
    for (let i = 0; i < 3; i++) cam.t[i] += (goal.t[i] - cam.t[i]) * k;
    if (Math.abs(goal.az - cam.az) < 1e-3 && Math.abs(goal.el - cam.el) < 1e-3 && Math.abs(goal.dist - cam.dist) < RADIUS * 4e-4 && Math.hypot(...sub(goal.t, cam.t)) < RADIUS * 2e-4) { Object.assign(cam, { az: goal.az, el: goal.el, dist: goal.dist, t: goal.t.slice() }); goal = null; }
    dirty = true;
  }
  if (dirty) { dirty = false; draw(); }
  requestAnimationFrame(frame);
}

// ---- pointer: drag turns and tilts, right-drag or Shift-drag slides, wheel and pinch zoom ----
const pointers = new Map();
let moved = 0, mode = "", pinch = null;
const local = (event) => { const box = canvas.getBoundingClientRect(); return [event.clientX - box.left, event.clientY - box.top]; };
const slide = (dx, dy) => { const { r, u } = basis(), s = (2 * cam.dist * T) / cssH; cam.t = add(add(cam.t, r, -dx * s), u, dy * s); };
function zoomAt(factor, px, py) {
  const before = px == null ? null : groundAt(px, py);
  cam.dist = cam.dist / factor;
  clampCam(cam);
  if (before) { matrices(); const after = groundAt(px, py); if (after) cam.t = add(cam.t, sub(before, after)); }
  jump();
}
if (scene.ok) {
  canvas.addEventListener("pointerdown", (event) => {
    canvas.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, local(event));
    moved = pointers.size > 1 ? 99 : 0;
    mode = pointers.size > 1 ? "pinch" : event.button === 2 || event.button === 1 || event.shiftKey || event.ctrlKey || event.metaKey ? "pan" : "orbit";
    if (pointers.size === 2) { const [a, b] = [...pointers.values()]; pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), ang: Math.atan2(b[1] - a[1], b[0] - a[0]), c: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] }; }
    stage.focus({ preventScroll: true });
  });
  canvas.addEventListener("pointermove", (event) => {
    const p = local(event), before = pointers.get(event.pointerId);
    if (!before) {
      if (event.pointerType === "mouse" && !onParts().length) { const id = scene.partAt(p[0], p[1]); if (id !== hovered) { hovered = id; refresh(false); } }
      return;
    }
    pointers.set(event.pointerId, p);
    const dx = p[0] - before[0], dy = p[1] - before[1];
    moved += Math.abs(dx) + Math.abs(dy);
    if (mode === "pinch" && pointers.size === 2 && pinch) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a[0] - b[0], a[1] - b[1]), ang = Math.atan2(b[1] - a[1], b[0] - a[0]), c = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      slide(c[0] - pinch.c[0], c[1] - pinch.c[1]);
      cam.az -= Math.atan2(Math.sin(ang - pinch.ang), Math.cos(ang - pinch.ang));
      if (pinch.d > 0 && d > 0) zoomAt(d / pinch.d, c[0], c[1]);
      pinch = { d, ang, c };
      jump();
    } else if (moved > 4) {
      if (mode === "pan") slide(dx, dy);
      else if (mode === "orbit") { cam.az -= dx * 0.006; cam.el += dy * 0.006; }
      canvas.style.cursor = "grabbing";
      jump();
    }
  });
  const lift = (event) => {
    const had = pointers.has(event.pointerId);
    pointers.delete(event.pointerId); pinch = null; canvas.style.cursor = "";
    if (had && event.type === "pointerup" && moved <= 4 && mode !== "pinch" && event.button === 0) { const p = local(event); pick(scene.partAt(p[0], p[1])); }
    if (!pointers.size) mode = "";
  };
  canvas.addEventListener("pointerup", lift);
  canvas.addEventListener("pointercancel", lift);
  canvas.addEventListener("pointerleave", () => { if (hovered) { hovered = ""; refresh(false); } });
  canvas.addEventListener("contextmenu", (event) => event.preventDefault());
  canvas.addEventListener("wheel", (event) => { event.preventDefault(); const p = local(event); zoomAt(Math.exp(-event.deltaY * (event.ctrlKey ? 0.012 : 0.0016) * (event.deltaMode === 1 ? 30 : 1)), p[0], p[1]); }, { passive: false });
  canvas.addEventListener("dblclick", (event) => { const p = local(event), id = scene.partAt(p[0], p[1]); if (id) pick(id, true); });
} else {
  stage.setAttribute("data-flat", "");
  plan.addEventListener("click", (event) => { const el = event.target.closest("[data-part]"); pick(el ? el.dataset.part : ""); });
}

// ---- finding a part from loose words ----
const STOP = new Set("show go to open highlight select pick find where is take me focus on the please a an of at and in for what whats tell about".split(" "));
const WEAK = new Set("room area part section unit zone piece".split(" "));
const tokens = (text) => String(text).toLowerCase().replace(/['.’]/g, "").replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean).map((t) => (/^\d+$/.test(t) ? String(+t) : t.length > 3 && t.endsWith("s") ? t.slice(0, -1) : t));
const weight = (t) => (WEAK.has(t) ? 0.25 : 1);
const partWords = FIG.parts.map((part) => [part.name, part.id, ...part.aliases].map(tokens).filter((list) => list.length));
function findPart(query) {
  const raw = String(query ?? "").trim();
  if (!raw) return "";
  if (partIndex.has(raw)) return raw;
  const number = raw.match(/^(?:part |number |no\.? ?|#)?0*(\d{1,3})$/i);
  if (number && FIG.parts[number[1] - 1]) return FIG.parts[number[1] - 1].id;
  const q = tokens(raw).filter((t) => !STOP.has(t));
  if (!q.length) return "";
  let best = "", score = 0;
  FIG.parts.forEach((part, index) => {
    for (const words of partWords[index]) {
      const joined = words.join("");
      if (q.join("") === joined || (q.length === 1 && words.filter((t) => !WEAK.has(t)).join("") === q[0])) { if (score < 2) (score = 2), (best = part.id); continue; }
      const union = new Set([...q, ...words]);
      let both = 0, all = 0;
      for (const t of union) { all += weight(t); if (q.includes(t) && words.includes(t)) both += weight(t); }
      const s = both / all;
      if (s > score) (score = s), (best = part.id);
    }
  });
  return score >= 0.34 ? best : "";
}

// ---- the control surface ----
const TOOLS = toolList(FIG);
const num = (value, fallback) => (value !== null && value !== "" && value !== undefined && Number.isFinite(Number(value)) ? Number(value) : fallback);
function state() {
  const c = now(), on = onParts();
  return {
    highlighted: picked ? describe(picked) : null,
    step: stepIndex >= 0 ? { number: stepIndex + 1, of: FIG.steps.length, title: FIG.steps[stepIndex].title, parts: on } : null,
    flows: [...flowsOn],
    camera: { rotate_deg: +(c.az / DEG).toFixed(1), tilt_deg: +(c.el / DEG).toFixed(1), distance: +c.dist.toFixed(2), target: { x: +c.t[0].toFixed(2), y: +c.t[2].toFixed(2), z: +c.t[1].toFixed(2) } },
    labels: showTags,
    view3d: scene.ok,
  };
}
function setLabels(visible) {
  showTags = !!visible;
  const button = $('[data-act="tags"]');
  if (button) button.setAttribute("aria-pressed", String(showTags));
  dirty = true;
}
function reset() {
  picked = ""; hovered = "";
  leaveSteps();
  refresh();
  fly(viewOf("3d"));
}
function call(name, args) {
  args = args && typeof args === "object" ? args : {};
  const done = (extra = {}) => ({ ok: true, ...extra, state: state() });
  const fail = (error) => ({ ok: false, error });
  const camera = (fn) => (scene.ok ? (fn(), done()) : fail("The 3D view is not available in this browser, so the camera cannot move. Highlighting still works."));
  switch (name) {
    case "list_parts": return { ok: true, parts: FIG.parts.map((part) => describe(part.id)) };
    case "highlight_part": {
      const id = findPart(args.part ?? args.id ?? args.name ?? "");
      if (!id) return fail("No part matches '" + (args.part ?? args.id ?? args.name ?? "") + "'. Part ids: " + FIG.parts.map((part) => part.id).join(", ") + ".");
      picked = id; hovered = "";
      refresh();
      if (args.fly !== false) focusOn([id]);
      return done({ part: describe(id) });
    }
    case "clear_highlight": picked = ""; leaveSteps(); refresh(); return done();
    case "next_part": stepPart(1); return done({ part: describe(picked) });
    case "previous_part": stepPart(-1); return done({ part: describe(picked) });
    case "set_view": { const key = String(args.view ?? "").toLowerCase(); if (!PRESET[key]) return fail("view must be one of: 3d, top, front, side."); return camera(() => fly(viewOf(key))); }
    case "rotate": return camera(() => fly({ az: now().az + num(args.degrees, 15) * DEG }));
    case "tilt": return camera(() => fly({ el: now().el + num(args.degrees, 8) * DEG }));
    case "zoom": { const factor = num(args.factor, 1.3); if (!(factor > 0)) return fail("factor must be above 0. 2 zooms in, 0.5 zooms out."); return camera(() => fly({ dist: now().dist / factor })); }
    case "pan": return camera(() => { const { r, u } = basis(now()); fly({ t: add(add(now().t, r, num(args.right, 0)), u, num(args.up, 0)) }); });
    case "set_camera": return camera(() => { const c = now(), t = args.target || {}; fly({ az: num(args.rotate_deg, c.az / DEG) * DEG, el: num(args.tilt_deg, c.el / DEG) * DEG, dist: num(args.distance, c.dist), t: [num(t.x, c.t[0]), num(t.z, c.t[1]), num(t.y, c.t[2])] }); });
    case "set_labels": setLabels(args.visible !== false && args.visible !== "false"); return done();
    case "reset": reset(); return done();
    case "get_state": return done();
    case "command": return command(args.text);
    case "list_steps": return { ok: true, steps: FIG.steps.map((step, i) => ({ number: i + 1, title: step.title, text: step.text, time: step.time || null, parts: step.parts, flows: step.flows })) };
    case "go_to_step": { if (!FIG.steps.length) return fail("This figure has no steps."); const n = Math.round(num(args.step ?? args.number, NaN)); if (!(n >= 1 && n <= FIG.steps.length)) return fail("step must be a number from 1 to " + FIG.steps.length + "."); goStep(n - 1); return done(); }
    case "next_step": { if (!FIG.steps.length) return fail("This figure has no steps."); if (stepIndex >= FIG.steps.length - 1) return fail("Already at the last step (" + FIG.steps.length + ")."); goStep(stepIndex + 1); return done(); }
    case "previous_step": { if (!FIG.steps.length) return fail("This figure has no steps."); if (stepIndex <= 0) return fail("Already at the first step."); goStep(stepIndex - 1); return done(); }
    case "show_flow": { const key = String(args.flow ?? "").toLowerCase(), flow = FIG.flows.find((f) => f.id === key || f.name.toLowerCase() === key); if (!flow) return fail("No flow matches '" + (args.flow ?? "") + "'. Flow ids: " + (FIG.flows.map((f) => f.id).join(", ") || "none") + "."); if (args.visible === false) flowsOn.delete(flow.id); else flowsOn.add(flow.id); dirty = true; return done(); }
    default: return fail("Unknown tool '" + name + "'. Tools: " + TOOLS.map((tool) => tool.name).join(", ") + ".");
  }
}
// plain language, no model needed
function command(text) {
  const raw = String(text ?? "").trim(), q = " " + tokens(raw).join(" ") + " ";
  const has = (...words) => words.some((word) => q.includes(" " + word + " "));
  const amount = (fallback) => num((raw.match(/(\d+(?:\.\d+)?)/) || [])[1], fallback);
  const say = (result, reply) => ({ ...result, reply: result.ok ? reply : result.error });
  if (!raw) return { ok: false, error: "Say or type a command.", reply: "Say or type a command." };
  if (has("reset", "home") || q.includes(" start over ")) return say(call("reset"), "Back to the starting view.");
  if (has("clear", "deselect", "unselect") || q.includes(" show all ") || q.includes(" show everything ") || q.includes(" whole ")) return say(call("clear_highlight"), "Showing the whole figure.");
  if (has("label", "name") && has("hide", "off", "no", "remove")) return say(call("set_labels", { visible: false }), "Labels hidden.");
  if (has("label") && has("show", "on")) return say(call("set_labels", { visible: true }), "Labels shown.");
  if (has("step")) {
    if (has("next")) { const r = call("next_step"); return say(r, r.ok ? r.state.step.title + ". " + FIG.steps[stepIndex].text : ""); }
    if (has("previou", "prev", "back", "last")) { const r = call("previous_step"); return say(r, r.ok ? r.state.step.title + ". " + FIG.steps[stepIndex].text : ""); }
    if (has("first", "start")) { const r = call("go_to_step", { step: 1 }); return say(r, r.ok ? r.state.step.title + ". " + FIG.steps[stepIndex].text : ""); }
    if (/\d/.test(raw)) { const r = call("go_to_step", { step: amount(1) }); return say(r, r.ok ? r.state.step.title + ". " + FIG.steps[stepIndex].text : ""); }
    if (has("list", "what", "which")) { const r = call("list_steps"); return { ...r, reply: r.ok ? r.steps.map((s) => s.number + ". " + s.title).join("  ") : r.error }; }
  }
  const viewWord = ["top", "plan", "overhead", "front", "side", "3d", "isometric"].find((word) => has(word));
  if (viewWord && (has("view") || tokens(raw).length === 1)) { const viewName = { plan: "top", overhead: "top", isometric: "3d" }[viewWord] || viewWord; return say(call("set_view", { view: viewName }), viewName === "3d" ? "3D view." : viewName[0].toUpperCase() + viewName.slice(1) + " view."); }
  if (has("zoom") && has("out", "away") || has("farther", "further")) return say(call("zoom", { factor: 1 / amount(1.5) }), "Zoomed out.");
  if (has("zoom", "closer")) return say(call("zoom", { factor: amount(1.5) }), "Zoomed in.");
  if (has("rotate", "turn", "spin", "orbit")) { const left = has("left", "anticlockwise", "counter"); return say(call("rotate", { degrees: (left ? -1 : 1) * amount(30) }), "Rotated " + (left ? "left." : "right.")); }
  if (has("tilt")) { const down = has("down", "lower", "level"); return say(call("tilt", { degrees: (down ? -1 : 1) * amount(15) }), "Tilted " + (down ? "down." : "up.")); }
  if (has("pan", "slide", "move")) { const by = amount(RADIUS * 0.2); return say(call("pan", { right: has("left") ? -by : has("right") ? by : 0, up: has("up") ? by : has("down") ? -by : 0 }), "Moved the view."); }
  if (has("next")) { const r = call(FIG.steps.length && stepIndex >= 0 ? "next_step" : "next_part"); return say(r, r.part ? r.part.name + "." : r.ok ? r.state.step.title + "." : ""); }
  if (has("previou", "prev", "back")) { const r = call(FIG.steps.length && stepIndex >= 0 ? "previous_step" : "previous_part"); return say(r, r.part ? r.part.name + "." : r.ok ? r.state.step.title + "." : ""); }
  if (has("list", "what", "which") && has("part", "room", "piece")) { const r = call("list_parts"); return { ...r, reply: r.parts.map((p) => p.name).join(", ") + "." }; }
  const flow = FIG.flows.find((f) => q.includes(" " + tokens(f.name).join(" ") + " ") || has(f.id));
  const flowCommand = () => { const hide = has("hide", "off", "remove"); return say(call("show_flow", { flow: flow.id, visible: !hide }), flow.name + (hide ? " hidden." : " shown.")); };
  if (flow && has("flow", "path", "line", "route")) return flowCommand(); // "show the water flow"
  const id = findPart(raw);
  if (!id && flow) return flowCommand();                                  // "show water", when no part is called that
  if (id) { const r = call("highlight_part", { part: id }); return say(r, r.part.name + (r.part.size ? ", " + r.part.size : "") + ". " + r.part.role); }
  return { ok: false, error: "I did not understand '" + raw + "'.", reply: "I did not understand that. Try 'show " + FIG.parts[0].name.toLowerCase() + "', 'top view' or 'zoom in'." };
}
window.figure = { tools: toOpenAI(TOOLS), toolsAnthropic: toAnthropic(TOOLS), call, command, parts: () => call("list_parts").parts, state };

// other windows can drive it with postMessage
window.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || data.type !== "figure.call") return;
  const result = call(data.name, data.args);
  if (event.source && event.source.postMessage) event.source.postMessage({ type: "figure.result", id: data.id ?? null, name: data.name, result }, "*");
});
// a link can open on a part, a view or a step: #part=pump&view=top&step=2
function fromHash() {
  const params = new URLSearchParams(location.hash.slice(1));
  if (params.get("view")) call("set_view", { view: params.get("view") });
  if (params.get("step")) call("go_to_step", { step: params.get("step") });
  if (params.get("part")) call("highlight_part", { part: params.get("part") });
}
window.addEventListener("hashchange", fromHash);
// when the page is served by "figure serve", the server relays tool calls from local agents
if (window.__FIGURE_BRIDGE__ && window.EventSource) {
  const source = new EventSource("/_figure/events");
  source.onmessage = (event) => {
    let job;
    try { job = JSON.parse(event.data); } catch (error) { return; }
    const result = call(job.name, job.args);
    fetch("/_figure/result", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: job.id, result }) }).catch(() => {});
  };
}

// ---- toolbar, keys, command box, microphone ----
const acts = {
  left: () => call("rotate", { degrees: -15 }), right: () => call("rotate", { degrees: 15 }),
  up: () => call("tilt", { degrees: 8 }), down: () => call("tilt", { degrees: -8 }),
  in: () => call("zoom", { factor: 1.3 }), out: () => call("zoom", { factor: 1 / 1.3 }),
  reset, tags: () => setLabels(!showTags),
};
for (const name of Object.keys(PRESET)) acts["view-" + name] = () => call("set_view", { view: name });
$(".fk-tools").addEventListener("click", (event) => { const b = event.target.closest("[data-act]"); if (b && acts[b.dataset.act]) acts[b.dataset.act](); });
stage.addEventListener("keydown", (event) => {
  if (event.target.closest(".fk-tools, .fk-ask, .fk-steps")) return;
  const key = event.key, done = () => event.preventDefault();
  if (event.shiftKey && key.startsWith("Arrow")) { const s = now().dist * 0.06; call("pan", { right: key === "ArrowLeft" ? -s : key === "ArrowRight" ? s : 0, up: key === "ArrowUp" ? s : key === "ArrowDown" ? -s : 0 }); done(); }
  else if (key === "ArrowLeft") { acts.left(); done(); } else if (key === "ArrowRight") { acts.right(); done(); }
  else if (key === "ArrowUp") { acts.up(); done(); } else if (key === "ArrowDown") { acts.down(); done(); }
  else if (key === "+" || key === "=") { acts.in(); done(); } else if (key === "-" || key === "_") { acts.out(); done(); }
  else if (key === "0") { reset(); done(); }
  else if (key === "n" || key === "N") { stepPart(1); done(); } else if (key === "p" || key === "P") { stepPart(-1); done(); }
  else if (key === "]" || key === ".") { goStep(stepIndex + 1); done(); } else if (key === "[" || key === ",") { goStep(stepIndex - 1); done(); }
  else if (key === "Escape") { picked = ""; leaveSteps(); refresh(); }
});
const askEl = $(".fk-ask");
{
  const input = $("input", askEl), replyEl = $("[data-reply]", askEl), mic = $("[data-mic]", askEl);
  const run = (text, spoken) => {
    const result = command(text);
    replyEl.textContent = result.reply;
    replyEl.toggleAttribute("data-bad", !result.ok);
    if (spoken && window.speechSynthesis) { speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance(result.reply)); }
  };
  askEl.addEventListener("submit", (event) => { event.preventDefault(); if (input.value.trim()) { run(input.value); input.select(); } });
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) mic.hidden = true;
  else {
    let listening = null;
    mic.addEventListener("click", () => {
      if (listening) return listening.stop();
      const rec = new Recognition();
      rec.lang = document.documentElement.lang || "en-US"; rec.interimResults = false; rec.maxAlternatives = 1;
      rec.onstart = () => { listening = rec; mic.setAttribute("aria-pressed", "true"); replyEl.removeAttribute("data-bad"); replyEl.textContent = "Listening…"; };
      rec.onresult = (event) => { const text = event.results[0][0].transcript; input.value = text; run(text, true); };
      rec.onerror = (event) => { replyEl.setAttribute("data-bad", ""); replyEl.textContent = event.error === "not-allowed" || event.error === "service-not-allowed" ? "The microphone is blocked here. Open the page in its own tab and allow the microphone, or type the command." : "I did not catch that (" + event.error + ")."; };
      rec.onend = () => { listening = null; mic.setAttribute("aria-pressed", "false"); if (replyEl.textContent === "Listening…") replyEl.textContent = ""; };
      try { rec.start(); } catch (error) { replyEl.setAttribute("data-bad", ""); replyEl.textContent = "The microphone could not start here."; }
    });
  }
}
const toolsEl = $("[data-tools-json]");
if (toolsEl) toolsEl.textContent = JSON.stringify(window.figure.tools, null, 1);

new ResizeObserver(() => { for (const tag of tags) tag.w = 0; dirty = true; }).observe(view);
refresh(false);
requestAnimationFrame((time) => { frame(time); fromHash(); });
