// The installer's view, for a phone: the verdict on top, then only what is still open, each with one action.
// It keeps working with the network off: what is open is worked out on the phone, and photos and lines
// wait in a queue until they can be sent.
import { $, el, plural } from "./dom.js";
import { openThings, answerLine, verdictSpeech, withLocal } from "./open.js";
import { record, play, stopPlaying } from "./audio.js";
import { net, call, abilities } from "./providers.js";
import { queue, saved, drain } from "./queue.js";
import { visibility } from "/lib/checklist.mjs";
import { mountWhere } from "./where.js";

let data = null, events = null, waiting = [], flushing = false, where = null;
const local = new Map(); // thing id -> what happened to it on this screen: {note, preview, busy, done}
const visitId = () => $("visit").value;
const fileUrl = (file) => `/api/visits/${encodeURIComponent(data.id)}/files/${encodeURIComponent(file)}`;
const mark = (id, patch) => { local.set(id, { ...(local.get(id) || {}), ...patch }); };
const mine = () => waiting.filter((e) => data && e.visit === data.id);
const toolNote = (text) => { const node = $("tool-note"); if (node) node.textContent = text || ""; };

// ---- sending, or keeping for later ----
/** A line of conversation. Sent now if there is a connection, otherwise queued. Returns true when it was sent. */
async function submitLine(line, thing = null, pick = null) {
  try { await abilities.decide.online(data.id, line); return true; }
  catch (error) {
    if (!error.offline) throw error;
    await queue.add({ visit: data.id, kind: "text", thing: thing?.id || null, label: thing?.label || null, pick, ...line });
    await loadWaiting();
    if (!thing) suggest(line);
    return false;
  }
}
// Offline, a sentence can still be matched to the open questions by the model built into the browser.
// That is only shown as a hint: the sentence is in the queue and the server decides later.
async function suggest(line) {
  const things = openThings(data.template, shownResult());
  for (const { thing, part } of await abilities.decide.offline(line, things)) mark(thing.id, { note: `Probably ${part.text}. Checked when the connection is back.` });
  draw();
}
async function flush() {
  if (flushing || !net.online) return;
  flushing = true;
  try {
    const out = await drain(await queue.all(), (entry) => (entry.kind === "photo"
      ? abilities.read.online(entry.visit, entry.blob, entry.slot)
      : abilities.decide.online(entry.visit, { text: entry.text, speaker: entry.speaker, origin: entry.origin })), (key) => queue.remove(key));
    if (out.sent || out.dropped) for (const state of local.values()) if (state.waiting) Object.assign(state, { waiting: false, busy: true, note: "Sent. Working it out…" });
    await loadWaiting();
    if (out.sent) refresh().catch(() => {});
  } finally { flushing = false; }
}
async function loadWaiting() { waiting = await queue.all().catch(() => []); drawNet(); draw(); }

// ---- actions ----
async function say(thing, answer, value = null) {
  mark(thing.id, { busy: true, note: "Working it out…" });
  draw();
  try {
    const sent = await submitLine({ text: answerLine(thing, answer), speaker: "Installer", origin: "typed" }, thing, { value, label: answer });
    if (!sent) { mark(thing.id, { busy: false, note: "" }); draw(); }
  } catch (error) { mark(thing.id, { busy: false, note: error.message }); draw(); }
}

async function sendPhoto(thing, file) {
  if (!file) return;
  const old = local.get(thing.id)?.preview;
  if (old) URL.revokeObjectURL(old);
  mark(thing.id, { busy: true, waiting: false, rejected: false, note: "Checking the photo…", preview: URL.createObjectURL(file), file: null, done: false });
  draw();
  try {
    const sent = await abilities.read.online(data.id, file, thing.id);
    mark(thing.id, { file: sent.file });
    settle();
  } catch (error) {
    if (!error.offline) { mark(thing.id, { busy: false, note: error.message }); draw(); return; }
    await queue.add({ visit: data.id, kind: "photo", thing: thing.id, label: thing.label, slot: thing.id, blob: file });
    mark(thing.id, { busy: false, waiting: true, note: "Kept on this phone. It is checked when the connection is back." });
    await loadWaiting();
  }
}

async function sign(thing, canvas, name) {
  mark(thing.id, { busy: true, note: "Saving…" });
  const blob = await new Promise((done) => canvas.toBlob(done, "image/png"));
  try {
    await call(`/api/visits/${encodeURIComponent(data.id)}/signature/${encodeURIComponent(thing.id)}${name ? `?name=${encodeURIComponent(name)}` : ""}`, { method: "POST", body: blob, type: "image/png" });
    mark(thing.id, { busy: false, done: true, note: "Signed." });
  } catch (error) { mark(thing.id, { busy: false, note: error.offline ? "A signature needs a connection. Please sign again when you are back online." : error.message }); }
  draw();
}

// After an update: say on each touched card what the check found.
function settle() {
  for (const [id, state] of local) {
    const slot = data.result.slots?.[id], task = data.result.tasks?.[id];
    if (slot && state.file) {
      const photo = slot.photos.find((p) => p.file === state.file);
      if (photo) mark(id, { busy: false, done: photo.usable, rejected: !photo.usable, note: photo.usable ? "Good. The photo is in." : photo.reason });
    } else if (slot && state.busy && !state.file && slot.photos.length) { // a queued photo that has now been checked
      const photo = slot.photos.at(-1);
      mark(id, { busy: false, done: photo.usable, rejected: !photo.usable, note: photo.usable ? "Good. The photo is in." : photo.reason });
    } else if (task && state.busy && task.state === "filled") mark(id, { busy: false, done: true, note: `Noted: ${task.valueLabel}` });
  }
}

// ---- voice ----
async function addSpoken(text, speaker = "Installer") {
  const sent = await submitLine({ text, speaker, origin: "spoken" });
  if (!sent) toolNote(`Kept for later: ${text}`);
}
function talkButton() {
  let recording = null;
  const button = el("button", { class: "btn act talk", type: "button", text: "Hold to talk" });
  const start = async (event) => {
    event.preventDefault();
    if (recording || !data) return;
    try {
      // with a connection the recording goes to the server; without one the browser listens on the device, if it can
      if (net.online) recording = record().then((r) => ({ stop: async () => abilities.listen.online(await r.stop()) }));
      else if (await abilities.listen.offlineReady()) recording = Promise.resolve(abilities.listen.offline());
      else { toolNote("No connection, and this phone cannot listen on its own. Type it instead."); return; }
      await recording;
      button.dataset.on = "1"; button.textContent = "Listening… let go when done"; toolNote("");
    } catch { recording = null; toolNote("The microphone could not be used. Type it instead."); }
  };
  const stop = async () => {
    if (!recording) return;
    const active = recording; recording = null;
    button.dataset.on = ""; button.textContent = "Hold to talk";
    try {
      toolNote("Writing down what you said…");
      const heard = await (await active).stop();
      if (!heard.text) { toolNote("Nothing was heard. Try again."); return; }
      toolNote(`Heard: ${heard.text}`);
      await addSpoken(heard.text);
    } catch (error) { toolNote(error.offline ? "The connection dropped. Please say it again, or type it." : error.message); }
  };
  button.addEventListener("pointerdown", start);
  for (const type of ["pointerup", "pointercancel", "pointerleave"]) button.addEventListener(type, stop);
  button.addEventListener("keydown", (event) => { if ((event.key === " " || event.key === "Enter") && !event.repeat) start(event); });
  button.addEventListener("keyup", (event) => { if (event.key === " " || event.key === "Enter") stop(); });
  button.addEventListener("contextmenu", (event) => event.preventDefault());
  return button;
}
async function sayWhatIsMissing() {
  if (!data) return;
  const text = verdictSpeech(shownResult());
  stopPlaying();
  toolNote(text);
  $("tool-note").dataset.spoken = "";
  try { $("tool-note").dataset.spoken = await abilities.speak.online(text); }
  catch (error) {
    if (!error.offline) { toolNote(error.message); return; }
    try { $("tool-note").dataset.spoken = await abilities.speak.offline(text); } catch (again) { toolNote(`${text} (${again.message})`); }
  }
}
async function playSample(lines) {
  try {
    for (const [i, line] of lines.entries()) {
      toolNote(`Sample ${i + 1} of ${lines.length}: ${line.speaker} is speaking…`);
      const sound = await (await fetch(`/api/samples/${encodeURIComponent(line.file)}`)).blob();
      const [heard] = await Promise.all([abilities.listen.online(sound, "audio/ogg"), play(sound)]);
      if (heard.text) await addSpoken(heard.text, line.speaker);
    }
    toolNote("The sample conversation is in.");
  } catch (error) { toolNote(error.offline ? "The sample needs a connection." : error.message); }
}
async function drawTools() {
  const sample = await call("/api/samples").catch(() => ({ lines: [] }));
  const input = el("input", { type: "text", maxlength: "2000", placeholder: "Type what was said", autocomplete: "off", "aria-label": "What was said", id: "say-text" });
  $("tools").replaceChildren(
    navigator.mediaDevices?.getUserMedia && window.MediaRecorder ? talkButton() : null,
    el("button", { class: "btn ghost act", type: "button", id: "missing", onclick: sayWhatIsMissing, text: "What is missing" }),
    sample.lines?.length ? el("button", { class: "btn ghost act", type: "button", onclick: () => playSample(sample.lines), text: "Play sample" }) : null,
    el("form", { class: "type wide", id: "say", onsubmit: async (event) => {
      event.preventDefault();
      const text = input.value.trim();
      if (!text || !data) return;
      input.value = "";
      try { toolNote((await submitLine({ text, speaker: "Installer", origin: "typed" })) ? "Added. Working it out…" : `Kept for later: ${text}`); } catch (error) { toolNote(error.message); }
    } }, input, el("button", { class: "btn act", type: "submit", text: "Add" })),
    el("div", { class: "note", id: "tool-note", "aria-live": "polite" }));
}

// ---- the connection ----
function drawNet() {
  const bar = $("net"), n = waiting.length;
  bar.hidden = net.online && !n;
  bar.dataset.state = net.online ? "sending" : "offline";
  bar.textContent = net.online ? `Sending ${n}…` : `Offline, ${n} waiting`;
  $("offline").textContent = net.forced ? "Go back online" : "Work offline";
  $("new").disabled = !net.online;
}
function watchConnection() {
  // the server was not reachable although the phone says it is online: look again every few seconds
  setInterval(async () => {
    if (net.online || net.forced || !navigator.onLine) return;
    try { if ((await fetch("/api/health", { cache: "no-store" })).ok) net.reached(true); } catch { /* still away */ }
  }, 4000);
  net.onChange(() => { drawNet(); if (net.online) { flush(); if (data) { listen(data.id); refresh().catch(() => {}); } } });
}

// ---- cards ----
function photoCard(thing, state) {
  const input = el("input", { type: "file", accept: "image/*", capture: "environment", class: "file", onchange: () => sendPhoto(thing, input.files[0]) });
  const shown = state.preview || (thing.slot?.photos.at(-1) ? fileUrl(thing.slot.photos.at(-1).file) : null);
  return [
    shown ? el("div", { class: `shot${state.rejected || (!state.preview && thing.slot?.state === "rejected") ? " bad" : state.done ? " good" : ""}` }, el("img", { src: shown, alt: thing.label }),
      state.note ? el("div", { class: "over", text: state.note }) : thing.slot?.state === "rejected" ? el("div", { class: "over", text: thing.slot.reason }) : null) : null,
    state.done ? null : el("label", { class: "btn act" }, shown ? "Retake" : "Take photo", input),
  ];
}
function choiceCard(thing, state) {
  const options = thing.yesNo ? [["Yes", "yes"], ["No", "no"]] : thing.item.parts.map((p) => [p.text, p.id]);
  return el("div", { class: "chips" }, options.map(([text, value]) => el("button", { class: "chip", type: "button", disabled: state.busy, onclick: () => say(thing, text, value), text })));
}
function textCard(thing, state) {
  const input = el("input", { type: "text", maxlength: "300", placeholder: "Type it", autocomplete: "off", "aria-label": thing.label });
  return el("form", { class: "type", onsubmit: (event) => { event.preventDefault(); const value = input.value.trim(); if (value) say(thing, value); } }, input, el("button", { class: "btn act", type: "submit", disabled: state.busy, text: "Add" }));
}
function signCard(thing, state) {
  if (thing.signature?.state !== "ready") return null;
  const canvas = el("canvas", { class: "pad", width: "600", height: "200", "aria-label": "Sign here" });
  const pen = canvas.getContext("2d");
  let drawing = false, used = false;
  const at = (e) => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) * canvas.width / r.width, (e.clientY - r.top) * canvas.height / r.height]; };
  pen.lineWidth = 3; pen.lineCap = "round"; pen.lineJoin = "round"; pen.strokeStyle = "#16181d";
  canvas.addEventListener("pointerdown", (e) => { drawing = true; used = true; canvas.setPointerCapture(e.pointerId); pen.beginPath(); pen.moveTo(...at(e)); e.preventDefault(); });
  canvas.addEventListener("pointermove", (e) => { if (drawing) { pen.lineTo(...at(e)); pen.stroke(); } });
  for (const type of ["pointerup", "pointercancel"]) canvas.addEventListener(type, () => { drawing = false; });
  const name = thing.item.signingPersonType === "Other" ? el("input", { type: "text", maxlength: "80", placeholder: "Name of the person signing", autocomplete: "off" }) : null;
  return [canvas, name, el("div", { class: "row" },
    el("button", { class: "btn ghost", type: "button", onclick: () => { pen.clearRect(0, 0, canvas.width, canvas.height); used = false; }, text: "Clear" }),
    el("button", { class: "btn act", type: "button", disabled: state.busy, onclick: () => { if (used) sign(thing, canvas, name?.value.trim()); }, text: "Save signature" }))];
}
const WHO = { User: "Installer", Customer: "Customer", Other: "Another person" };
function card(thing) {
  const state = local.get(thing.id) || {};
  const body = state.done && thing.kind !== "photo" ? null : thing.kind === "photo" ? photoCard(thing, state) : thing.kind === "choice" ? choiceCard(thing, state) : thing.kind === "text" ? textCard(thing, state) : signCard(thing, state);
  return el("article", { class: `card ${thing.kind}${state.done ? " done" : ""}${state.waiting ? " waiting" : ""}`, "data-thing": thing.id },
    el("h3", { text: thing.kind === "sign" ? `${thing.label} (${WHO[thing.item.signingPersonType] || "person"})` : thing.label }),
    el("div", { class: `why${state.rejected ? " bad" : ""}`, text: (thing.kind !== "photo" && state.note) || (state.done ? "" : thing.why) }),
    body);
}

// ---- the screen ----
/** The result, with what is still waiting on this phone counted as answered. Plain code, no network. */
const shownResult = () => withLocal(data.template, data.result, mine(), visibility);

function draw() {
  if (!data) return;
  const result = shownResult(), things = openThings(data.template, result), v = result.verdict;
  const known = new Set(things.map((t) => t.id));
  // a card that was just dealt with stays on the screen, marked as done, until the visit is opened again
  const kept = [...local].filter(([id, s]) => s.done && !known.has(id) && s.thing).map(([, s]) => ({ ...s.thing }));
  for (const t of things) mark(t.id, { thing: t });
  const required = things.filter((t) => t.required && t.kind !== "sign"), optional = things.filter((t) => !t.required && t.kind !== "sign"), signs = things.filter((t) => t.kind === "sign");

  const box = $("verdict");
  box.replaceChildren(el("h2", { text: v.ready ? "Nothing would bring you back." : `${plural(v.blockers.length, "thing", "things")} would bring you back.` }),
    el("div", { class: "sub", text: [plural(required.filter((t) => t.kind !== "photo").length, "answer", "answers"), plural(required.filter((t) => t.kind === "photo").length, "photo", "photos"), plural(signs.length, "signature", "signatures")].join(", ") + " open." }),
    ...(v.conflicts || []).map((c) => el("div", { class: "sub clash", text: `${c.label}: ${c.text || `said ${c.said}, the photo shows ${c.shown}`}.` })),
    data.stale ? el("div", { class: "sub", text: "As of the last time this phone was online." }) : "");
  box.dataset.state = v.ready ? "ready" : "blocked";

  const group = (list) => {
    const out = [];
    let last = null;
    for (const t of list) { if (t.segment !== last) out.push(el("h2", { class: "part", text: t.segment })); last = t.segment; out.push(card(t)); }
    return out;
  };
  const queued = mine();
  $("open").replaceChildren(
    queued.length ? el("section", { class: "queued" }, el("h2", { class: "part", text: "Waiting to be sent" }),
      queued.map((e) => el("div", { class: "wait", text: e.kind === "photo" ? `Photo: ${e.label}` : e.text }))) : "",
    ...group([...required, ...kept]),
    signs.length ? el("section", { class: "more" }, el("h2", { class: "part", text: "Signatures" }), signs.map(card)) : "",
    optional.length ? el("details", { class: "more" }, el("summary", { text: `${optional.length} more, not required` }), group(optional)) : "",
    !things.length && !kept.length ? el("p", { class: "calm", text: "Everything is in." }) : "");
  $("full").href = `index.html?visit=${encodeURIComponent(data.id)}`;
}

async function refresh() {
  const id = visitId();
  if (!id) return;
  let next;
  try { next = await call(`/api/visits/${encodeURIComponent(id)}`); saved.putVisit(next); }
  catch (error) {
    if (!error.offline) throw error;
    next = (data && data.id === id ? data : await saved.getVisit(id)) || null; // the last result this phone saw
    if (!next) throw new Error("This visit has not been opened on this phone yet, and there is no connection.");
    next = { ...next, stale: true };
  }
  if (visitId() !== id || (data && data.id === id && next.version < data.version)) return;
  data = next;
  settle();
  draw();
}

function listen(id) {
  if (events) events.close();
  events = new EventSource(`/api/visits/${encodeURIComponent(id)}/events`);
  events.addEventListener("result", () => { refresh().catch(() => {}); where?.refresh(); });
  events.addEventListener("position", (message) => where?.onPosition(JSON.parse(message.data)));
}

async function open(id) {
  data = null; local.clear();
  $("verdict").replaceChildren(el("h2", { text: "Reading the visit…" })); $("verdict").dataset.state = "";
  $("open").replaceChildren();
  history.replaceState(null, "", `?visit=${encodeURIComponent(id)}`);
  try { await refresh(); } catch (error) { $("verdict").replaceChildren(el("h2", { text: "This visit could not be read." }), el("div", { class: "sub", text: error.message })); return; }
  listen(id);
  where?.stop();
  where = await mountWhere($("where"), id); // the map, when this visit has a floor plan or a scan
}

(async () => {
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
  const select = $("visit");
  let visits;
  try { ({ visits } = await call("/api/visits")); saved.putList(visits); } catch { visits = (await saved.getList()) || []; }
  select.replaceChildren(...visits.map((v) => el("option", { value: v.id, text: v.name })));
  select.addEventListener("change", () => open(select.value));
  $("new").addEventListener("click", async () => {
    try {
      const visit = await call("/api/visits", { method: "POST", json: { name: `Visit ${new Date().toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}` } });
      select.append(el("option", { value: visit.id, text: visit.name }));
      select.value = visit.id;
      saved.putList([...select.options].map((o) => ({ id: o.value, name: o.textContent }))); // so the new visit is there offline too
      open(visit.id);
    } catch (error) { toolNote(error.offline ? "A new visit needs a connection." : error.message); }
  });
  $("offline").addEventListener("click", () => net.force(!net.forced));
  watchConnection();
  drawTools();
  await loadWaiting();
  const wanted = new URLSearchParams(location.search).get("visit");
  if (visits.length) { select.value = visits.some((v) => v.id === wanted) ? wanted : visits.at(-1).id; await open(select.value); }
  else $("verdict").replaceChildren(el("h2", { text: "No visits on this phone yet." }), el("div", { class: "sub", text: "Open the page once with a connection." }));
  flush();
})();
