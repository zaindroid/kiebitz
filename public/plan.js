// Floor plan to 3D model, in four steps: pick a photo, mark the corners of the outer walls (a vision
// model suggests them), flatten the photo here in the browser, and let the server trace it into rooms.
import { $, el, api } from "./dom.js";
import { brand } from "./icons.js";
import { warp, flatSize, homography } from "/lib/plan.mjs";
import { mountTwin } from "./twin.js";
import { can, followCamera } from "./locate.js";

const visit = new URLSearchParams(location.search).get("visit") || "";
const stage = $("stage"), pen = stage.getContext("2d");
let photo = null, corners = [], first = [], labels = [], grabbed = -1;

// ---- the photo with its four corner dots ----
function draw() {
  if (!photo) return;
  pen.drawImage(photo, 0, 0, stage.width, stage.height);
  const pts = corners.map(([x, y]) => [x * stage.width, y * stage.height]);
  pen.lineWidth = 3; pen.strokeStyle = "#007f9c"; pen.fillStyle = "rgba(0,127,156,.12)";
  pen.beginPath(); pts.forEach(([x, y], i) => (i ? pen.lineTo(x, y) : pen.moveTo(x, y))); pen.closePath(); pen.fill(); pen.stroke();
  pts.forEach(([x, y], i) => {
    pen.beginPath(); pen.arc(x, y, 13, 0, Math.PI * 2); pen.fillStyle = "#007f9c"; pen.fill(); pen.lineWidth = 3; pen.strokeStyle = "#fff"; pen.stroke();
    pen.fillStyle = "#fff"; pen.font = "600 13px ui-monospace, monospace"; pen.textAlign = "center"; pen.textBaseline = "middle"; pen.fillText(String(i + 1), x, y);
  });
}
const at = (event) => { const r = stage.getBoundingClientRect(); return [(event.clientX - r.left) / r.width, (event.clientY - r.top) / r.height]; };
stage.addEventListener("pointerdown", (event) => {
  const [x, y] = at(event);
  let best = -1, gap = 0.08; // only a dot that is close is picked up
  corners.forEach(([cx, cy], i) => { const d = Math.hypot(cx - x, (cy - y) * stage.height / stage.width); if (d < gap) { gap = d; best = i; } });
  grabbed = best;
  if (best >= 0) { stage.setPointerCapture(event.pointerId); event.preventDefault(); }
});
stage.addEventListener("pointermove", (event) => { if (grabbed < 0) return; const [x, y] = at(event); corners[grabbed] = [Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y))]; draw(); });
for (const type of ["pointerup", "pointercancel"]) stage.addEventListener(type, () => { grabbed = -1; });

async function take(blob) {
  $("pick-note").textContent = "Looking for the corners…";
  try {
    const found = await api(`/api/visits/${encodeURIComponent(visit)}/plan/photo`, { method: "POST", body: blob, type: blob.type || "application/octet-stream" });
    const image = new Image();
    image.src = URL.createObjectURL(blob);
    await image.decode();
    photo = image; corners = found.corners; first = found.corners.map((c) => [...c]); labels = found.labels || [];
    stage.width = 900; stage.height = Math.round(900 * image.naturalHeight / image.naturalWidth);
    $("align").hidden = false;
    $("mark-note").textContent = found.guessed ? "The dots are a first guess. Drag each one onto a corner of the outer walls, 1 top left, then clockwise." : "Drag the four dots onto the corners of the outer walls, 1 top left, then clockwise.";
    $("pick-note").textContent = labels.length ? `Read on the plan: ${labels.map((l) => l.name).join(", ")}.` : "";
    draw();
    $("align").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (error) { $("pick-note").textContent = error.message; }
}

// ---- flatten, send, show ----
async function make() {
  if (!photo) return;
  $("make").disabled = true;
  $("make-note").textContent = "Flattening the photo…";
  try {
    const k = Math.min(1, 1600 / Math.max(photo.naturalWidth, photo.naturalHeight)), w = Math.round(photo.naturalWidth * k), h = Math.round(photo.naturalHeight * k);
    const full = new OffscreenCanvas(w, h), ctx = full.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(photo, 0, 0, w, h);
    const quad = corners.map(([x, y]) => [x * w, y * h]), size = flatSize(quad, 1200);
    const flat = warp(ctx.getImageData(0, 0, w, h), quad, size);
    const out = new OffscreenCanvas(flat.width, flat.height);
    out.getContext("2d").putImageData(new ImageData(flat.data, flat.width, flat.height), 0, 0);
    const blob = await out.convertToBlob({ type: "image/jpeg", quality: 0.9 });
    // the room names were read in the photo; move their points into the flat picture
    const toFlat = homography(quad, [[0, 0], [flat.width, 0], [flat.width, flat.height], [0, flat.height]]);
    const moved = labels.map((l) => { const [x, y] = toFlat(l.x * w, l.y * h); return { name: l.name, x: +(x / flat.width).toFixed(4), y: +(y / flat.height).toFixed(4) }; }).filter((l) => l.x >= 0 && l.x <= 1 && l.y >= 0 && l.y <= 1);
    $("make-note").textContent = "Sending the plan…";
    const made = await api(`/api/visits/${encodeURIComponent(visit)}/plan?width=${encodeURIComponent($("width").value)}&labels=${encodeURIComponent(JSON.stringify(moved))}`, { method: "POST", body: blob, type: "image/jpeg" });
    if (made.building) { await waitForModel(); return; }
    const d = made.doorways;
    const doors = !d ? "" : d.read ? ` ${d.fromWalls} doorways read from the plan, ${d.inWalls} of them open in the walls.` : ` Read from the traced walls: ${d.fromWalls} doorways.`;
    $("make-note").textContent = `${made.rooms.length} rooms: ${made.rooms.map((r) => `${r.name} (${r.size.replace("m2", "m²")})`).join(", ")}.${doors}`;
    await show();
  } catch (error) { $("make-note").textContent = error.message; }
  $("make").disabled = false;
}
// the model is built in the background: look every few seconds until it is there
async function waitForModel() {
  const started = Date.now();
  for (;;) {
    const minutes = Math.floor((Date.now() - started) / 60000);
    $("make-note").textContent = `Building the 3D model from the plan${minutes ? ` (${minutes} min so far)` : ""}. This takes a few minutes. You can leave this page: the model appears on the visit when it is done.`;
    await new Promise((done) => setTimeout(done, 4000));
    let plan;
    try { plan = await api(`/api/visits/${encodeURIComponent(visit)}/plan`); } catch { continue; }
    if (plan.has) { $("make-note").textContent = `The model is ready: ${plan.rooms.length} rooms.`; await show(); return; }
    if (plan.build?.state === "failed") { $("make-note").textContent = plan.build.error; return; }
    if (Date.now() - started > 15 * 60000) { $("make-note").textContent = "This is taking unusually long. Look again later on the visit."; return; }
  }
}
async function show() {
  const shown = await mountTwin($("twin"), visit, (id) => { location.href = `visit.html?visit=${encodeURIComponent(visit)}&item=${encodeURIComponent(id)}`; });
  if (shown) $("twin").scrollIntoView({ behavior: "smooth", block: "start" });
  names();
}

// ---- a 3D scan instead of a paper plan ----
async function takeScan(blob) {
  $("scan-note").textContent = "Reading the scan and looking for the rooms…";
  try {
    const made = await api(`/api/visits/${encodeURIComponent(visit)}/scan`, { method: "POST", body: blob, type: "application/octet-stream" });
    $("scan-note").textContent = `${made.rooms.length} rooms in a house of ${made.width} by ${made.depth} m, from ${made.points.toLocaleString("en-GB")} points: ${made.rooms.map((r) => `${r.name} (${r.size})`).join(", ")}.`;
    await show();
  } catch (error) { $("scan-note").textContent = error.message; }
}

// ---- walking the rooms with the camera: the corners of each floor are marked one by one ----
async function trace() {
  const rooms = [];
  let corners = [], session = null;
  const tell = () => { $("ar-note").textContent = `${rooms.length} ${rooms.length === 1 ? "room" : "rooms"} closed. This room: ${corners.length} ${corners.length === 1 ? "corner" : "corners"}.`; };
  const finish = async () => {
    session?.stop();
    $("ar").hidden = true;
    if (!rooms.length) { $("trace-note").textContent = "No room was closed."; return; }
    try {
      const made = await api(`/api/visits/${encodeURIComponent(visit)}/plan/trace`, { method: "POST", json: { rooms } });
      $("trace-note").textContent = `${made.rooms.length} rooms: ${made.rooms.map((r) => `${r.name} (${r.size})`).join(", ")}.`;
      await show();
    } catch (error) { $("trace-note").textContent = error.message; }
  };
  $("ar-corner").onclick = () => { const point = session?.floorPoint(); if (!point) { $("ar-note").textContent = "The floor is not found yet. Move the phone a little and aim at the floor."; return; } corners.push([point.x, point.y]); tell(); };
  $("ar-close").onclick = () => { if (corners.length < 3) { $("ar-note").textContent = "A room needs at least three corners."; return; } rooms.push({ name: $("ar-name").value.trim(), points: corners }); corners = []; $("ar-name").value = ""; tell(); };
  $("ar-done").onclick = finish;
  try {
    $("ar").hidden = false;
    session = await followCamera({ x: 0, y: 0, heading: 0 }, () => {}, { overlay: $("ar"), onEnd: () => { $("ar").hidden = true; } });
    tell();
  } catch (error) { $("ar").hidden = true; $("trace-note").textContent = error.message || "The camera could not be started."; }
}

// ---- room names ----
async function names() {
  let plan;
  try { plan = await api(`/api/visits/${encodeURIComponent(visit)}/plan`); } catch { return; }
  $("names").hidden = !plan.has;
  if (!plan.has) return;
  $("name-list").replaceChildren(...plan.rooms.map((room) => {
    const input = el("input", { type: "text", maxlength: "40", value: room.name, "aria-label": `Name of ${room.name}` }), pins = plan.pins.filter((p) => p.room === room.id).length;
    const note = el("span", { class: "mono", text: room.size.replace("m2", "m²") + (pins ? ` · ${pins} ${pins === 1 ? "pin" : "pins"}` : "") });
    return el("form", { class: "room", onsubmit: async (event) => {
      event.preventDefault();
      try { await api(`/api/visits/${encodeURIComponent(visit)}/plan/room`, { method: "POST", json: { id: room.id, name: input.value } }); note.textContent = "Saved."; await mountTwin($("twin"), visit, (id) => { location.href = `index.html?visit=${encodeURIComponent(visit)}&item=${encodeURIComponent(id)}`; }); }
      catch (error) { note.textContent = error.message; }
    } }, el("div", { class: "room-top" }, input, el("i", { class: "dot big ok" })), el("div", { class: "room-foot" }, note, el("button", { class: "link quiet", type: "submit", text: "Save" })));
  }));
}

$("file").addEventListener("change", () => { if ($("file").files[0]) take($("file").files[0]); });
$("sample").addEventListener("click", async () => { try { take(await (await fetch("/api/samples/plan.jpg")).blob()); } catch { $("pick-note").textContent = "The sample plan could not be loaded."; } });
$("make").addEventListener("click", make);
$("scan-file").addEventListener("change", () => { if ($("scan-file").files[0]) takeScan($("scan-file").files[0]); });
$("scan-sample").addEventListener("click", async () => { try { takeScan(await (await fetch("/api/samples/scan.obj")).blob()); } catch { $("scan-note").textContent = "The sample scan could not be loaded."; } });
$("trace-start").addEventListener("click", trace);
// the three ways to make the plan; walking the rooms only on a phone whose browser can track with its camera
function mode(name) {
  for (const tab of document.querySelectorAll(".modes button")) tab.setAttribute("aria-selected", String(tab.dataset.mode === name));
  for (const step of document.querySelectorAll("[data-for]")) step.hidden = step.dataset.for !== name || (step.id === "align" && !photo);
}
for (const tab of document.querySelectorAll(".modes button")) tab.addEventListener("click", () => mode(tab.dataset.mode));
can.camera().then((ok) => { $("mode-walk").disabled = !ok; if (!ok) $("mode-walk").title = "This browser cannot track with its camera."; });
$("reset").addEventListener("click", () => { corners = first.map((c) => [...c]); draw(); });
$("mark").append(brand(32));
$("back").href = `visit.html?visit=${encodeURIComponent(visit)}&tab=site`;
(async () => {
  try { const { visits } = await api("/api/visits"); $("name").textContent = visits.find((v) => v.id === visit)?.name || "Unknown visit"; } catch { /* the name is only a label */ }
  show();
  // a photo of the plan that is already there, for example sent by the customer on WhatsApp, is loaded straight away
  try {
    const plan = await api(`/api/visits/${encodeURIComponent(visit)}/plan`);
    if (!plan.has && plan.photo) { await take(await (await fetch(`/api/visits/${encodeURIComponent(visit)}/files/${encodeURIComponent(plan.photo)}`)).blob()); $("pick-note").textContent = `This plan was already sent for the visit. ${$("pick-note").textContent}`; }
  } catch { /* the page still works without it */ }
})();
