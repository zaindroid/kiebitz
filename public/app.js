// The checklist page. Everything is built with DOM calls and textContent, never innerHTML,
// so text from a transcript or a model cannot inject markup.
import { icon, brand } from "./icons.js";

const $ = (id) => document.getElementById(id);
function el(tag, props, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "class") node.className = v; else if (k === "text") node.textContent = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v); else node.setAttribute(k, v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) node.append(kid);
  return node;
}
const clean = (text) => String(text ?? "").replace(/<[^>]+>|\*\*/g, "").replace(/\s+/g, " ").trim();
const clock = (s) => { const t = Math.round(s); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`; };
const sentAt = (at) => { const d = new Date(at); return Number.isNaN(d.getTime()) ? String(at ?? "") : d.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }); };
const STATE = { filled: ["ok", "Filled"], missing: ["miss", "Missing"], unclear: ["warn", "Unclear"] };

let lineNodes = new Map(); // timeSeconds -> transcript row

function showLine(seconds) {
  const row = lineNodes.get(seconds);
  if (!row) return;
  document.querySelectorAll(".line.focus").forEach((n) => n.classList.remove("focus"));
  row.classList.add("focus");
  row.scrollIntoView({ block: "center", behavior: "smooth" });
}
function jumpTo(id) {
  const node = document.querySelector(`[data-task="${CSS.escape(id)}"]`);
  if (!node) return;
  node.scrollIntoView({ block: "center", behavior: "smooth" });
  node.classList.remove("flash"); void node.offsetWidth; node.classList.add("flash");
}

function quote(e, kind) {
  return el("button", { class: `quote${kind ? " " + kind : ""}${e.sure === false ? " weak" : ""}`, type: "button", title: "Show in the conversation", onclick: () => showLine(e.timeSeconds) },
    el("span", { class: "when", text: e.message ? `WhatsApp, ${sentAt(e.at)}` : clock(e.timeSeconds) }), `${e.speaker}: ${e.text}`);
}
function evidence(task) {
  const out = [];
  for (const e of task.evidence || []) out.push(quote(e));
  if (task.state === "filled" && task.weakEvidence) out.push(el("div", { class: "note", text: "Read from the conversation as a whole. No single line states it." }));
  for (const x of task.other || []) {
    out.push(el("div", { class: "note", text: x.when === "earlier" ? `Earlier it was "${x.valueLabel}":` : `Later this was also said, "${x.valueLabel}":` }));
    for (const e of x.evidence || []) out.push(quote(e, x.when === "earlier" ? "old" : "weak"));
  }
  return out;
}
function badge(task) {
  const [cls, word] = STATE[task.state] || ["quiet", task.state];
  return el("span", { class: `badge ${task.other && task.state === "filled" ? "warn" : cls}`, text: task.other && task.state === "filled" ? "Please confirm" : word });
}

// ---- photos ----
const fileUrl = (data, file) => `/api/visits/${encodeURIComponent(data.id)}/files/${encodeURIComponent(file)}`;
const READ_WORDS = { meterNumber: "Meter number", reading180: "Reading 1.8.0", reading280: "Reading 2.8.0", cabinetNumber: "Cabinet number", maker: "Maker", model: "Model", year: "Year", powerKw: "Power in kW" };
function thumb(data, photo, label) {
  return el("a", { class: `thumb${photo.usable ? "" : " bad"}`, href: fileUrl(data, photo.file), target: "_blank", rel: "noopener", title: "Open the photo" },
    el("img", { src: fileUrl(data, photo.file), alt: label, loading: "lazy" }));
}
async function sendPhoto(data, file, slotId, note) {
  if (!file) return;
  note.textContent = "Checking the photo…";
  const res = await fetch(`/api/visits/${encodeURIComponent(data.id)}/photo${slotId ? `?slot=${encodeURIComponent(slotId)}` : ""}`, { method: "POST", headers: { "content-type": file.type || "application/octet-stream" }, body: file });
  if (!res.ok) note.textContent = (await res.json().catch(() => ({}))).error || "The photo could not be added.";
}
function addPhoto(data, slotId, word) {
  const note = el("span", { class: "note" });
  const input = el("input", { type: "file", accept: "image/jpeg,image/png,image/webp", class: "file", onchange: () => sendPhoto(data, input.files[0], slotId, note) });
  return el("div", { class: "add" }, el("label", { class: "btn ghost small" }, word, input), note);
}
function slotBox(part, item, data) {
  const label = clean(part.title) || clean(item.title), slot = data.result.slots?.[part.id];
  if (!slot) return el("div", { class: "slot" }, el("b", { text: label }), part.required ? "No photo yet. Required." : "No photo yet.");
  const word = slot.state === "filled" ? ["ok", "Photo is in"] : slot.state === "rejected" ? ["miss", "Photo rejected"] : [part.required ? "miss" : "quiet", part.required ? "No photo, required" : "No photo"];
  return el("div", { class: `slot ${slot.state}`, "data-task": part.id },
    el("b", { text: label }), el("span", { class: `badge ${word[0]}`, text: word[1] }),
    slot.photos.length ? el("div", { class: "thumbs" }, slot.photos.map((ph) => thumb(data, ph, label))) : null,
    slot.photos.filter((ph) => !ph.usable).map((ph) => el("div", { class: "note bad", text: ph.reason })),
    slot.photos.flatMap((ph) => ph.risks).filter((r, i, all) => all.findIndex((o) => o.id === r.id) === i).map((r) => el("div", { class: "risk", text: `Have a look: ${r.text}.` })),
    slot.photos.filter((ph) => ph.read).map((ph) => el("div", { class: "note", text: "Read from the photo: " + Object.entries(ph.read.values).filter(([, v]) => v).map(([k, v]) => `${READ_WORDS[k] || k} ${v}`).join(", ") })),
    data.id ? addPhoto(data, part.id, slot.photos.length ? "Add another" : "Add a photo") : null);
}
// what a photo shows, next to what was said
function shownNote(data, task) {
  if (task.confirmedBy) return [el("div", { class: "note ok", text: `The photo shows the same: ${task.confirmedBy.shown}.` })];
  if (!task.shown) return [];
  return [el("div", { class: `note${task.state === "unclear" ? " bad" : ""}`, text: task.state === "unclear" ? `Said: ${task.said}. The photo shows: ${task.shown.value}.` : "Read from the photo. Nobody said it." }),
    data.id ? el("div", { class: "thumbs" }, thumb(data, { file: task.shown.file, usable: true }, task.label)) : null];
}

// ---- how we know: what the models were asked for this visit, and the score against the answer key ----
function howWeKnow(data) {
  const body = el("div", { class: "note", text: "…" });
  const box = el("details", { class: "know" }, el("summary", { text: "How we know" }), body);
  box.addEventListener("toggle", async () => {
    if (!box.open) return;
    try {
      const stats = await (await fetch("/api/stats")).json(), mine = stats.visits.find((v) => v.visit === data.id);
      if (!mine) { body.textContent = "Nothing has been logged for this visit yet."; return; }
      const s = mine.score;
      body.replaceChildren(
        el("div", { text: `${mine.requests} requests to models, ${mine.cached} more answered from the cache. ${mine.seconds} seconds of model time, ${mine.tokens.toLocaleString("en-GB")} input tokens. The result changed ${mine.changes} times.` }),
        s ? el("div", { text: `Against the hand-written answer key: ${s.correct} of ${s.items} right, ${s.wrong} wrong, ${s.leftOpen} left open although said, ${s.filledNotStated} filled although not said. The quote is on the expected line for ${s.quoteOnLine} of ${s.quoteOf}.` })
          : el("div", { text: "There is no answer key for this visit, so it has no score." }),
        el("div", { text: "Every answer shown comes with the line, message or photo it rests on. A value without one is not kept." }));
    } catch { body.textContent = "The numbers could not be loaded."; }
  });
  return box;
}

// ---- the homeowner's link: made here, sent to the customer by the installer ----
const madeLinks = new Map(); // visit id -> {url, expiresAt}
function homeLink(data) {
  const made = madeLinks.get(data.id);
  const phone = el("input", { type: "tel", maxlength: "20", placeholder: data.phone ? "Phone number is saved" : "Customer's phone, with country code", autocomplete: "off", "aria-label": "Customer's phone number" });
  const note = el("span", { class: "note" });
  const form = el("form", { class: "say link" , onsubmit: async (event) => {
    event.preventDefault();
    const post = (path, json) => fetch(`/api/visits/${encodeURIComponent(data.id)}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(json || {}) });
    try {
      if (phone.value.trim()) { const saved = await post("/phone", { phone: phone.value.trim() }); if (!saved.ok) throw new Error((await saved.json()).error); }
      const res = await post("/link"), out = await res.json();
      if (!res.ok) throw new Error(out.error);
      madeLinks.set(data.id, out);
      form.replaceWith(homeLink({ ...data, phone: true }));
    } catch (error) { note.textContent = error.message || "The link could not be made."; }
  } }, phone, el("button", { class: "btn ghost small", type: "submit", text: made ? "Make a new link" : "Make a link for the homeowner" }), note);
  if (!made) return form;
  return el("div", { class: "home-link" }, el("input", { type: "text", readonly: true, value: made.url, "aria-label": "Link for the homeowner", onfocus: (event) => event.target.select() }),
    el("div", { class: "note", text: `For the homeowner to add missing photos. Works until ${sentAt(made.expiresAt)}; a code is sent to their phone before anything can be added.` }), form);
}

function renderItem(item, data) {
  const tasks = data.result.tasks;
  if (data.result.hiddenItems.includes(item.id)) return null;
  switch (item.type) {
    case "Title": return el("div", { class: "heading", text: clean(item.title) });
    case "Description": return el("div", { class: "item" }, el("div", { class: "item-title", text: clean(item.title) }), el("div", { class: "note", text: clean(item.description) }));
    case "Radio": {
      const t = tasks[item.id];
      const maybe = new Set((t.candidates || []).map((c) => c.value));
      return el("div", { class: "item", "data-task": item.id },
        el("div", { class: "item-head" }, el("span", { class: "item-title", text: clean(item.title) }), badge(t), el("span", { class: "conf", text: t.confidence.toFixed(2) })),
        el("div", { class: "options" }, item.parts.map((p) => el("span", { class: `opt${t.state === "filled" && t.value === p.id ? " on" : maybe.has(p.id) ? " maybe" : ""}`, text: p.text }))),
        t.state === "unclear" && t.candidates ? el("div", { class: "note", text: (t.candidates.some((c) => c.from) ? "The conversation points two ways: " + t.candidates.map((c) => `${c.valueLabel} (${c.from}, ${c.p.toFixed(2)})`).join(" and ") : "No option fits clearly. Closest: " + t.candidates.map((c) => `${c.valueLabel} (${c.p.toFixed(2)})`).join(", ") + ".") }) : null,
        evidence(t));
    }
    case "Checkbox": {
      if (/photo quality/i.test(item.title)) return el("div", { class: "item" }, el("div", { class: "item-title", text: clean(item.title) }), el("div", { class: "note", text: "Checked on every photo as it comes in." }));
      return el("div", { class: "item" }, el("div", { class: "item-title", text: clean(item.title) }),
        item.parts.map((p) => {
          const t = tasks[p.id];
          const word = t.state === "filled" ? (t.value === "yes" ? "Yes" : "No") : t.state === "missing" ? "Not mentioned" : "Unclear";
          const cls = t.state === "filled" ? (t.value === "yes" ? "ok" : "quiet") : t.state === "missing" ? "quiet" : "warn";
          return el("div", { class: "part", "data-task": p.id }, el("span", { text: p.text }), el("span", { class: `badge ${cls}`, text: word }), el("span", { class: "conf", text: t.confidence.toFixed(2) }), evidence(t));
        }));
    }
    case "Freetext": {
      const t = tasks[item.id];
      if (!t) return el("div", { class: "item" }, el("div", { class: "item-head" }, el("span", { class: "item-title", text: clean(item.title) }), el("span", { class: "badge quiet", text: item.required ? "Text, required" : "Text" })), el("div", { class: "note", text: "Not filled yet." }));
      return el("div", { class: "item", "data-task": item.id },
        el("div", { class: "item-head" }, el("span", { class: "item-title", text: clean(item.title) }), t.state === "filled" ? badge(t) : t.state === "unclear" ? el("span", { class: "badge warn", text: "Photo and conversation differ" }) : el("span", { class: `badge ${item.required ? "miss" : "quiet"}`, text: item.required ? "Missing" : "Not mentioned" })),
        t.state === "filled" ? el("div", { class: "value", text: t.value }) : t.state === "unclear" ? null : el("div", { class: "note", text: item.required ? "Nobody said this during the visit. Required." : "Nobody said this during the visit." }),
        shownNote(data, t), evidence(t));
    }
    case "Image": return el("div", { class: "item" }, el("div", { class: "item-title", text: clean(item.title) }),
      el("div", { class: "slots" }, item.parts.map((p) => slotBox(p, item, data))));
    case "Signature": {
      const sig = data.result.signatures?.[item.id];
      if (sig?.state === "signed") return el("div", { class: "item", "data-task": item.id }, el("div", { class: "item-head" }, el("span", { class: "item-title", text: clean(item.title) }), el("span", { class: "badge ok", text: "Signed" })),
        el("img", { class: "signature", src: fileUrl(data, sig.file), alt: "Signature" }), sig.name ? el("div", { class: "note", text: sig.name }) : null);
      return el("div", { class: "item", "data-task": item.id }, el("div", { class: "note", text: `${clean(item.title)}: ${sig?.state === "ready" ? "ready to sign in the installer view." : "signed by a person on the device, never filled in automatically."}` }));
    }
    default: return null;
  }
}

// the three numbers on top, and the ways to add something to the visit
function renderMetrics(data) {
  const v = data.result.verdict, tasks = Object.values(data.result.tasks).filter((t) => !t.hidden);
  const filled = tasks.filter((t) => t.state === "filled").length + Object.values(data.result.slots || {}).filter((s) => !s.hidden && s.state === "filled").length;
  const clashes = (v.conflicts || []).length;
  const box = (n, word, dot) => el("div", { class: "metric" }, el("b", null, String(n), dot ? el("i", { class: `dot big ${dot}` }) : null), el("span", { text: word }));
  $("metrics").replaceChildren(box(v.blockers.length, "Open", v.blockers.length ? "" : "ok"), box(filled, "Checked", ""), box(clashes, clashes === 1 ? "Conflict" : "Conflicts", clashes ? "miss" : ""));
  $("sub").textContent = data.live ? "Playing as a live visit" : v.ready ? "Nothing would bring you back" : `${v.blockers.length} would bring you back`;
}
function renderEvidence(data) {
  const box = $("evidence");
  box.hidden = !data.id;
  if (!data.id) return;
  const note = el("div", { class: "note", "aria-live": "polite" });
  const photo = el("input", { type: "file", accept: "image/jpeg,image/png,image/webp", class: "file", "aria-label": "Add a photo", onchange: () => { sendPhoto(data, photo.files[0], null, note); photo.value = ""; } });
  const chat = el("input", { type: "file", accept: ".txt,.zip,text/plain,application/zip", class: "file", "aria-label": "Add a WhatsApp chat export", onchange: async () => {
    const file = chat.files[0];
    if (!file) return;
    note.textContent = "Reading the chat…";
    const res = await fetch(`/api/visits/${encodeURIComponent(data.id)}/chat`, { method: "POST", headers: { "content-type": file.type || "application/octet-stream" }, body: file });
    const out = await res.json().catch(() => ({}));
    note.textContent = res.ok ? "The chat is in. Working it out…" : out.error || "The chat could not be added.";
    chat.value = "";
  } });
  box.replaceChildren(
    el("header", null, el("h2", { text: "Add evidence" })),
    el("div", { class: "ways" },
      el("a", { class: "way main", href: `visit.html?visit=${encodeURIComponent(data.id)}` }, icon("mic"), "Voice"),
      el("label", { class: "way" }, icon("camera"), "Photo", photo),
      el("label", { class: "way" }, icon("chat"), "WhatsApp export", chat),
      el("a", { class: "way", href: `plan.html?visit=${encodeURIComponent(data.id)}` }, icon("cube"), "Floor plan")),
    note);
}

function renderVerdict(data) {
  const v = data.result.verdict, box = $("verdict");
  renderMetrics(data);
  box.replaceChildren();
  box.dataset.state = v.ready ? "ready" : "blocked";
  box.append(el("h2", { text: v.ready ? "Nothing would bring you back." : `${v.blockers.length} thing${v.blockers.length === 1 ? "" : "s"} would bring you back.` }));
  const said = v.blockers.filter((b) => b.kind !== "photo"), shots = v.blockers.filter((b) => b.kind === "photo");
  const link = (id, text) => el("button", { class: "link", type: "button", onclick: () => jumpTo(id), text });
  if (said.length) box.append(el("ul", null, said.map((b) => el("li", null, link(b.id, b.label), ` (${b.state === "missing" ? "not mentioned" : "unclear"})`))));
  if (shots.length) box.append(el("div", { class: "sub" }, `${shots.length} required photo${shots.length === 1 ? " is" : "s are"} missing: `,
    shots.map((b, i) => [i ? "; " : "", link(b.id, b.label.split(": ").pop()), b.state === "photo rejected" ? " (rejected)" : ""])));
  for (const c of v.conflicts || []) box.append(el("div", { class: "sub clash" }, el("b", { text: `${c.label}: ` }), `${c.text || `said ${c.said}, the photo shows ${c.shown}`}. `,
    c.line ? el("button", { class: "link", type: "button", onclick: () => showLine(c.line.timeSeconds), text: `Line ${clock(c.line.timeSeconds)}` }) : null, " ",
    data.id ? (c.photos?.length ? c.photos : [{ file: c.file, shown: c.shown }]).map((ph, i, all) => [i ? " " : "", el("a", { class: "link", href: fileUrl(data, ph.file), target: "_blank", rel: "noopener", text: all.length > 1 ? `Photo showing ${ph.shown}` : "Open the photo" })]) : null));
  if (v.risks?.length) box.append(el("div", { class: "sub" }, "Seen in the photos: ", v.risks.map((r, i) => [i ? "; " : "", link(r.id, r.text)])));
  if (data.result.loosePhotos?.length) box.append(el("div", { class: "sub" }, `${data.result.loosePhotos.length} photo${data.result.loosePhotos.length === 1 ? " fits" : "s fit"} no slot: `,
    el("span", { class: "thumbs inline" }, data.result.loosePhotos.map((ph) => [thumb(data, ph, "Photo without a slot"), ph.reason ? el("span", { class: "note bad", text: ph.reason }) : null]))));
  if (data.id) box.append(homeLink(data), howWeKnow(data));
  if (v.toConfirm.length) box.append(el("div", { class: "sub" }, "Said two ways during the visit, please confirm: ",
    v.toConfirm.map((c, i) => [i ? "; " : "", el("button", { class: "link", type: "button", onclick: () => jumpTo(c.id), text: `${c.label}: ${c.now}, but ${c.other.map((x) => `${x.when} ${x.valueLabel}`).join(", ")}` })])));
  if (v.optional.length) box.append(el("div", { class: "sub" }, "Unclear, not required: ",
    v.optional.map((c, i) => [i ? "; " : "", el("button", { class: "link", type: "button", onclick: () => jumpTo(c.id), text: c.label })])));
  box.append(el("div", { class: "rest", text: `${data.result.slots ? `${v.pending.photos} photo slots are still empty` : `Not checked yet: ${v.pending.photos} photo slots`}${v.pending.text ? ` and ${v.pending.text} text fields` : ""}. ${v.pending.signatures} signatures are for a person.` }));
}

function lineRow(s, used, fresh) {
  const row = el("div", { class: `line${used ? " used" : ""}${fresh ? " new" : ""}` }, el("span", { class: "when", text: s.message ? "chat" : clock(s.timeSeconds), title: s.message ? `WhatsApp, ${sentAt(s.at)}` : null }), el("span", null, el("span", { class: "who", text: s.speaker + ": " }), s.text));
  lineNodes.set(s.timeSeconds, row);
  return row;
}

// Every item node carries what it was drawn from, so an update only redraws the items that changed.
const sigOf = (item, data) => JSON.stringify([data.result.tasks[item.id], (item.parts || []).map((p) => [data.result.tasks[p.id], data.result.slots?.[p.id]]), data.result.signatures?.[item.id]]);
function drawItem(item, data) {
  const node = renderItem(item, data);
  if (node) { node.dataset.item = item.id; node.dataset.sig = sigOf(item, data); }
  return node;
}
const usedLines = (data) => {
  const used = new Set();
  for (const t of Object.values(data.result.tasks)) for (const e of [...(t.evidence || []), ...(t.other || []).flatMap((o) => o.evidence || [])]) used.add(e.timeSeconds);
  return used;
};
const segBadge = (info) => [`badge ${info.ready ? "ok" : "quiet"}`, info.ready ? "Ready to sign" : `${info.open.length} open`];
const timingText = (data) => `${data.result.counts.questions} questions, ${data.result.counts.passages} passages, ${data.seconds}s`;

function render(data) {
  $("timing").textContent = data.live ? "" : timingText(data);
  if (data.live) renderLiveVerdict(data); else renderVerdict(data);

  const used = usedLines(data);
  lineNodes = new Map();
  $("lines").replaceChildren(...data.transcript.segments.map((s) => lineRow(s, used.has(s.timeSeconds))));

  const hidden = new Set(data.result.hiddenItems);
  $("checklist").replaceChildren(...data.template.blocks.map((block, b) => {
    const head = el("div", { class: "block-head", text: block.name });
    head.style.background = block.backgroundColor || "#e9ecf1";
    head.style.color = block.textColor || "#16181d";
    return el("section", { class: "block" }, head, block.segments.map((segment, s) => {
      const info = data.result.segments.find((x) => x.key === `${b}.${s}`);
      const shown = segment.items.filter((i) => !hidden.has(i.id));
      if (!shown.length) return null;
      return el("div", { class: "segment" },
        el("div", { class: "seg-head" }, el("h3", { text: segment.name }), info ? el("span", { class: segBadge(info)[0], "data-seg": info.key, text: segBadge(info)[1] }) : null),
        shown.map((item) => drawItem(item, data)));
    }));
  }));
}

// ---- updates: the server says the result changed, and only what changed is redrawn ----
let current = null, events = null;

function update(data, changed) {
  const before = current;
  current = data;
  if (!before || JSON.stringify(before.result.hiddenItems) !== JSON.stringify(data.result.hiddenItems)) render(data); // items appeared or went away
  else {
    $("timing").textContent = timingText(data);
    renderVerdict(data);
    for (const block of data.template.blocks) for (const segment of block.segments) for (const item of segment.items) {
      const node = document.querySelector(`[data-item="${CSS.escape(item.id)}"]`);
      if (node && node.dataset.sig !== sigOf(item, data)) node.replaceWith(drawItem(item, data));
    }
    for (const info of data.result.segments) {
      const badge = document.querySelector(`[data-seg="${CSS.escape(info.key)}"]`);
      if (badge) [badge.className, badge.textContent] = segBadge(info);
    }
    const fresh = data.transcript.segments.filter((s) => !lineNodes.has(s.timeSeconds));
    for (const s of fresh) $("lines").append(lineRow(s, false, true));
    const used = usedLines(data);
    for (const [seconds, row] of lineNodes) row.classList.toggle("used", used.has(seconds));
    if (fresh.length) $("lines").scrollTop = $("lines").scrollHeight;
  }
  $("twin").refreshPins?.();
  for (const c of changed || []) {
    const node = document.querySelector(`[data-task="${CSS.escape(c.id)}"]`), target = node && (node.closest(".item") || node);
    if (target) { target.classList.remove("flash"); void target.offsetWidth; target.classList.add("flash"); }
  }
}

function listen(id) {
  if (events) events.close();
  events = new EventSource(`/api/visits/${encodeURIComponent(id)}/events`);
  events.addEventListener("position", (message) => { if (current && current.id === id) $("twin").setMarker?.(JSON.parse(message.data)); });
  events.addEventListener("result", async (message) => {
    const event = JSON.parse(message.data);
    if (live || !current || current.id !== id || event.version <= current.version) return;
    const res = await fetch(`/api/visits/${encodeURIComponent(id)}`);
    const data = await res.json();
    if (res.ok && !live && current && current.id === id && data.version > current.version) update(data, event.changed);
  });
}

// ---- live playback: the conversation comes in line by line and the checklist follows ----
let live = null;

function renderLiveVerdict(data) {
  const v = data.result.verdict, box = $("verdict"), tasks = Object.values(data.result.tasks).filter((t) => !t.hidden);
  const filled = tasks.filter((t) => t.state === "filled").length;
  box.replaceChildren();
  box.dataset.state = "live";
  renderMetrics(data);
  box.append(el("h2", { text: `Listening. ${filled} of ${tasks.length} answers heard, ${v.blockers.length} required still open.` }));
  if (data.feed.length) box.append(el("div", { class: "feed" }, data.feed.slice(0, 4).map((c) => el("div", { class: "row" },
    el("button", { class: "link", type: "button", onclick: () => jumpTo(c.id), text: c.label }), c.to === "filled" ? [" is ", el("b", { text: String(c.valueLabel ?? "").length > 60 ? String(c.valueLabel).slice(0, 57).trimEnd() + "…" : c.valueLabel })] : c.to === "unclear" ? " is unclear" : " is open again"))));
  const bar = el("i"); bar.style.width = `${Math.round(data.progress * 100)}%`;
  box.append(el("div", { class: "progress" }, bar));
}

function stopLive(showFinal) {
  if (!live) return;
  clearTimeout(live.timer);
  const id = live.id; live = null;
  $("play").textContent = "Play as live visit"; $("play").dataset.on = ""; $("clock").textContent = "";
  if (showFinal) load(id);
}

async function playLive(id) {
  stopLive(false);
  $("play").textContent = "Stop"; $("play").dataset.on = "1";
  $("verdict").replaceChildren(el("h2", { text: "Getting the visit ready…" })); $("verdict").dataset.state = "";
  $("checklist").replaceChildren(); $("lines").replaceChildren(); $("timing").textContent = "";
  const run = (live = { id, timer: 0 });
  let data;
  try {
    const res = await fetch(`/api/live?id=${encodeURIComponent(id)}`);
    data = await res.json();
    if (!res.ok) throw new Error(data.error || "The visit could not be read.");
  } catch (error) {
    if (live === run) { stopLive(false); $("verdict").replaceChildren(el("h2", { text: "This visit could not be read." }), el("div", { class: "sub", text: error.message })); }
    return;
  }
  if (live !== run) return;
  const lines = data.transcript.segments, steps = data.steps, feed = [];
  let shown = 0, step = 0;
  const show = () => {
    render({ live: true, template: data.template, transcript: { segments: lines.slice(0, shown) }, result: steps[step].result, feed, progress: shown / lines.length });
    $("lines").scrollTop = $("lines").scrollHeight;
  };
  const tick = () => {
    if (live !== run) return;
    if (shown >= lines.length) { stopLive(true); return; }
    const line = lines[shown++];
    $("lines").append(lineRow(line, false, true));
    $("lines").scrollTop = $("lines").scrollHeight;
    $("clock").textContent = clock(line.timeSeconds);
    if (steps[step + 1] && steps[step + 1].upTo <= shown) {
      step++;
      for (const c of steps[step].changed) { const at = feed.findIndex((f) => f.id === c.id); if (at >= 0) feed.splice(at, 1); } // one row per item
      feed.unshift(...steps[step].changed.slice().reverse());
      show();
      for (const c of steps[step].changed) { const node = document.querySelector(`[data-task="${CSS.escape(c.id)}"]`); if (node) node.classList.add("flash"); }
    }
    const gap = shown < lines.length ? (lines[shown].timeSeconds - line.timeSeconds) * 1000 / Number($("speed").value) : 600;
    run.timer = setTimeout(tick, Math.max(60, Math.min(900, gap)));
  };
  show();
  run.timer = setTimeout(tick, 400);
}

async function load(id) {
  $("verdict").replaceChildren(el("h2", { text: "Reading the visit…" }));
  $("verdict").dataset.state = "";
  $("checklist").replaceChildren(); $("lines").replaceChildren(); $("timing").textContent = "";
  $("metrics").replaceChildren(); $("evidence").hidden = true; $("sub").textContent = "";
  $("twin").hidden = true;
  try {
    current = null;
    const res = await fetch(`/api/visits/${encodeURIComponent(id)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "The visit could not be read.");
    if ($("visit").value !== id) return; // another visit was chosen meanwhile
    current = data;
    render(data);
    renderEvidence(data);
    listen(id);
    $("plan-link").href = `plan.html?visit=${encodeURIComponent(id)}`;
    // the 3D model, if this visit has a floor plan; a tapped pin opens its item
    import("./twin.js").then((twin) => twin.mountTwin($("twin"), id, jumpTo)).catch(() => {});
    const item = new URLSearchParams(location.search).get("item");
    if (item) setTimeout(() => jumpTo(item), 300);
  } catch (error) {
    $("verdict").replaceChildren(el("h2", { text: "This visit could not be read." }), el("div", { class: "sub", text: error.message }));
  }
}

(async () => {
  const { visits } = await (await fetch("/api/visits")).json();
  const select = $("visit");
  $("mark").append(brand(32, true));
  select.replaceChildren(...visits.map((v) => el("option", { value: v.id, text: v.name })));
  select.addEventListener("change", () => { stopLive(false); load(select.value); });
  $("play").addEventListener("click", () => (live ? stopLive(true) : playLive(select.value)));
  $("say").addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = $("say-text").value.trim(), id = select.value;
    if (!text || !id || live) return;
    $("say-text").value = "";
    $("timing").textContent = "Working it out…";
    const res = await fetch(`/api/visits/${encodeURIComponent(id)}/text`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, speaker: $("say-who").value }) });
    if (!res.ok) $("timing").textContent = (await res.json().catch(() => ({}))).error || "The line could not be added.";
  });
  $("new").addEventListener("click", async () => {
    stopLive(false);
    const res = await fetch("/api/visits", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: `Visit ${new Date().toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}` }) });
    if (!res.ok) return;
    const visit = await res.json();
    select.append(el("option", { value: visit.id, text: visit.name }));
    select.value = visit.id;
    load(visit.id);
  });
  const wanted = new URLSearchParams(location.search).get("visit"), seeded = visits.filter((v) => v.seeded);
  if (visits.length) {
    select.value = visits.some((v) => v.id === wanted) ? wanted : (seeded.at(-1) || visits.at(-1)).id;
    if (new URLSearchParams(location.search).get("play")) playLive(select.value); else load(select.value); // the demo from the start page
  }
})();
