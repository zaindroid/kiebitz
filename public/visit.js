// The installer's view, for a phone, as the four steps of a visit:
//   Talk     the conversation is listened to; what was heard is ticked on top, what is missing is listed below
//   Add      what talking did not give: one thing at a time, photos taken on the spot, a WhatsApp chat
//   On site  the model of the house, where you are in it, and what is open closest to you
//   Finish   the verdict and the signatures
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
import { mountTwin } from "./twin.js";
import { headingBetween } from "./pose.js";
import { reasonText, alertText } from "./map.js";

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
// Listening to the conversation: one tap, and the phone records in short stretches. Each stretch is written
// down and added to the conversation while the next one is already being recorded, so the checklist
// fills as people talk.
const STRETCH_MS = 9000;
let listening = null;
function drawMic() {
  const box = $("mic"), able = !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
  const label = el("div", { class: "mic-say" }), sub = el("div", { class: "mic-sub" });
  const button = el("button", { class: "orb", type: "button", "aria-label": "Start or stop listening", disabled: !able }, icon("mic", 28));
  const show = () => {
    const on = !!listening;
    button.dataset.on = box.dataset.on = on ? "1" : "";
    label.textContent = on ? "Listening…" : able ? "Tap, then talk to the customer" : "This phone has no microphone here";
    sub.textContent = on ? "Tap again to stop. The checklist fills as you talk." : able ? "What is said fills the checklist by itself." : "Type what was said on the Add step.";
  };
  const takeDown = async (recording) => {
    try {
      const heard = await abilities.listen.online(await recording.stop());
      if (heard.text) { toolNote(`Heard: ${heard.text}`); await addSpoken(heard.text, "Conversation"); }
    } catch (error) { toolNote(error.offline ? "No connection: this part was not written down." : error.message); }
  };
  const run = async (mine) => {
    while (listening === mine) {
      let recording;
      try { recording = await record(); } catch { toolNote("The microphone could not be used."); listening = null; break; }
      await new Promise((done) => { mine.wake = done; setTimeout(done, STRETCH_MS); });
      takeDown(recording); // not waited for: the next stretch starts at once
    }
    show();
  };
  button.addEventListener("click", () => {
    if (!data) return;
    if (listening) { const was = listening; listening = null; was.wake?.(); show(); return; }
    if (!net.online) { toolNote("Listening needs a connection. Type what was said on the Add step."); return; }
    listening = {};
    toolNote("");
    show();
    run(listening);
  });
  show();
  box.replaceChildren(button, el("div", null, label, sub));
}
async function speakOut(text) {
  stopPlaying();
  toolNote(text);
  try { await abilities.speak.online(text); }
  catch (error) {
    if (!error.offline) { toolNote(error.message); return; }
    try { await abilities.speak.offline(text); } catch (again) { toolNote(`${text} (${again.message})`); }
  }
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
// An exported WhatsApp chat (the text file or the zip with its photos) as one more source.
async function addChat(file) {
  if (!file || !data) return;
  toolNote("Reading the chat…");
  try { await call(`/api/visits/${encodeURIComponent(data.id)}/chat`, { method: "POST", body: file, type: file.type || "application/octet-stream" }); toolNote("The chat is in. Working it out…"); }
  catch (error) { toolNote(error.offline ? "A chat needs a connection." : error.message); }
}
async function drawDock() {
  const sample = await call("/api/samples").catch(() => ({ lines: [] }));
  const snap = el("input", { type: "file", accept: "image/*", capture: "environment", class: "file", "aria-label": "Take any photo", onchange: () => { sendLoose(snap.files[0]); snap.value = ""; } });
  const chat = el("input", { type: "file", accept: ".txt,.zip,text/plain,application/zip", class: "file", "aria-label": "Add a WhatsApp chat export", onchange: () => { addChat(chat.files[0]); chat.value = ""; } });
  $("dock").replaceChildren(...[
    el("label", { class: "main" }, icon("camera"), "Take a photo", snap),
    el("label", null, icon("chat"), "Import a chat", chat),
    el("button", { type: "button", id: "missing", onclick: sayWhatIsMissing }, icon("wave"), "Hear what's left"),
    sample.lines?.length ? el("button", { type: "button", onclick: () => playSample(sample.lines) }, icon("play"), "Demo talk") : null,
  ].filter(Boolean));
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
// Where an answer came from: the booking website, WhatsApp before the visit, or the visit itself.
const SOURCES = { booking: "Booking", whatsapp: "WhatsApp", site: "On site" };
const sourceOf = (evidence) => (evidence?.origin === "booking" ? "booking" : evidence?.message || /^whatsapp/.test(evidence?.origin || "") ? "whatsapp" : "site");
function captured(result) {
  const rows = [];
  for (const t of Object.values(result.tasks || {})) if (!t.hidden && t.state === "filled") rows.push([t.id, short(t.label), String(t.valueLabel ?? t.value ?? ""), sourceOf(t.evidence?.[0])]);
  for (const s of Object.values(result.slots || {})) if (!s.hidden && s.state === "filled") rows.push([s.id, short(s.label), "Photo", sourceOf(s.photos.filter((p) => p.usable).at(-1))]);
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
  if (focus && !steps.some((step) => step.id === focus)) focus = null; // the thing that was picked is done
  const left = steps.filter((step) => !skipped.has(step.id) || step.id === focus).sort((a, b) => (b.id === focus) - (a.id === focus));
  const step = left[0], box = $("next");
  badges.add = left.length;
  if (!step) {
    box.replaceChildren(el("div", { class: "next-done" }, icon("check", 28)),
      el("h2", { text: steps.length ? `You skipped ${plural(steps.length, "thing", "things")}.` : "Nothing more to add." }),
      steps.length ? el("button", { class: "btn act wide", type: "button", onclick: () => { skipped.clear(); draw(); }, text: "Go through them again" }) : el("p", { class: "note", text: "Everything the checklist needs is in." }));
    return;
  }
  const kind = step.clash ? "Two values do not match" : step.thing.kind === "photo" ? "Take this photo" : step.thing.kind === "sign" ? "Sign here" : "Ask this";
  box.replaceChildren(
    el("div", { class: "next-head" }, el("span", { class: "label", text: kind }), el("span", { class: "mono", text: `${left.length} left` })),
    step.clash ? clashCard(step.clash) : card(step.thing),
    el("button", { class: "btn ghost act wide", type: "button", onclick: () => { skipped.add(step.id); if (focus === step.id) focus = null; draw(); }, text: "Skip for now" }));
}

// ---- the four steps of a visit: talk, add, on site, finish ----
const TABS = [["talk", "Talk", "mic"], ["add", "Add", "camera"], ["site", "On site", "cube"], ["done", "Finish", "check"]];
const badges = {}, order = new Map(); // order: thing id -> when it was first seen as captured, 0 for what was there on opening
let tab = "talk", focus = null, twinFor = null, seen = 0, opened = false;
function drawTabs() {
  $("tabs").replaceChildren(...TABS.map(([id, word, glyph]) => el("button", { type: "button", "aria-current": id === tab ? "step" : null, onclick: () => go(id) },
    icon(glyph, 22), word, badges[id] ? el("b", { text: String(badges[id]) }) : null)));
}
function go(name) {
  tab = name;
  for (const [id] of TABS) $(`s-${id}`).hidden = id !== name;
  drawTabs();
  scrollTo(0, 0);
  if (name === "site") showSite();
}
/** Opens the Add step with this thing as the one card. */
function pick(id) { focus = id; skipped.delete(id); go("add"); draw(); }

// On site: the model of the house, the map with the pin of where you are, and what is open closest to you.
async function showSite() {
  if (!data) return;
  where?.map.redraw();
  drawGuide();
  if (twinFor === data.id) return;
  twinFor = data.id;
  await mountTwin($("twin"), data.id, pick).catch(() => false);
}
const sideOf = (bearing, heading) => { const turn = ((bearing - heading + 540) % 360) - 180; return Math.abs(turn) <= 35 ? "ahead of you" : Math.abs(turn) >= 145 ? "behind you" : turn > 0 ? "to your right" : "to your left"; };
function drawGuide() {
  const box = $("guide"), plan = where?.plan;
  $("scan").href = data ? `plan.html?visit=${encodeURIComponent(data.id)}` : "plan.html";
  $("scan").textContent = plan ? "Scan again or change the plan" : "Scan the house or add a plan";
  if (!data) return;
  if (!plan) {
    box.replaceChildren(el("h2", { text: "No model of the house yet." }),
      el("p", { class: "note", text: "Take a photo of a paper plan, load a 3D scan, or walk the rooms with the camera. The model then shows where everything on the checklist is, and where you are." }));
    return;
  }
  const open = new Set(openThings(data.template, shownResult()).map((t) => t.id)), pins = (plan.pins || []).filter((p) => open.has(p.id));
  const here = position && !position.cleared ? position : null;
  if (!here) {
    box.replaceChildren(el("h2", { text: "Where are you standing?" }),
      el("p", { class: "note", text: `Tap that spot on the map below.${pins.length ? ` Then you see which of the ${plural(pins.length, "open thing", "open things")} is closest.` : ""}` }));
    return;
  }
  const near = pins.map((p) => ({ p, far: Math.hypot(p.x - here.x, p.y - here.y) })).sort((a, b) => a.far - b.far)[0];
  const room = here.roomName ? `You are in: ${here.roomName}` : "You are outside the rooms on the plan";
  const way = near ? `${near.p.label}: ${near.far < 1.5 ? "right here" : `${Math.round(near.far)} m ${here.heading_deg != null ? sideOf(headingBetween(here, near.p), here.heading_deg) : "away"}`}.` : "Nothing on the model is open any more.";
  const danger = alertText(here), why = reasonText(here);
  box.replaceChildren(...[
    el("span", { class: "label", text: "Guide" }), el("h2", { text: room }),
    danger ? el("div", { class: "risk", role: "alert", text: danger }) : null,
    el("p", { class: "way", text: near ? `Next: ${way}` : way }),
    why ? el("p", { class: "note", text: why }) : null,
    el("div", { class: "row" },
      near ? el("button", { class: "btn act", type: "button", onclick: () => pick(near.p.id), text: "Do it now" }) : null,
      el("button", { class: "btn ghost act", type: "button", onclick: () => speakOut(`${room}. ${near ? "Next: " : ""}${way}${danger ? " " + danger : ""}`), text: "Say it" })),
  ].filter(Boolean));
}

// ---- what came in over WhatsApp: a notice when it arrives, and a list where a photo can be marked as not right ----
const UNFIT = ["Wrong thing in the photo", "Too dark or blurry", "Not all of it is visible"];
let noticeTimer = 0;
function showNotice(n) {
  const what = n.kind === "plan" ? "the floor plan. Open On site to make the model from it" : n.kind === "photo"
    ? (n.fits ? (n.usable === false ? `a photo for "${n.fits}" that cannot be used: ${n.reason || "not clear enough"}` : `a photo that fits "${n.fits}"`) : "a photo that fits nothing on the checklist")
    : n.noted?.length ? `${n.kind === "voice" ? "a voice message" : "a message"} that filled ${n.noted.join(", ")}` : `"${n.text}" (it answers nothing that is open)`;
  const box = $("toast");
  box.dataset.state = n.kind === "photo" && (!n.fits || n.usable === false) ? "warn" : "ok";
  box.replaceChildren(icon("chat", 18), el("span", { class: "grow", text: `WhatsApp from ${n.sender || "the customer"}: ${what}.` }),
    el("button", { class: "link", type: "button", onclick: () => { box.hidden = true; go("add"); $("inbox").scrollIntoView({ behavior: "smooth", block: "start" }); }, text: "View" }));
  box.hidden = false;
  navigator.vibrate?.(80);
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { box.hidden = true; }, 12000);
}
async function markUnfit(file, reason) {
  const key = `wa:${file}`;
  mark(key, { busy: true, asking: false, note: "Telling the customer…" });
  draw();
  try {
    const out = await call(`/api/visits/${encodeURIComponent(data.id)}/files/${encodeURIComponent(file)}/unfit`, { method: "POST", json: { reason } });
    mark(key, { busy: false, note: out.told ? "The customer was asked on WhatsApp to send it again." : "Marked as not right. No WhatsApp message could be sent." });
  } catch (error) { mark(key, { busy: false, note: error.offline ? "This needs a connection." : error.message }); }
  draw();
}
function drawInbox(result) {
  const photos = [...Object.values(result.slots || {}).flatMap((slot) => slot.photos.filter((p) => p.origin === "whatsapp").map((p) => ({ ...p, fits: short(slot.label) }))),
    ...(result.loosePhotos || []).filter((p) => p.origin === "whatsapp").map((p) => ({ ...p, fits: null }))];
  const texts = (data.transcript?.segments || []).filter((s) => s.message).slice(-5).reverse();
  const box = $("inbox");
  box.hidden = !photos.length && !texts.length;
  if (box.hidden) return;
  box.replaceChildren(el("h2", { class: "part" }, el("span", { text: "From WhatsApp" }), el("span", { class: "mono", text: String(photos.length + texts.length) })),
    ...photos.map((p) => {
      const state = local.get(`wa:${p.file}`) || {};
      const [dot, word] = p.marked ? ["miss", "Marked not right"] : !p.usable ? ["miss", "Cannot be used"] : p.fits ? ["ok", "Fits"] : ["warn", "Fits nothing"];
      return el("article", { class: "card ask wa" },
        el("a", { class: "pic", href: fileUrl(p.file), target: "_blank", rel: "noopener" }, el("img", { src: fileUrl(p.file), alt: p.fits || "Photo from WhatsApp", loading: "lazy" })),
        el("div", { class: "mid" }, el("h2", { text: p.fits || "Not on the checklist" }), el("span", { class: "pill" }, el("i", { class: `dot ${dot}` }), word),
          el("div", { class: "why", text: state.note || (!p.usable ? p.reason : "") || "" }),
          state.asking ? el("div", { class: "chips" }, UNFIT.map((reason) => el("button", { class: "chip", type: "button", onclick: () => markUnfit(p.file, reason), text: reason }))) : null,
          !p.marked && !state.asking && !state.busy ? el("button", { class: "btn ghost small", type: "button", onclick: () => { mark(`wa:${p.file}`, { asking: true }); draw(); }, text: "Not right, ask again" }) : null));
    }),
    texts.length ? el("div", { class: "rows" }, texts.map((s) => el("div", null, el("span", { class: "what" }, icon("chat", 16)), el("span", { class: "grow", text: `${s.speaker}: ${s.text}` })))) : "");
}

function draw() {
  if (!data) return;
  const result = shownResult(), things = openThings(data.template, result), v = result.verdict;
  const known = new Set(things.map((t) => t.id));
  // a card that was just dealt with stays on the screen, marked as done, until the visit is opened again
  const kept = [...local].filter(([id, s]) => s.done && !known.has(id) && s.thing).map(([, s]) => ({ ...s.thing }));
  for (const t of things) mark(t.id, { thing: t });
  const required = things.filter((t) => t.required && t.kind !== "sign"), optional = things.filter((t) => !t.required && t.kind !== "sign"), signs = things.filter((t) => t.kind === "sign");
  const shots = required.filter((t) => t.kind === "photo"), asks = required.filter((t) => t.kind !== "photo"), done = captured(result), ready = signs.filter((t) => t.signature?.state === "ready");

  $("bar").style.width = `${Math.round(100 * done.length / Math.max(1, done.length + things.length))}%`;
  $("title").textContent = $("visit").selectedOptions[0]?.textContent || "Visit";

  // 1. Talk: what was heard, newest on top, and under it what is still missing
  const fresh = new Set();
  for (const [id] of done) if (!order.has(id)) { order.set(id, opened ? ++seen : 0); if (opened) fresh.add(id); }
  const rows = [...done].sort((a, b) => order.get(b[0]) - order.get(a[0]));
  const lacking = [...(v.conflicts || []).map((c) => ({ id: `clash:${c.id}:${c.kind || "said"}`, glyph: "close", label: `${clean(c.label).replace(/\s*\(.*\)$/, "")}: two values do not match`, bad: true })),
    ...asks.map((t) => ({ id: t.id, glyph: "chat", label: t.label, note: t.task?.state === "unclear" ? "unclear" : "" })), ...shots.map((t) => ({ id: t.id, glyph: "camera", label: t.label, note: "photo" }))];
  const gotRow = ([id, label, value, source]) => el("div", { class: fresh.has(id) ? "flash" : "" }, el("span", { class: "tick" }, icon("check", 12)),
    el("span", { class: "grow" }, el("span", { class: "said-what", text: label }), el("span", { class: "said-value", text: value })), el("span", { class: `src ${source}`, text: SOURCES[source] }));
  // where it all came from: before the visit (booking, WhatsApp) and on site
  const from = (source) => done.filter((row) => row[3] === source).length;
  $("sources").hidden = !done.length; // three zeros say nothing
  $("sources").replaceChildren(...["booking", "whatsapp", "site"].map((source) => el("div", { class: source }, el("b", { text: String(from(source)) }), el("span", { text: SOURCES[source] }))));
  $("before").textContent = !done.length ? ""
    : from("booking") + from("whatsapp") ? `${from("booking") + from("whatsapp")} of ${done.length + lacking.length} came in before the visit. ${lacking.length ? `${lacking.length} still to get here.` : "Nothing is left to get."}`
      : `${lacking.length ? `${lacking.length} still to get.` : "Nothing is left to get."}`;
  $("got-count").textContent = String(done.length);
  $("got").replaceChildren(...(rows.length ? [...rows.slice(0, 8).map(gotRow), rows.length > 8 ? el("details", null, el("summary", { text: `Show all ${rows.length}` }), rows.slice(8).map(gotRow)) : ""]
    : [el("div", { class: "empty", text: "Nothing yet. Tap the microphone and start talking." })]));
  $("missing-count").textContent = String(lacking.length);
  const missingRow = (m) => el("button", { type: "button", class: m.bad ? "bad" : "", onclick: () => pick(m.id) },
    el("span", { class: "cross" }, icon("close", 12)), el("span", { class: "grow", text: m.label }), el("span", { class: "val" }, el("span", { text: m.note || (m.glyph === "camera" ? "photo" : "") }), icon("chevron", 16)));
  $("missing").replaceChildren(...(lacking.length ? [...lacking.slice(0, 6).map(missingRow), lacking.length > 6 ? el("details", null, el("summary", { text: `Show all ${lacking.length}` }), lacking.slice(6).map(missingRow)) : ""]
    : [el("div", { class: "empty ok", text: "Nothing is missing." })]));

  // 2. Add: one thing at a time
  drawNext(v.conflicts || [], [...asks, ...shots, ...ready]);
  drawStrip(result);
  drawInbox(result);

  // 4. Finish: the verdict, the signatures, and the rest
  const box = $("verdict");
  box.replaceChildren(el("h2", { text: v.ready ? "Nothing would bring you back." : `${plural(v.blockers.length, "thing", "things")} would bring you back.` }),
    el("div", { class: "sub", text: `Still to get: ${plural(asks.length, "answer", "answers")} and ${plural(shots.length, "photo", "photo" + "s")}.${signs.length ? ` Then ${plural(signs.length, "signature", "signatures")}.` : ""}` }),
    data.stale ? el("div", { class: "sub", text: "As of the last time this phone was online." }) : "");
  box.dataset.state = v.ready ? "ready" : "blocked";
  $("clashes").replaceChildren(...(v.conflicts || []).map(clashCard));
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
  const queued = mine();
  $("open").replaceChildren(
    queued.length ? el("section", { class: "queued" }, el("h2", { class: "part", text: "Waiting to be sent" }),
      queued.map((e) => el("div", { class: "wait", text: e.kind === "photo" ? `Photo: ${e.label}` : e.text }))) : "",
    v.ready ? "" : el("button", { class: "btn act wide", type: "button", onclick: () => go("add"), text: `Get the ${plural(asks.length + shots.length, "missing thing", "missing things")}` }),
    ready.length || kept.some((t) => t.kind === "sign") ? el("section", null, el("h2", { class: "part", text: "Ready to sign" }), [...ready, ...kept.filter((t) => t.kind === "sign")].map(card)) : "",
    signs.length > ready.length ? el("div", { class: "card lock" }, el("h3", { text: `${plural(signs.length - ready.length, "signature", "signatures")} open up when everything before them is in.` }), el("span", { class: "pill" }, icon("lock", 12), "Later")) : "",
    optional.length ? el("details", { class: "more" }, el("summary", { text: `Optional extras (${optional.length})` }), group(optional)) : "");
  $("full").href = `index.html?visit=${encodeURIComponent(data.id)}`;
  badges.done = ready.length;
  drawTabs();
  drawPlace();
  if (tab === "site") drawGuide();
  opened = true;
}

// ---- the demo: a recorded visit is played line by line, and the checklist follows as it would on site ----
let demo = null;
async function playDemo(id) {
  const run = (demo = { timer: 0 });
  toolNote("Getting the demo ready…");
  let live;
  try { live = await call(`/api/live?id=${encodeURIComponent(id)}`); } catch (error) { demo = null; toolNote(error.offline ? "The demo needs a connection." : error.message); return; }
  if (demo !== run) return;
  if (events) events.close();
  const lines = live.transcript.segments, steps = live.steps;
  let shown = 0, step = 0;
  order.clear(); seen = 0; opened = false; skipped.clear(); local.clear();
  data = { id, template: live.template, transcript: { segments: [] }, result: steps[0].result, version: Infinity };
  go("talk");
  draw(); // nothing has been said yet: everything is still missing
  const box = $("toast");
  clearTimeout(noticeTimer);
  box.dataset.state = "ok";
  box.replaceChildren(icon("play", 18), el("span", { class: "grow", text: "Demo: a recorded visit is playing." }), el("button", { class: "link", type: "button", onclick: stopDemo, text: "Stop" }));
  box.hidden = false;
  const tick = () => {
    if (demo !== run) return;
    if (shown >= lines.length) { stopDemo(); return; }
    const line = lines[shown++];
    toolNote(`${line.speaker}: ${line.text}`);
    while (steps[step + 1] && steps[step + 1].upTo <= shown) step++;
    if (data.result !== steps[step].result) { data = { ...data, result: steps[step].result }; draw(); }
    const gap = shown < lines.length ? (lines[shown].timeSeconds - line.timeSeconds) * 1000 / 20 : 600;
    run.timer = setTimeout(tick, Math.max(250, Math.min(1500, gap)));
  };
  run.timer = setTimeout(tick, 800);
}
function stopDemo() {
  if (!demo) return;
  clearTimeout(demo.timer);
  demo = null;
  $("toast").hidden = true;
  toolNote("That was the demo. This is the visit as it ended.");
  open(visitId());
}

async function refresh() {
  if (demo) return; // the demo draws its own results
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
  events.addEventListener("notice", (message) => showNotice(JSON.parse(message.data)));
  events.addEventListener("position", (message) => { position = JSON.parse(message.data); where?.onPosition(position); $("twin").setMarker?.(position); drawPlace(); if (tab === "site") drawGuide(); });
}

async function open(id) {
  if (demo) { clearTimeout(demo.timer); demo = null; }
  data = null; position = null; local.clear(); skipped.clear(); order.clear();
  focus = null; twinFor = null; seen = 0; opened = false; listening = null;
  $("got").replaceChildren(); $("missing").replaceChildren(); $("twin").hidden = true; $("inbox").hidden = true; $("toast").hidden = true;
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
  if (tab === "site") showSite();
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
  drawTabs();
  await loadWaiting();
  const asked = new URLSearchParams(location.search), wanted = asked.get("visit"), play = asked.get("play"); // read now: opening a visit rewrites the address
  if (visits.length) {
    select.value = visits.some((v) => v.id === wanted) ? wanted : visits.at(-1).id;
    await open(select.value);
    if (play) playDemo(select.value); // "Try the demo" on the start page
    else if (asked.get("item")) pick(asked.get("item")); // a pin tapped on the plan page
    else if (["talk", "add", "site", "done"].includes(asked.get("tab"))) go(asked.get("tab"));
  }
  else $("verdict").replaceChildren(el("h2", { text: "No visits on this phone yet." }), el("div", { class: "sub", text: "Open the page once with a connection." }));
  flush();
})();
