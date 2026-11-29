// The installer's view, for a phone: one thing at a time. A button to talk, and one card with the next
// thing that is open and its one action. Everything else is folded away under "Show everything".
// It keeps working with the network off: what is open is worked out on the phone, and photos and lines
// wait in a queue until they can be sent.
import { $, el, plural, clean } from "./dom.js";
import { icon, brand } from "./icons.js";
import { openThings, answerLine, verdictSpeech, withLocal } from "./open.js";
import { record, play, stopPlaying } from "./audio.js";
import { net, call, abilities } from "./providers.js";
import { queue, saved, drain } from "./queue.js";
import { visibility } from "/lib/checklist.mjs";
import { mountWhere } from "./where.js";

let data = null, events = null, waiting = [], flushing = false, where = null, position = null;
const skipped = new Set(); // what the installer put aside for now on this screen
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
function drawMic() {
  const box = $("mic"), able = !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
  let recording = null;
  const word = el("b", { text: "READY" }), label = el("div", { class: "mic-say", text: able ? "Hold and talk. The checklist fills itself." : "This phone has no microphone here. Type it instead." });
  const button = el("button", { class: "orb", type: "button", "aria-label": "Hold to talk", disabled: !able }, icon("mic", 24));
  const show = (on, text) => { button.dataset.on = box.dataset.on = on ? "1" : ""; word.textContent = on ? "LIVE" : "READY"; label.textContent = text; };
  const start = async (event) => {
    event.preventDefault();
    if (recording || !data) return;
    try {
      // with a connection the recording goes to the server; without one the browser listens on the device, if it can
      if (net.online) recording = record().then((r) => ({ stop: async () => abilities.listen.online(await r.stop()) }));
      else if (await abilities.listen.offlineReady()) recording = Promise.resolve(abilities.listen.offline());
      else { toolNote("No connection, and this phone cannot listen on its own. Type it instead."); return; }
      await recording;
      show(true, "Listening… let go when done"); toolNote("");
    } catch { recording = null; toolNote("The microphone could not be used. Type it instead."); }
  };
  const stop = async () => {
    if (!recording) return;
    const active = recording; recording = null;
    show(false, "Hold and talk. The checklist fills itself.");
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
  word.hidden = true;
  box.replaceChildren(button, label, word);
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
// A photo taken without choosing a slot first: the server works out where it belongs.
async function sendLoose(file) {
  if (!file || !data) return;
  toolNote("Checking the photo…");
  try { await abilities.read.online(data.id, file, null); toolNote("The photo is in. Working out where it belongs…"); }
  catch (error) {
    if (!error.offline) { toolNote(error.message); return; }
    await queue.add({ visit: data.id, kind: "photo", thing: null, label: "Photo", slot: null, blob: file });
    toolNote("Kept on this phone. It is checked when the connection is back.");
    await loadWaiting();
  }
}
async function drawDock() {
  const sample = await call("/api/samples").catch(() => ({ lines: [] }));
  const snap = el("input", { type: "file", accept: "image/*", capture: "environment", class: "file", "aria-label": "Take a photo", onchange: () => { sendLoose(snap.files[0]); snap.value = ""; } });
  $("dock").replaceChildren(
    el("button", { class: "main", type: "button", id: "missing", onclick: sayWhatIsMissing }, icon("wave"), "Missing"),
    el("label", null, icon("camera"), "Snap", snap),
    sample.lines?.length ? el("button", { type: "button", onclick: () => playSample(sample.lines) }, icon("play"), "Sample")
      : el("button", { type: "button", onclick: () => $("say-text").focus() }, icon("pen"), "Note"),
    el("a", { id: "scan", href: data ? `plan.html?visit=${encodeURIComponent(data.id)}` : "plan.html" }, icon("cube"), "Scan"));
}

// ---- the connection ----
function drawNet() {
  const bar = $("net"), n = waiting.length;
  bar.hidden = net.online && !n;
  bar.dataset.state = net.online ? "sending" : "offline";
  bar.replaceChildren(el("i", { class: "dot" }), net.online ? `${n} to sync` : n ? `Offline, ${n} waiting` : "Offline");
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
function photoTile(thing, state) {
  const input = el("input", { type: "file", accept: "image/*", capture: "environment", class: "file", onchange: () => sendPhoto(thing, input.files[0]) });
  const last = thing.slot?.photos.at(-1), shown = state.preview || (last ? fileUrl(last.file) : null);
  const bad = state.rejected || (!state.preview && thing.slot?.state === "rejected");
  const [dot, word] = state.done ? ["ok", "In"] : state.busy ? ["pick", "Checking"] : state.waiting ? ["warn", "Waiting"] : bad ? ["miss", "Retake"] : ["warn", thing.required ? "Needed" : "Optional"];
  return el("label", { class: `tile${bad ? " bad" : state.done ? " good" : ""}${state.waiting ? " waiting" : ""}`, "data-thing": thing.id },
    el("div", { class: "pic" }, shown ? el("img", { src: shown, alt: thing.label }) : icon("camera", 28), el("span", { class: "pill" }, el("i", { class: `dot ${dot}` }), word)),
    el("div", { class: "name" }, el("span", { text: thing.label }), icon(shown ? "camera" : "plus", 18)),
    el("div", { class: "said", text: state.note || (bad ? thing.slot?.reason : "") || "" }),
    state.done ? null : el("span", { class: "btn act take" }, icon("camera"), shown ? "Take it again" : "Take photo"),
    state.done ? null : input);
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
  if (thing.kind === "photo") return photoTile(thing, state);
  const title = thing.kind === "sign" ? `${thing.label} (${WHO[thing.item.signingPersonType] || "person"})` : thing.label;
  // a signature that cannot be given yet is only a locked row
  if (thing.kind === "sign" && thing.signature?.state !== "ready" && !state.done) return el("article", { class: "card lock", "data-thing": thing.id, title: thing.why }, el("h3", { text: title }), el("span", { class: "pill" }, icon("lock", 12), "Locked"));
  const body = state.done ? null : thing.kind === "choice" ? choiceCard(thing, state) : thing.kind === "text" ? textCard(thing, state) : signCard(thing, state);
  const [dot, word] = state.done ? ["ok", "Done"] : state.busy ? ["pick", "Checking"] : thing.kind === "sign" ? ["pick", "Ready"] : thing.task?.state === "unclear" ? ["warn", "Unclear"] : thing.required ? ["miss", "Open"] : ["", "Optional"];
  return el("article", { class: `card ${thing.kind}${state.done ? " done" : ""}${state.waiting ? " waiting" : ""}`, "data-thing": thing.id },
    el("div", { class: "card-head" }, el("h3", { text: title }), el("span", { class: "pill" }, el("i", { class: `dot ${dot}` }), word)),
    el("div", { class: `why${state.rejected ? " bad" : ""}`, text: state.note || (state.done ? "" : thing.why) }),
    body);
}

// A conflict between what was said and what a photo shows: both values side by side, and one tap takes the photo's.
async function confirmShown(c, name, value) {
  const key = `clash:${c.id}`;
  mark(key, { busy: true, note: "Working it out…" });
  draw();
  try { if (!(await submitLine({ text: `${name}: ${value}.`, speaker: "Installer", origin: "typed" }))) mark(key, { busy: false, note: "Kept on this phone until the connection is back." }); }
  catch (error) { mark(key, { busy: false, note: error.message }); }
  draw();
}
function clashCard(c) {
  const name = clean(c.label).replace(/\s*\(.*\)$/, ""), state = local.get(`clash:${c.id}`) || {};
  const photos = c.photos?.length ? c.photos : c.shown ? [{ shown: c.shown, file: c.file }] : [];
  const among = c.kind === "photos"; // two photos that disagree with each other: nothing was said to compare with
  const boxes = [...(among ? [] : [["Said", c.said, false]]), ...photos.map((p, i) => [photos.length > 1 ? `Photo ${i + 1}` : "Photo", p.shown, true])];
  const pick = !among && photos.length === 1 ? photos[0].shown : null;
  return el("article", { class: "clash-card" },
    el("header", null, el("h2", { text: `${name}: conflict` }), el("span", { class: "pill" }, el("i", { class: "dot miss" }), "Conflict")),
    el("div", { class: "versus" }, boxes.map(([word, value, shown]) => el("div", { class: shown ? "shown" : "" }, el("span", { text: word }), el("b", { text: String(value ?? "") })))),
    state.note || !pick ? el("div", { class: "note", text: state.note || `${c.text || "The photos do not agree"}. Take the photo again, or say which one is right.` }) : null,
    pick ? el("button", { class: "btn dark", type: "button", disabled: state.busy, onclick: () => confirmShown(c, name, pick), text: `Confirm ${pick}` }) : null);
}

// ---- the screen ----
/** The result, with what is still waiting on this phone counted as answered. Plain code, no network. */
const shownResult = () => withLocal(data.template, data.result, mine(), visibility);

const short = (label) => clean(label).split(": ").pop();
/** What is in already: [id, label, value] for each filled answer and each photo slot that has its photo. */
function captured(result) {
  const rows = [];
  for (const t of Object.values(result.tasks || {})) if (!t.hidden && t.state === "filled") rows.push([t.id, short(t.label), String(t.valueLabel ?? t.value ?? "")]);
  for (const s of Object.values(result.slots || {})) if (!s.hidden && s.state === "filled") rows.push([s.id, short(s.label), "Photo"]);
  return rows;
}
// The line under the title: the room and the heading when the phone knows them, else how much is open.
function drawPlace() {
  const here = position && !position.cleared ? [position.roomName || "Outside the rooms", position.heading_deg != null ? `${Math.round(position.heading_deg)}°` : null].filter(Boolean).join(" · ") : "";
  $("place").textContent = here;
}
function drawStrip(result) {
  const shots = Object.values(result.slots || {}).filter((s) => !s.hidden && s.state === "filled").map((slot) => ({ slot, photo: slot.photos.filter((p) => p.usable).at(-1) })).filter((x) => x.photo).slice(-6);
  $("strip").replaceChildren(...shots.map(({ slot, photo }) => el("a", { href: fileUrl(photo.file), target: "_blank", rel: "noopener", title: clean(slot.label) },
    el("img", { src: fileUrl(photo.file), alt: clean(slot.label), loading: "lazy" }), el("span", { class: "tick" }, icon("check", 12)),
    el("span", { class: "tag", text: String((photo.read && Object.values(photo.read.values || {}).find(Boolean)) || short(slot.label)) }))));
}

// The one card on the screen: a conflict first, then the next required answer, photo or signature.
function drawNext(conflicts, things) {
  const steps = [...conflicts.map((c) => ({ id: `clash:${c.id}:${c.kind || "said"}`, clash: c })), ...things.map((t) => ({ id: t.id, thing: t }))];
  const left = steps.filter((step) => !skipped.has(step.id)), step = left[0], box = $("next");
  if (!step) {
    box.replaceChildren(el("div", { class: "next-done" }, icon("check", 28)),
      el("h2", { text: steps.length ? `You skipped ${plural(steps.length, "thing", "things")}.` : "Everything is in." }),
      steps.length ? el("button", { class: "btn act wide", type: "button", onclick: () => { skipped.clear(); draw(); }, text: "Go through them again" }) : el("p", { class: "note", text: "Nothing would bring you back." }));
    return;
  }
  const kind = step.clash ? "Two values do not match" : step.thing.kind === "photo" ? "Take this photo" : step.thing.kind === "sign" ? "Sign here" : "Ask this";
  box.replaceChildren(
    el("div", { class: "next-head" }, el("span", { class: "label", text: kind }), el("span", { class: "mono", text: `${left.length} left` })),
    step.clash ? clashCard(step.clash) : card(step.thing),
    el("button", { class: "btn ghost act wide", type: "button", onclick: () => { skipped.add(step.id); draw(); }, text: "Skip for now" }));
}

function draw() {
  if (!data) return;
  const result = shownResult(), things = openThings(data.template, result), v = result.verdict;
  const known = new Set(things.map((t) => t.id));
  // a card that was just dealt with stays on the screen, marked as done, until the visit is opened again
  const kept = [...local].filter(([id, s]) => s.done && !known.has(id) && s.thing).map(([, s]) => ({ ...s.thing }));
  for (const t of things) mark(t.id, { thing: t });
  const required = things.filter((t) => t.required && t.kind !== "sign"), optional = things.filter((t) => !t.required && t.kind !== "sign"), signs = things.filter((t) => t.kind === "sign");
  const shots = required.filter((t) => t.kind === "photo"), asks = required.filter((t) => t.kind !== "photo"), done = captured(result);

  const box = $("verdict");
  box.replaceChildren(el("h2", { text: v.ready ? "Nothing would bring you back." : `${plural(v.blockers.length, "thing", "things")} would bring you back.` }),
    el("div", { class: "sub", text: [plural(asks.length, "answer", "answers"), plural(shots.length, "photo", "photos"), plural(signs.length, "signature", "signatures")].join(", ") + " open." }),
    data.stale ? el("div", { class: "sub", text: "As of the last time this phone was online." }) : "");
  box.dataset.state = v.ready ? "ready" : "blocked";
  $("clashes").replaceChildren(...(v.conflicts || []).map(clashCard));
  $("bar").style.width = `${Math.round(100 * done.length / Math.max(1, done.length + things.length))}%`;
  $("title").textContent = $("visit").selectedOptions[0]?.textContent || "Visit";
  $("more-word").textContent = "Show everything";
  drawNext(v.conflicts || [], [...asks, ...shots, ...signs.filter((t) => t.signature?.state === "ready")]);
  drawStrip(result);
  drawPlace();

  const group = (list) => {
    const out = [];
    let last = null, grid = null;
    for (const t of list) {
      if (t.segment !== last) { out.push(el("h2", { class: "part", text: t.segment })); grid = null; }
      last = t.segment;
      if (t.kind === "photo") { if (!grid) out.push((grid = el("div", { class: "tiles" }))); grid.append(card(t)); }
      else { grid = null; out.push(card(t)); }
    }
    return out;
  };
  const queued = mine(), keptShots = kept.filter((t) => t.kind === "photo");
  $("open").replaceChildren(
    queued.length ? el("section", { class: "queued" }, el("h2", { class: "part", text: "Waiting to be sent" }),
      queued.map((e) => el("div", { class: "wait", text: e.kind === "photo" ? `Photo: ${e.label}` : e.text }))) : "",
    shots.length || keptShots.length ? el("section", null, el("h2", { class: "part" }, "Photo tasks", el("span", { class: "mono", text: `${shots.length} open` })),
      el("div", { class: "tiles" }, [...shots, ...keptShots].map(card))) : "",
    ...group([...asks, ...kept.filter((t) => t.kind !== "photo")]),
    signs.length ? el("section", { class: "more" }, el("h2", { class: "part", text: "Signatures" }), signs.map(card)) : "",
    optional.length ? el("details", { class: "more" }, el("summary", { text: `${optional.length} more, not required` }), group(optional)) : "",
    !things.length && !kept.length ? el("p", { class: "calm", text: "Everything is in." }) : "",
    done.length ? el("details", { class: "more" }, el("summary", { text: `Captured: ${done.length}` }),
      el("div", { class: "rows" }, done.map(([id, label, value]) => el("a", { href: `index.html?visit=${encodeURIComponent(data.id)}&item=${encodeURIComponent(id)}` },
        el("span", { text: label }), el("span", { class: "val" }, el("span", { text: value }), el("span", { class: "tick" }, icon("check", 12))))))) : "");
  $("full").href = `index.html?visit=${encodeURIComponent(data.id)}`;
  const scan = $("scan");
  if (scan) scan.href = `plan.html?visit=${encodeURIComponent(data.id)}`;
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
  events.addEventListener("position", (message) => { position = JSON.parse(message.data); where?.onPosition(position); drawPlace(); });
}

async function open(id) {
  data = null; position = null; local.clear(); skipped.clear();
  $("next").replaceChildren(el("h2", { text: "Reading the visit…" }));
  $("clashes").replaceChildren(); $("strip").replaceChildren();
  $("verdict").replaceChildren(el("h2", { text: "Reading the visit…" })); $("verdict").dataset.state = "";
  $("open").replaceChildren();
  history.replaceState(null, "", `?visit=${encodeURIComponent(id)}`);
  try { await refresh(); } catch (error) { $("verdict").replaceChildren(el("h2", { text: "This visit could not be read." }), el("div", { class: "sub", text: error.message })); return; }
  listen(id);
  where?.stop();
  where = await mountWhere($("where"), id); // the map, when this visit has a floor plan or a scan
  position = where?.plan.position?.last || null;
  drawPlace();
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
  $("mark").append(brand(32));
  $("say-send").append(icon("up", 18));
  $("say").addEventListener("submit", async (event) => {
    event.preventDefault();
    const input = $("say-text"), text = input.value.trim();
    if (!text || !data) return;
    input.value = "";
    try { toolNote((await submitLine({ text, speaker: "Installer", origin: "typed" })) ? "Added. Working it out…" : `Kept for later: ${text}`); } catch (error) { toolNote(error.message); }
  });
  watchConnection();
  drawMic();
  drawDock();
  await loadWaiting();
  const wanted = new URLSearchParams(location.search).get("visit");
  if (visits.length) { select.value = visits.some((v) => v.id === wanted) ? wanted : visits.at(-1).id; await open(select.value); }
  else $("verdict").replaceChildren(el("h2", { text: "No visits on this phone yet." }), el("div", { class: "sub", text: "Open the page once with a connection." }));
  flush();
})();
