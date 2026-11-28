// The installer's view, for a phone: the verdict on top, then only what is still open, each with one action.
import { $, el, api, plural } from "./dom.js";
import { openThings, answerLine, verdictSpeech } from "./open.js";
import { record, play, stopPlaying } from "./audio.js";

let data = null, events = null;
const local = new Map(); // thing id -> what happened to it on this screen: {note, preview, busy, done}
const visitId = () => $("visit").value;
const fileUrl = (file) => `/api/visits/${encodeURIComponent(data.id)}/files/${encodeURIComponent(file)}`;
const mark = (id, patch) => { local.set(id, { ...(local.get(id) || {}), ...patch }); };

// ---- actions ----
async function say(thing, answer) {
  mark(thing.id, { busy: true, note: "Working it out…" });
  draw();
  try { await api(`/api/visits/${encodeURIComponent(data.id)}/text`, { method: "POST", json: { text: answerLine(thing, answer), speaker: "Installer" } }); }
  catch (error) { mark(thing.id, { busy: false, note: error.message }); draw(); }
}

async function sendPhoto(thing, file) {
  if (!file) return;
  const old = local.get(thing.id)?.preview;
  if (old) URL.revokeObjectURL(old);
  mark(thing.id, { busy: true, note: "Checking the photo…", preview: URL.createObjectURL(file), file: null, done: false });
  draw();
  try {
    const sent = await api(`/api/visits/${encodeURIComponent(data.id)}/photo?slot=${encodeURIComponent(thing.id)}`, { method: "POST", body: file, type: file.type || "application/octet-stream" });
    mark(thing.id, { file: sent.file });
    settle();
  } catch (error) { mark(thing.id, { busy: false, note: error.message }); draw(); }
}

async function sign(thing, canvas, name) {
  mark(thing.id, { busy: true, note: "Saving…" });
  const blob = await new Promise((done) => canvas.toBlob(done, "image/png"));
  try {
    await api(`/api/visits/${encodeURIComponent(data.id)}/signature/${encodeURIComponent(thing.id)}${name ? `?name=${encodeURIComponent(name)}` : ""}`, { method: "POST", body: blob, type: "image/png" });
    mark(thing.id, { busy: false, done: true, note: "Signed." });
  } catch (error) { mark(thing.id, { busy: false, note: error.message }); }
  draw();
}

// After an update: say on each touched card what the check found.
function settle() {
  for (const [id, state] of local) {
    const slot = data.result.slots?.[id], task = data.result.tasks?.[id];
    if (slot && state.file) {
      const photo = slot.photos.find((p) => p.file === state.file);
      if (photo) mark(id, { busy: false, done: photo.usable, rejected: !photo.usable, note: photo.usable ? "Good. The photo is in." : photo.reason });
    } else if (task && state.busy && task.state === "filled") mark(id, { busy: false, done: true, note: `Noted: ${task.valueLabel}` });
  }
}

// ---- voice ----
const toolNote = (text) => { $("tool-note").textContent = text || ""; };
async function addSpoken(text, speaker = "Installer") {
  await api(`/api/visits/${encodeURIComponent(data.id)}/text`, { method: "POST", json: { text, speaker, origin: "spoken" } });
}
function talkButton() {
  let recording = null;
  const button = el("button", { class: "btn act talk", type: "button", text: "Hold to talk" });
  const start = async (event) => {
    event.preventDefault();
    if (recording || !data) return;
    try { recording = record(); await recording; button.dataset.on = "1"; button.textContent = "Listening… let go when done"; toolNote(""); }
    catch { recording = null; toolNote("The microphone could not be used. Type it instead."); }
  };
  const stop = async () => {
    if (!recording) return;
    const active = recording; recording = null;
    button.dataset.on = ""; button.textContent = "Hold to talk";
    try {
      toolNote("Writing down what you said…");
      const wav = await (await active).stop();
      const heard = await api("/api/listen", { method: "POST", body: wav, type: "audio/wav" });
      if (!heard.text) { toolNote("Nothing was heard. Try again."); return; }
      toolNote(`Heard: ${heard.text}`);
      await addSpoken(heard.text);
    } catch (error) { toolNote(error.message); }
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
  try { toolNote("…"); stopPlaying(); const res = await fetch("/api/speak", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: verdictSpeech(data.result) }) });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "The verdict could not be spoken.");
    toolNote(verdictSpeech(data.result)); await play(await res.blob()); }
  catch (error) { toolNote(error.message); }
}
async function playSample(lines) {
  try {
    for (const [i, line] of lines.entries()) {
      toolNote(`Sample ${i + 1} of ${lines.length}: ${line.speaker} is speaking…`);
      const sound = await (await fetch(`/api/samples/${encodeURIComponent(line.file)}`)).blob();
      const [heard] = await Promise.all([api("/api/listen", { method: "POST", body: sound, type: "audio/ogg" }), play(sound)]);
      if (heard.text) await addSpoken(heard.text, line.speaker);
    }
    toolNote("The sample conversation is in.");
  } catch (error) { toolNote(error.message); }
}
async function drawTools() {
  const tools = $("tools"), sample = await api("/api/samples").catch(() => ({ lines: [] }));
  tools.replaceChildren(
    navigator.mediaDevices?.getUserMedia && window.MediaRecorder ? talkButton() : null,
    el("button", { class: "btn ghost act", type: "button", onclick: sayWhatIsMissing, text: "What is missing" }),
    sample.lines?.length ? el("button", { class: "btn ghost act", type: "button", onclick: () => playSample(sample.lines), text: "Play sample" }) : null,
    el("div", { class: "note", id: "tool-note", "aria-live": "polite" }));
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
  const options = thing.yesNo ? ["Yes", "No"] : thing.item.parts.map((p) => p.text);
  return el("div", { class: "chips" }, options.map((text) => el("button", { class: "chip", type: "button", disabled: state.busy, onclick: () => say(thing, text), text })));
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
  return el("article", { class: `card ${thing.kind}${state.done ? " done" : ""}`, "data-thing": thing.id },
    el("h3", { text: thing.kind === "sign" ? `${thing.label} (${WHO[thing.item.signingPersonType] || "person"})` : thing.label }),
    el("div", { class: `why${state.rejected ? " bad" : ""}`, text: (thing.kind !== "photo" && state.note) || (state.done ? "" : thing.why) }),
    body);
}

// ---- the screen ----
function draw() {
  if (!data) return;
  const things = openThings(data.template, data.result), v = data.result.verdict;
  const known = new Set(things.map((t) => t.id));
  // a card that was just dealt with stays on the screen, marked as done, until the visit is opened again
  const kept = [...local].filter(([id, s]) => s.done && !known.has(id) && s.thing).map(([, s]) => ({ ...s.thing }));
  for (const t of things) mark(t.id, { thing: t });
  const required = things.filter((t) => t.required && t.kind !== "sign"), optional = things.filter((t) => !t.required && t.kind !== "sign"), signs = things.filter((t) => t.kind === "sign");

  const box = $("verdict");
  box.replaceChildren(el("h2", { text: v.ready ? "Nothing would bring you back." : `${plural(v.blockers.length, "thing", "things")} would bring you back.` }),
    el("div", { class: "sub", text: [plural(required.filter((t) => t.kind !== "photo").length, "answer", "answers"), plural(required.filter((t) => t.kind === "photo").length, "photo", "photos"), plural(signs.length, "signature", "signatures")].join(", ") + " open." }),
    ...(v.conflicts || []).map((c) => el("div", { class: "sub clash", text: `${c.label}: said ${c.said}, the photo shows ${c.shown}.` })));
  box.dataset.state = v.ready ? "ready" : "blocked";

  const group = (list) => {
    const out = [];
    let last = null;
    for (const t of list) { if (t.segment !== last) out.push(el("h2", { class: "part", text: t.segment })); last = t.segment; out.push(card(t)); }
    return out;
  };
  $("open").replaceChildren(
    ...group([...required, ...kept]),
    signs.length ? el("section", { class: "more" }, el("h2", { class: "part", text: "Signatures" }), signs.map(card)) : "",
    optional.length ? el("details", { class: "more" }, el("summary", { text: `${optional.length} more, not required` }), group(optional)) : "",
    !things.length && !kept.length ? el("p", { class: "calm", text: "Everything is in." }) : "");
  $("full").href = `index.html?visit=${encodeURIComponent(data.id)}`;
}

async function refresh() {
  const id = visitId();
  if (!id) return;
  const next = await api(`/api/visits/${encodeURIComponent(id)}`);
  if (visitId() !== id || (data && data.id === id && next.version < data.version)) return;
  data = next;
  settle();
  draw();
}

async function open(id) {
  data = null; local.clear();
  $("verdict").replaceChildren(el("h2", { text: "Reading the visit…" })); $("verdict").dataset.state = "";
  $("open").replaceChildren();
  if (events) events.close();
  history.replaceState(null, "", `?visit=${encodeURIComponent(id)}`);
  try { await refresh(); } catch (error) { $("verdict").replaceChildren(el("h2", { text: "This visit could not be read." }), el("div", { class: "sub", text: error.message })); return; }
  events = new EventSource(`/api/visits/${encodeURIComponent(id)}/events`);
  events.addEventListener("result", () => refresh().catch(() => {}));
}

(async () => {
  const select = $("visit");
  const { visits } = await api("/api/visits");
  select.replaceChildren(...visits.map((v) => el("option", { value: v.id, text: v.name })));
  select.addEventListener("change", () => open(select.value));
  $("new").addEventListener("click", async () => {
    const visit = await api("/api/visits", { method: "POST", json: { name: `Visit ${new Date().toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}` } });
    select.append(el("option", { value: visit.id, text: visit.name }));
    select.value = visit.id;
    open(visit.id);
  });
  drawTools();
  const wanted = new URLSearchParams(location.search).get("visit");
  if (visits.length) { select.value = visits.some((v) => v.id === wanted) ? wanted : visits.at(-1).id; open(select.value); }
})();
