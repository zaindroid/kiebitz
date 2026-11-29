// Kiebitz web app. Zero dependencies.
//   node --env-file=.env server.mjs        then open http://localhost:8787
import { createServer } from "node:http";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createDecider } from "./core/decide.mjs";
import { createGenerator } from "./core/generate.mjs";
import { runLive } from "./core/live.mjs";
import { createStore, transcriptOf, parseLines } from "./core/store.mjs";
import { createListener } from "./core/listen.mjs";
import { createSpeaker } from "./core/speak.mjs";
import { parseChat, unzip, createWhatsApp, signedByVonage, sameSecret, missingReply, messageReply, messageFacts, unfitMessage, greeting, bookingLines, nextThings, askBack, pickOption, meantOption } from "./core/whatsapp.mjs";
import { sniff } from "./core/uploads.mjs";
import { createLinks, createVerifier } from "./core/homeowner.mjs";
import { createHash } from "node:crypto";
import { svgPolygons, findRooms, planFigure, tracedFigure, isRoom } from "./twin/plan.mjs";
import { authorFigure, forTheApp } from "./twin/author.mjs";
import { buildTwin } from "./twin/build-twin.mjs";
import { planPins, suggestCorners, readPlan } from "./core/pins.mjs";
import { nodeVectoriser } from "./core/vector.mjs";
import { createRunLog } from "./core/runlog.mjs";
import { createPositions, locate, outlineOf, SOURCES } from "./core/position.mjs";
import { scanFigure, SCAN_MAX } from "./core/scan.mjs";
import { roomFromTalk, pinOfPhoto } from "./core/whereabouts.mjs";
import { scoreVisit } from "./core/score.mjs";
import { createEngine } from "./core/engine.mjs";
import { checkUpload, LIMITS } from "./core/uploads.mjs";
import { flatten } from "./core/checklist.mjs";
import { analysePhoto } from "./core/photos.mjs";
import { pool } from "./core/decide.mjs";
import { photosOf } from "./core/store.mjs";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".webm": "audio/webm", ".ogg": "audio/ogg", ".wav": "audio/wav", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".webmanifest": "application/manifest+json" };
const SECURITY = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "SAMEORIGIN",
  "content-security-policy": "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self'; script-src 'self'; frame-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'self'",
};
const fail = (status, message) => Object.assign(new Error(message), { status, plain: true });

/**
 * A rate limit per IP address: so many requests in each minute, counted separately per group of routes.
 * Returns a function (ip, group, max) -> seconds to wait, or 0 when the request may go ahead.
 */
export function createLimiter({ windowMs = 60000, now = () => Date.now() } = {}) {
  const seen = new Map(); // "group ip" -> {count, until}
  const sweep = setInterval(() => { const t = now(); for (const [key, slot] of seen) if (slot.until <= t) seen.delete(key); }, windowMs);
  sweep.unref?.();
  return (ip, group, max) => {
    const key = `${group} ${ip}`, t = now();
    let slot = seen.get(key);
    if (!slot || slot.until <= t) seen.set(key, (slot = { count: 0, until: t + windowMs }));
    slot.count++;
    return slot.count > max ? Math.max(1, Math.ceil((slot.until - t) / 1000)) : 0;
  };
}
// POST requests a minute, per IP. The routes that send a text message or check a code are much tighter.
// A phone that is being tracked reports where it is a few times a second, so positions have their own count.
export const LIMITS_PER_MINUTE = { post: 120, code: 6, webhook: 600, position: 900 };

/** The whole request body, or a 413 as soon as it grows past the limit. */
export function readBody(req, limit) {
  return new Promise((done, reject) => {
    const chunks = [];
    let size = 0, over = false;
    req.on("data", (chunk) => {
      if (over) return;
      size += chunk.length;
      if (size > limit) { over = true; chunks.length = 0; reject(fail(413, `The request is too large. The limit is ${Math.round(limit / 1024 / 1024 * 10) / 10} MB.`)); req.resume(); return; }
      chunks.push(chunk);
    });
    req.on("end", () => { if (!over) done(Buffer.concat(chunks)); });
    req.on("error", () => reject(fail(400, "The request could not be read.")));
  });
}
const readJson = async (req, limit = 256 * 1024) => {
  const body = await readBody(req, limit);
  try { const value = JSON.parse(body.toString("utf8") || "{}"); if (value && typeof value === "object") return value; } catch { /* falls through */ }
  throw fail(400, "The request is not valid JSON.");
};

// What stays reachable without the access key: the homeowner page with its files, and the webhooks.
const OPEN_PATHS = /^\/(webhooks\/|h\/[A-Za-z0-9_-]{1,64}$|api\/h\/|api\/health$|(home\.js|dom\.js|icons\.js|styles\.css|visit\.css)$)/;

export function createApp({ authorPlan = null, decide, generate = null, listen = null, speak = null, whatsapp = null, signatureSecret = "", webhookSecret = "", verifier = null, publicBase = "", vectorise = null, runlog = null, answersDir = join(ROOT, "data", "answers"), perMinute = LIMITS_PER_MINUTE, trustProxy = false, samplesDir = join(ROOT, "data", "samples"), dataDir = join(ROOT, "data", "reonic"), visitsDir = join(ROOT, "data", "visits"), publicDir = join(ROOT, "public"), templateFile = "checklist.example.en.json" , accessKey = ""}) {
  const template = JSON.parse(readFileSync(join(dataDir, templateFile), "utf8"));
  const store = createStore({ dir: visitsDir, seedDir: dataDir });
  const items = flatten(template), partIds = new Set(items.filter((i) => i.type === "Image").flatMap((i) => i.parts.map((p) => p.id)));
  // every photo is looked at once; the result is kept for as long as the server runs (and in the disk cache)
  const seen = new Map();
  const look = (visit, source) => {
    const key = `${visit.id}/${source.id}`;
    if (!seen.has(key)) {
      const run = analysePhoto({ buf: store.readFile(visit.id, source.file), mime: source.mime, items, decide, generate, chosenPartId: source.slot || null, info: { visit: visit.id } })
        .then((found) => ({ sourceId: source.id, file: source.file, origin: source.origin, ...found }));
      run.catch(() => seen.delete(key));
      seen.set(key, run);
    }
    return seen.get(key);
  };
  // a photo the installer marked as not right counts as unusable, whatever the check said
  const marked = (source, photo) => (source.unfit ? { ...photo, usable: false, problems: [{ id: "marked", text: source.unfit.reason }], reason: source.unfit.reason, read: null, marked: true } : photo);
  const extras = async (visit) => ({ photos: await pool(photosOf(visit).map((source) => () => look(visit, source).then((photo) => marked(source, photo))), 3), signatures: visit.signatures || {} });
  // notices: something arrived from outside (a WhatsApp message), told to the pages that have the visit open
  const watchers = new Map();
  const notify = (id, notice) => { for (const tell of watchers.get(id) || []) tell(notice); };
  const watch = (id, tell) => { if (!watchers.has(id)) watchers.set(id, new Set()); watchers.get(id).add(tell); return () => watchers.get(id)?.delete(tell); };
  const engine = createEngine({ store, template, decide, generate, extras, onChange: runlog ? (event) => runlog.change(event) : null });
  // the hand-written answer keys of the recorded visits, by visit id
  const keys = new Map();
  if (existsSync(answersDir)) for (const f of readdirSync(answersDir).filter((f) => f.endsWith(".json"))) { try { const key = JSON.parse(readFileSync(join(answersDir, f), "utf8")); if (key.visit) keys.set(key.visit, key); } catch { /* a broken key is left out */ } }
  const lives = new Map(); // visit id -> promise of its live steps, worked out once
  const positions = createPositions();
  const hazardsOf = (visit) => { const data = engine.peek(visit.id); return data ? planPins({ figure: visit.plan.figure, result: data.result, manual: visit.plan.manual }).hazards : []; };
  // Puts the person at a place on the plan and tells the open pages. A hazard within 1.5 m is reported
  // once per visit, under `alert`; `near` always lists the ones that are close right now.
  const told = new Map();
  function place(visit, x, y, more) {
    const where = locate(visit.plan.figure, hazardsOf(visit), x, y);
    if (!told.has(visit.id)) told.set(visit.id, new Set());
    const alert = where.near.filter((h) => !told.get(visit.id).has(h.id));
    for (const h of alert) told.get(visit.id).add(h.id);
    return positions.set(visit.id, { ...where, alert, heading_deg: null, accuracy: null, reason: null, ...more });
  }
  const forget = (id) => { positions.clear(id); told.delete(id); };
  const quiet = (error) => console.error(error.message || error);
  // What was just said can tell where they are: one closed question over the last lines (see whereabouts.mjs).
  async function afterTalk(id) {
    const visit = store.get(id);
    if (!visit.plan) return;
    const found = await roomFromTalk({ figure: visit.plan.figure, segments: transcriptOf(visit).segments, decide, info: { visit: id } });
    if (!found || positions.get(id).last?.room === found.room.id) return; // already in that room: a finer position is not thrown away
    place(visit, found.room.labelAt.x, found.room.labelAt.y, { source: "conversation", accuracy: 2, reason: { kind: "line", ...found.line, sure: found.p } });
  }
  // A photo that was accepted into a slot was taken where that slot's pin is.
  function afterPhoto(id, file) {
    const visit = store.get(id), data = engine.peek(id);
    if (!visit.plan || !data) return;
    const hit = pinOfPhoto(planPins({ figure: visit.plan.figure, result: data.result, manual: visit.plan.manual }).pins, data.result.slots, file);
    if (hit) place(visit, hit.pin.x, hit.pin.y, { source: "photo", accuracy: 1, reason: { kind: "photo", file, slot: hit.slot.label.split(": ").pop() } });
  }
  const links = createLinks({ store, verifier: verifier || createVerifier({}) });
  /** What the homeowner is asked for: the required photo slots that are still open, with why. */
  const wanted = (data) => Object.values(data.result.slots || {}).filter((slot) => !slot.hidden && slot.required && slot.state !== "filled")
    .map((slot) => ({ id: slot.id, label: slot.label.split(": ").pop(), state: slot.state, reason: slot.reason }));

  const send = (res, status, body, type = "application/json") => {
    res.writeHead(status, { ...SECURITY, "content-type": type, "cache-control": "no-store" });
    res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };

  // ---- WhatsApp ----
  /** One message with what came attached to it -> sources of the visit. Returns what was added. */
  async function takeMessage(id, { sender, at, text, media, uuid = null }) {
    const added = { messages: 0, photos: 0, voice: 0, skipped: 0 };
    const extra = { sentAt: at, ...(uuid ? { uuid } : {}) };
    if (text) { store.addLines(id, [{ speaker: sender, text }], { kind: "message", origin: "whatsapp", extra }); added.messages++; }
    if (media) {
      const type = sniff(media);
      if (type?.kind === "photo" && media.length <= LIMITS.photo) { store.addFile(id, media, type, { origin: "whatsapp", extra: { sender, ...extra } }); added.photos++; }
      else if (type?.kind === "audio" && media.length <= LIMITS.audio && listen && ["audio/ogg", "audio/wav"].includes(type.mime)) { // a voice message: written down, then a message like any other
        const heard = await listen(media, type.mime);
        if (heard.text) { store.addLines(id, [{ speaker: sender, text: heard.text }], { kind: "message", origin: "whatsapp-voice", extra }); added.voice++; } else added.skipped++;
      } else added.skipped++;
    }
    return added;
  }
  async function importChat(req, id) {
    const body = await readBody(req, 60 * 1024 * 1024);
    let files = [], chat;
    if (body.length > 4 && body.readUInt32LE(0) === 0x04034b50) {
      files = unzip(body);
      chat = files.find((f) => /_chat\.txt$/i.test(f.name)) || files.find((f) => /\.txt$/i.test(f.name));
      if (!chat) throw fail(400, "There is no chat text in this zip.");
      chat = chat.data;
    } else chat = body;
    if (chat.length > LIMITS.text) throw fail(413, "The chat text is too large. The limit is 2 MB.");
    checkUpload(chat, "text");
    const messages = parseChat(chat.toString("utf8")).slice(0, 5000);
    if (!messages.length) throw fail(400, "No messages were found in this chat export.");
    const total = { messages: 0, photos: 0, voice: 0, skipped: 0 };
    for (const msg of messages) {
      const media = msg.attachment ? files.find((f) => f.name === msg.attachment)?.data : null;
      if (msg.attachment && !media) total.skipped++;
      const added = await takeMessage(id, { ...msg, media });
      for (const k of Object.keys(total)) total[k] += added[k];
    }
    return total;
  }
  /** A webhook is taken only when Vonage signed it, or when it carries the shared secret in its address. */
  const fromVonage = (req, url, body) => signedByVonage(req.headers.authorization, body, signatureSecret) || sameSecret(url.searchParams.get("key"), webhookSecret);
  const listed = new Map(); // visit id -> the open items the last reply listed
  // the floor plan is asked for on WhatsApp for as long as the visit has neither a plan nor a photo of one
  const PLAN = { id: "plan", kind: "photo", label: "Floor plan of the house (a paper plan is fine)" };
  const wantPlan = (id) => { const v = store.get(id); return !v.plan && !v.planPhoto ? [PLAN] : []; };
  const keepAsPlan = (id, file) => { // a photo that is the floor plan: no longer one of the checklist photos, and ready for the plan page
    const v = store.get(id), source = v.sources.find((x) => x.file === file);
    if (!source) return false;
    source.kind = "plan";
    store.update(id, { sources: v.sources, planPhoto: { file, mime: source.mime } });
    seen.delete(`${id}/${source.id}`);
    return true;
  };
  // a question the assistant asked back on WhatsApp and is waiting on: visit id -> {kind, label, options, file, until}
  const pending = new Map();
  const optionsFor = (blocker) => { // the fixed answers of a checklist question, or null when it is free text
    const item = items.find((i) => i.id === blocker.id);
    if (item?.type === "Radio") return item.parts.map((p) => ({ label: String(p.text).replace(/<[^>]+>|\*\*/g, "").trim() }));
    if (items.some((i) => i.type === "Checkbox" && i.parts.some((p) => p.id === blocker.id))) return [{ label: "Yes" }, { label: "No" }];
    return null;
  };
  // a question with answers: as buttons to tap where WhatsApp takes them, else as a numbered list to answer with the number
  const askChoices = async (to, hello, question, options) => {
    if (options?.length && whatsapp.sendChoices) {
      try { const sent = await whatsapp.sendChoices(to, [hello, question].filter(Boolean).join("\n\n"), options); if (sent?.sent) return sent; } catch (error) { quiet(error); }
    }
    return whatsapp.send(to, [hello, askBack(question, options)].filter(Boolean).join("\n\n"));
  };
  async function inbound(req, url) {
    const body = await readBody(req, 256 * 1024);
    if (!fromVonage(req, url, body)) throw fail(401, "This request is not signed.");
    let msg;
    try { msg = JSON.parse(body.toString("utf8")); } catch { throw fail(400, "The request is not valid JSON."); }
    const visit = msg?.channel === "whatsapp" || !msg?.channel ? store.byPhone(msg?.from) : null;
    if (!visit) return { ignored: true }; // a number that is not linked to a visit
    const uuid = String(msg.message_uuid || "").slice(0, 80);
    if (uuid && visit.sources.some((x) => x.uuid === uuid)) return { ignored: true }; // delivered twice
    const sender = String(msg.profile?.name || "Customer").slice(0, 60), at = String(msg.timestamp || new Date().toISOString()).slice(0, 40);
    const mediaUrl = msg.message_type === "image" ? msg.image?.url : msg.message_type === "audio" ? msg.audio?.url : null;
    const media = mediaUrl && whatsapp ? await whatsapp.fetchMedia(mediaUrl, msg.message_type === "image" ? LIMITS.photo : LIMITS.audio) : null;
    // a tapped button or list entry arrives as a reply with the id of the option; it counts as written text
    const tapped = msg.message_type === "reply" || msg.message_type === "button" ? (msg.reply || msg.button || {}) : null;
    const tappedOption = /^opt:(\d{1,2})$/.exec(String(tapped?.id ?? tapped?.payload ?? ""))?.[1] || "";
    const wrote = msg.message_type === "text" || !!tapped;
    let text = (tapped ? tappedOption || String(tapped.title ?? tapped.text ?? "") : msg.message_type === "text" ? String(msg.text ?? "") : String(msg.image?.caption ?? "")).trim();
    const greeted = !!visit.greetedAt || visit.sources.some((x) => /^whatsapp/.test(x.origin || ""));
    const before = (engine.peek(visit.id) || await engine.get(visit.id).catch(() => null))?.result || null, had = new Set(visit.sources.map((x) => x.id));

    // is this the answer to a question the assistant asked back?
    const wait = pending.get(visit.id), live = wait && wait.until > Date.now() && wrote && text ? wait : null;
    pending.delete(visit.id);
    if (tapped && !live) text = String(tapped.title ?? tapped.text ?? "").trim(); // a button of a question that is no longer waiting: take its words
    let file = null, added = null, did = "";
    if (live?.kind === "slot") { // "which photo is it?"
      const choice = pickOption(live.options, text);
      if (choice) {
        const source = visit.sources.find((x) => x.file === live.file);
        if (choice.id === "plan" && source) { keepAsPlan(visit.id, live.file); did = "✅ Floor plan"; added = { messages: 0, photos: 1, voice: 0, skipped: 0 }; text = ""; }
        else if (choice.id && source) { source.slot = choice.id; store.update(visit.id, { sources: visit.sources }); seen.delete(`${visit.id}/${source.id}`); file = live.file; added = { messages: 0, photos: 1, voice: 0, skipped: 0 }; text = ""; }
        else { if (whatsapp) whatsapp.send(msg.from, "No problem, thanks.").catch(quiet); return { ok: true, visit: visit.id, messages: 0, photos: 0, voice: 0, skipped: 0 }; }
      }
    } else if (live?.kind === "ask") { // "please pick one" or "please reply with just the answer"
      const choice = live.options ? pickOption(live.options, text) : { label: text };
      if (choice) text = `${live.label}: ${choice.label}${/[.!?]$/.test(choice.label) ? "" : "."}`;
    }
    if (!added) {
      added = await takeMessage(visit.id, { sender, at, text, media, uuid });
      if (!added.messages && !added.photos && !added.voice) return { ignored: true };
      file = added.photos ? store.get(visit.id).sources.find((x) => !had.has(x.id) && x.file)?.file || null : null;
      if (file && /floor ?plan|grundriss/i.test(text) && wantPlan(visit.id).length && keepAsPlan(visit.id, file)) { did = "✅ Floor plan"; file = null; } // the caption says what it is
    }
    // answer with what this message did; when it could not be placed, ask back with a few numbered choices
    engine.touch(visit.id).then(async () => {
      let data = engine.peek(visit.id);
      if (!data) return null;
      // words that filled nothing are read once more, generously, against the questions that are open
      if (!file && !did && text && !/^\s*(list|status|what is missing|\?)\s*$/i.test(text) && !messageFacts({ before, after: data.result }).noted.length) {
        const asks = nextThings(data.result, 12).filter((b) => b.kind !== "photo").slice(0, 5).map((b) => ({ label: b.label.split(": ").pop().replace(/[?.]+$/, ""), options: optionsFor(b) }));
        const meant = await meantOption({ text, asks, decide, info: { visit: visit.id } }).catch(() => null);
        if (meant) {
          store.addLines(visit.id, [{ speaker: sender, text: `${meant.ask.label}: ${meant.option.label}.` }], { kind: "message", origin: "whatsapp", extra: { sentAt: at } });
          await engine.touch(visit.id);
          data = engine.peek(visit.id) || data;
        }
      }
      const first = !greeted; // their first message: say who is answering
      if (first) store.update(visit.id, { greetedAt: new Date().toISOString() });
      const open = data.result.verdict.blockers.map((b) => b.id).join(","), repeat = !first && listed.get(visit.id) === open;
      listed.set(visit.id, open);
      const facts = messageFacts({ before, after: data.result, file });
      notify(visit.id, { source: "whatsapp", sender, kind: did ? "plan" : file ? "photo" : added.voice ? "voice" : "text", text: text.slice(0, 200), file, ...facts });
      if (!whatsapp) return null;
      const hello = first ? `Hi ${sender.split(/\s+/)[0]}, this is the assistant of your installer.` : "";
      const more = wantPlan(visit.id), next = nextThings(data.result, 8, more), until = Date.now() + 15 * 60 * 1000;
      if (did) return whatsapp.send(msg.from, messageReply({ before, after: data.result, repeat: false, hello, more, did }));
      if (file && !facts.fits && facts.usable !== false) { // a photo the check could not place: let the sender say what it shows
        const options = [...next.filter((b) => b.kind === "photo").slice(0, 3).map((b) => ({ id: b.id, label: b.label.split(": ").pop().replace(/\s*\(.*\)$/, "") })), { id: null, label: "None of these" }];
        if (options.length > 1) { pending.set(visit.id, { kind: "slot", file, options, until }); return askChoices(msg.from, hello, "Thanks for the photo. Which one is it?", options); }
      }
      if (!file && !did && text && !facts.noted.length && !/^\s*(list|status|what is missing|\?)\s*$/i.test(text)) { // words that answered nothing: ask one question properly
        const ask = next.find((b) => b.kind !== "photo");
        if (ask) {
          const label = ask.label.split(": ").pop().replace(/[?.]+$/, ""), options = optionsFor(ask);
          pending.set(visit.id, { kind: "ask", label, options, until });
          return askChoices(msg.from, hello, `I could not match that to the checklist. ${label}?`, options);
        }
      }
      return whatsapp.send(msg.from, messageReply({ before, after: data.result, file, text, repeat, hello, more }));
    }).catch((error) => console.error(error.message || error));
    return { ok: true, visit: visit.id, ...added };
  }

  /** A line, several lines, or a whole transcript, as JSON or as plain text. */
  async function addText(req, id) {
    const body = await readBody(req, LIMITS.text);
    checkUpload(body, "text");
    const type = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase(), raw = body.toString("utf8");
    let lines, origin = "typed";
    if (type === "application/json") {
      let json;
      try { json = JSON.parse(raw); } catch { throw fail(400, "The request is not valid JSON."); }
      const segments = json?.transcript?.segments || json?.segments || json?.lines;
      if (Array.isArray(segments)) lines = segments.map((s) => ({ speaker: s?.speaker, text: s?.text, timeSeconds: typeof s?.timeSeconds === "number" ? s.timeSeconds : undefined }));
      else lines = parseLines(String(json?.text ?? ""), json?.speaker ? String(json.speaker) : undefined, !json?.speaker); // the speaker is given: keep the text whole
      if (json?.origin === "spoken") origin = "spoken";
    } else lines = parseLines(raw);
    return store.addLines(id, lines.slice(0, 5000), { origin });
  }

  const routes = [
    ["GET", /^\/api\/health$/, async (req, res) => send(res, 200, { ok: true })],
    // how we know: what the models were asked per visit, and how the result compares with the answer key
    ["GET", /^\/api\/stats$/, async (req, res) => {
      const totals = runlog ? await runlog.totals() : {};
      const none = { requests: 0, cached: 0, ms: 0, tokens: 0, changes: 0 };
      const visits = store.list().map((v) => {
        const data = engine.peek(v.id), key = keys.get(v.id);
        const { rows, ...score } = data && key ? scoreVisit(data.result, key) : {};
        return { visit: v.id, name: v.name, ...(totals[v.id] || none), seconds: +(((totals[v.id] || none).ms) / 1000).toFixed(1), score: data && key ? score : null };
      });
      const sum = (k) => Object.values(totals).reduce((n, t) => n + (t[k] || 0), 0);
      send(res, 200, { store: runlog?.store || "none", visits, total: { requests: sum("requests"), cached: sum("cached"), seconds: +(sum("ms") / 1000).toFixed(1), tokens: sum("tokens"), changes: sum("changes") } });
    }],
    ["GET", /^\/api\/visits$/, async (req, res) => send(res, 200, { visits: store.list() })],
    ["POST", /^\/api\/visits$/, async (req, res) => {
      const json = await readJson(req);
      const visit = store.create({ name: json.name, phone: json.phone });
      send(res, 201, { id: visit.id, name: visit.name });
    }],
    // a booking from the website where the customer booked: it opens the visit, brings what the customer
    // already answered there, and greets them on WhatsApp with what they can send before the visit
    ["POST", /^\/api\/bookings$/, async (req, res) => {
      const json = await readJson(req), name = String(json.name || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 60);
      const job = String(json.job || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 40);
      const visit = store.create({ name: [job, name].filter(Boolean).join(", ") || "Booked visit", phone: json.phone });
      const date = String(json.date || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 60); // the appointment, as the booking site words it
      const lines = bookingLines({ name, answers: json.answers, notes: [date ? `The visit is booked for ${date}.` : "", json.notes || ""].filter(Boolean).join("\n") });
      if (lines.length) store.addLines(visit.id, lines, { origin: "booking" });
      store.update(visit.id, { customer: name || null, appointment: date || null });
      let greeted = false;
      if (visit.phone && whatsapp && json.greet !== false) {
        const data = await engine.get(visit.id);
        greeted = !!(await whatsapp.send(visit.phone, greeting(name, data.result, { date, more: wantPlan(visit.id) })).catch((error) => { quiet(error); return null; }))?.sent;
        if (greeted) { store.update(visit.id, { greetedAt: new Date().toISOString() }); listed.set(visit.id, data.result.verdict.blockers.map((b) => b.id).join(",")); }
      } else engine.touch(visit.id);
      send(res, 201, { id: visit.id, name: visit.name, lines: lines.length, greeted });
    }],
    ["GET", /^\/api\/visits\/([a-z0-9-]+)$/, async (req, res, [id]) => send(res, 200, await engine.get(id))],
    ["POST", /^\/api\/visits\/([a-z0-9-]+)\/text$/, async (req, res, [id]) => {
      store.get(id);
      const added = await addText(req, id);
      engine.touch(id);
      afterTalk(id).catch(quiet);
      send(res, 201, { added: added.map((s) => ({ id: s.id, timeSeconds: s.timeSeconds, speaker: s.speaker, text: s.text })) });
    }],
    ["POST", /^\/api\/visits\/([a-z0-9-]+)\/photo$/, async (req, res, [id], url) => {
      store.get(id);
      const body = await readBody(req, LIMITS.photo);
      const slot = url.searchParams.get("slot"); // the slot the person picked, if they picked one
      if (slot && !partIds.has(slot)) throw fail(400, "Unknown photo slot.");
      const source = store.addFile(id, body, checkUpload(body, "photo"), { extra: slot ? { slot } : {} });
      engine.touch(id).then(() => afterPhoto(id, source.file)).catch(quiet);
      send(res, 201, { id: source.id, file: source.file });
    }],
    // a signature drawn on the device. Taken only when everything else in its segment is done.
    ["POST", /^\/api\/visits\/([a-z0-9-]+)\/signature\/([a-z0-9-]+)$/, async (req, res, [id, itemId]) => {
      const visit = store.get(id), item = items.find((i) => i.id === itemId && i.type === "Signature");
      if (!item) throw fail(404, "Unknown signature.");
      const body = await readBody(req, 1024 * 1024);
      if (checkUpload(body, "photo").ext !== "png") throw fail(415, "A signature is sent as a PNG.");
      const state = (await engine.get(id)).result.signatures?.[itemId]?.state;
      if (state !== "ready" && state !== "signed") throw fail(409, "This part is not ready to sign yet.");
      const name = String(new URL(req.url, "http://localhost").searchParams.get("name") || "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 80);
      const file = store.writeExtra(id, body, "png");
      store.update(id, { signatures: { ...(visit.signatures || {}), [itemId]: { file, at: new Date().toISOString(), ...(name ? { name } : {}) } } });
      engine.touch(id);
      send(res, 201, { file });
    }],
    ["GET", /^\/api\/visits\/([a-z0-9-]+)\/files\/([a-f0-9]{20}\.[a-z0-9]{2,4})$/, async (req, res, [id, name]) => {
      const path = store.filePath(id, name);
      if (!path) throw fail(404, "Not found.");
      res.writeHead(200, { ...SECURITY, "content-type": TYPES[extname(path)] || "application/octet-stream", "cache-control": "private, max-age=3600" });
      res.end(readFileSync(path));
    }],
    // the installer says a photo is not right: it no longer counts, and whoever sent it on WhatsApp is asked to send it again
    ["POST", /^\/api\/visits\/([a-z0-9-]+)\/files\/([a-f0-9]{20}\.[a-z0-9]{2,4})\/unfit$/, async (req, res, [id, name]) => {
      const visit = store.get(id), source = visit.sources.find((s) => s.kind === "photo" && s.file === name);
      if (!source) throw fail(404, "Not found.");
      const json = await readJson(req);
      const reason = String(json.reason || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 200) || "It does not show what is needed.";
      const slot = Object.values(engine.peek(id)?.result.slots || {}).find((s) => s.photos.some((p) => p.file === name));
      source.unfit = { reason, at: new Date().toISOString() };
      store.update(id, { sources: visit.sources });
      engine.touch(id);
      let told = false;
      if (source.origin === "whatsapp" && visit.phone && whatsapp) told = !!(await whatsapp.send(visit.phone, unfitMessage(slot?.label, reason)).catch((error) => { quiet(error); return null; }))?.sent;
      send(res, 200, { ok: true, told });
    }],
    ["GET", /^\/api\/visits\/([a-z0-9-]+)\/events$/, async (req, res, [id]) => { // server-sent events: one message per change
      store.get(id);
      res.writeHead(200, { ...SECURITY, "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive", "x-accel-buffering": "no" });
      const write = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      write("hello", { version: engine.peek(id)?.version || 0 });
      const off = engine.subscribe(id, (event) => write("result", event));
      const offPosition = positions.subscribe(id, (position) => write("position", position || { cleared: true }));
      const offNotice = watch(id, (notice) => write("notice", notice));
      const beat = setInterval(() => res.write(": still here\n\n"), 25000);
      req.on("close", () => { off(); offPosition(); offNotice(); clearInterval(beat); });
    }],
    // the floor plan: a photo, its four corners, the flattened picture, and the 3D model made from it
    ["POST", /^\/api\/visits\/([a-z0-9-]+)\/plan\/photo$/, async (req, res, [id]) => {
      store.get(id);
      const body = await readBody(req, LIMITS.photo), type = checkUpload(body, "photo");
      const file = store.writeExtra(id, body, type.ext);
      store.update(id, { planPhoto: { file, mime: type.mime } });
      send(res, 201, { file, ...(await suggestCorners({ buf: body, mime: type.mime, generate, info: { visit: id } })) });
    }],
    ["POST", /^\/api\/visits\/([a-z0-9-]+)\/plan$/, async (req, res, [id], url) => {
      store.get(id);
      if (!vectorise) throw fail(503, "The vector model is not set up on this server.");
      const body = await readBody(req, LIMITS.photo), type = checkUpload(body, "photo");
      const widthMetres = Math.min(200, Math.max(1, Number(url.searchParams.get("width")) || 10));
      let labels = [];
      try { labels = JSON.parse(url.searchParams.get("labels") || "[]"); } catch { /* no labels */ }
      labels = (Array.isArray(labels) ? labels : []).filter((l) => typeof l?.name === "string" && Number.isFinite(l.x) && Number.isFinite(l.y)).slice(0, 30).map((l) => ({ name: l.name.slice(0, 40), x: l.x, y: l.y }));
      // With a figure writer, the model is written with figure-kit by a vision model and checked by the kit.
      // That takes minutes, so it is built in the background: the answer comes at once, and GET /plan tells
      // when the model is there. If writing fails, the quick reading below is used instead.
      const quick = async () => {
      const [svg, read] = await Promise.all([vectorise(`data:${type.mime};base64,${body.toString("base64")}`, { visit: id }), readPlan({ buf: body, mime: type.mime, generate, info: { visit: id } })]);
      const traced = svgPolygons(svg), { width, height } = traced;
      const scaled = ([x0, y0, x1, y1]) => [x0 * width, y0 * height, x1 * width, y1 * height];
      const figure = read.rooms.length >= 2
        ? planFigure({ width, height, widthMetres, title: store.get(id).name, names: read.rooms.map((r) => r.name), openings: read.doors.map(scaled),
          rooms: read.rooms.map((r) => { const [x0, y0, x1, y1] = scaled(r.box); return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]; }) })
        : planFigure({ ...traced, rooms: findRooms(traced), widthMetres, labels, title: store.get(id).name });
      figure.doorways.read = read.rooms.length >= 2;
      return figure;
      };
      const keep = (figure) => { store.update(id, { plan: { figure, manual: {}, at: new Date().toISOString() }, planBuild: null }); return figure; };
      const answer = (figure) => ({ rooms: figure.parts.filter(isRoom).map((p) => ({ id: p.id, name: p.name, size: p.role })), ...(figure.doorways ? { doorways: figure.doorways } : {}) });
      if (!authorPlan) return send(res, 201, answer(keep(await quick())));
      store.update(id, { planBuild: { state: "building", at: new Date().toISOString() } });
      send(res, 202, { building: true });
      (async () => {
        try { keep(await authorPlan({ buf: body, mime: type.mime, widthMetres, title: store.get(id).name, info: { visit: id } })); }
        catch (error) {
          quiet(error);
          try { keep(await quick()); }
          catch (again) { quiet(again); store.update(id, { planBuild: { state: "failed", error: again.plain ? again.message : "The model could not be made from this plan.", at: new Date().toISOString() } }); }
        }
        engine.touch(id).catch(quiet);
      })();
    }],
    // a 3D scan of the house (OBJ or PLY from a scanner app) instead of a paper plan: the model is in real metres
    ["POST", /^\/api\/visits\/([a-z0-9-]+)\/scan$/, async (req, res, [id], url) => {
      const visit = store.get(id), up = url.searchParams.get("up");
      const body = await readBody(req, SCAN_MAX);
      const { figure, info } = scanFigure(body, { up: ["x", "y", "z"].includes(up) ? up : null, title: visit.name });
      store.update(id, { plan: { figure, manual: {}, source: "scan", info, at: new Date().toISOString() } });
      forget(id);
      send(res, 201, { ...info, rooms: figure.parts.filter(isRoom).map((p) => ({ id: p.id, name: p.name, size: p.role })) });
    }],
    // rooms traced corner by corner with the phone's camera: {rooms: [{name, points}]} in metres
    ["POST", /^\/api\/visits\/([a-z0-9-]+)\/plan\/trace$/, async (req, res, [id]) => {
      const visit = store.get(id), json = await readJson(req, 64 * 1024);
      const figure = tracedFigure(json.rooms, { title: visit.name });
      store.update(id, { plan: { figure, manual: {}, source: "trace", at: new Date().toISOString() } });
      forget(id);
      send(res, 201, { rooms: figure.parts.filter(isRoom).map((p) => ({ id: p.id, name: p.name, size: p.role })) });
    }],
    // a room's name: a scan has none, and the pins are placed by them ("Hall", "Boiler room", "Stairs")
    ["POST", /^\/api\/visits\/([a-z0-9-]+)\/plan\/room$/, async (req, res, [id]) => {
      const visit = store.get(id), json = await readJson(req, 2048);
      if (!visit.plan) throw fail(404, "This visit has no floor plan yet.");
      const name = String(json.name ?? "").replace(/[<>\u0000-\u001f]/g, "").trim().slice(0, 40);
      const part = visit.plan.figure.parts.find((p) => p.id === json.id && isRoom(p));
      if (!part || !name) throw fail(400, "Give a room of this plan and a name for it.");
      part.name = name;
      store.update(id, { plan: { ...visit.plan } });
      send(res, 200, { id: part.id, name });
    }],
    ["GET", /^\/api\/samples\/scan\.obj$/, async (req, res) => {
      const file = join(samplesDir, "scan.obj");
      if (!existsSync(file)) throw fail(404, "Not found.");
      res.writeHead(200, { ...SECURITY, "content-type": "text/plain; charset=utf-8", "cache-control": "private, max-age=3600" });
      res.end(readFileSync(file));
    }],
    ["GET", /^\/api\/visits\/([a-z0-9-]+)\/plan$/, async (req, res, [id]) => {
      const visit = store.get(id);
      if (!visit.plan) return send(res, 200, { has: false, photo: visit.planPhoto?.file || null, ...(visit.planBuild ? { build: visit.planBuild } : {}) }); // a plan photo the customer sent waits for its corners
      const { result } = await engine.get(id);
      send(res, 200, { has: true, source: visit.plan.source || "plan", rooms: visit.plan.figure.parts.filter(isRoom).map((p) => ({ id: p.id, name: p.name, size: p.role })), outline: outlineOf(visit.plan.figure),
        ...planPins({ figure: visit.plan.figure, result, manual: visit.plan.manual }), position: positions.get(id) });
    }],
    ["POST", /^\/api\/visits\/([a-z0-9-]+)\/plan\/pin$/, async (req, res, [id]) => { // a pin placed by hand: {id, x, y} with x and y from 0 to 1 across the plan
      const visit = store.get(id), json = await readJson(req, 4096);
      if (!visit.plan) throw fail(404, "This visit has no floor plan yet.");
      const { result } = await engine.get(id), thing = result.slots?.[json.id] || result.tasks?.[json.id];
      if (!thing || !Number.isFinite(json.x) || !Number.isFinite(json.y)) throw fail(400, "A pin needs an item of the checklist and a place on the plan.");
      store.update(id, { plan: { ...visit.plan, manual: { ...visit.plan.manual, [json.id]: { x: json.x, y: json.y } } } });
      send(res, 200, planPins({ figure: visit.plan.figure, result, manual: store.get(id).plan.manual }));
    }],
    // where the person is on the plan, live. In metres ({x, y}) or as fractions across the plan ({u, v}).
    ["POST", /^\/api\/visits\/([a-z0-9-]+)\/position$/, async (req, res, [id]) => {
      const visit = store.get(id), json = await readJson(req, 2048);
      if (!visit.plan) throw fail(404, "This visit has no floor plan yet.");
      if (json.clear === true) { forget(id); return send(res, 200, { cleared: true }); }
      const size = outlineOf(visit.plan.figure), num = (v) => typeof v === "number" && Number.isFinite(v);
      const x = num(json.x) ? json.x : num(json.u) ? json.u * size.width : NaN, y = num(json.y) ? json.y : num(json.v) ? json.v * size.depth : NaN;
      if (!num(x) || !num(y)) throw fail(400, "A position needs x and y in metres, or u and v from 0 to 1 across the plan.");
      const heading = num(json.heading_deg) ? +(((json.heading_deg % 360) + 360) % 360).toFixed(1) : null;
      const where = place(visit, x, y, { heading_deg: heading, source: SOURCES.includes(json.source) ? json.source : "tap", accuracy: num(json.accuracy) ? +Math.max(0, json.accuracy).toFixed(2) : null });
      send(res, 200, where);
    }],
    ["GET", /^\/api\/visits\/([a-z0-9-]+)\/position$/, async (req, res, [id]) => { store.get(id); send(res, 200, positions.get(id)); }],
    ["GET", /^\/api\/samples\/walk$/, async (req, res) => {
      const file = join(samplesDir, "walk.json");
      send(res, 200, existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { steps: [] });
    }],
    ["GET", /^\/api\/visits\/([a-z0-9-]+)\/twin$/, async (req, res, [id]) => {
      const visit = store.get(id);
      if (!visit.plan) throw fail(404, "This visit has no floor plan yet.");
      const { html, scripts } = await buildTwin(visit.plan.figure, { labels: true });
      // the model page has inline scripts: exactly those two are allowed, by their hashes, and nothing else
      const allow = scripts.map((code) => `'sha256-${createHash("sha256").update(code).digest("base64")}'`).join(" ");
      res.writeHead(200, { ...SECURITY, "content-type": TYPES[".html"], "cache-control": "no-store",
        "content-security-policy": `default-src 'none'; script-src ${allow}; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'` });
      res.end(html);
    }],
    ["GET", /^\/api\/samples\/plan\.jpg$/, async (req, res) => {
      const file = join(samplesDir, "plan.jpg");
      if (!existsSync(file)) throw fail(404, "Not found.");
      res.writeHead(200, { ...SECURITY, "content-type": "image/jpeg", "cache-control": "private, max-age=3600" });
      res.end(readFileSync(file));
    }],
    // the homeowner's link: made by the installer, opened by the homeowner, unlocked with a code sent to their phone
    ["POST", /^\/api\/visits\/([a-z0-9-]+)\/link$/, async (req, res, [id]) => {
      const { token, expiresAt } = links.create(id);
      const origin = publicBase || `http://${req.headers.host}`;
      send(res, 201, { url: `${origin.replace(/\/$/, "")}/h/${token}`, expiresAt });
    }],
    ["GET", /^\/api\/h\/([A-Za-z0-9_-]{1,64})$/, async (req, res, [token]) => {
      const state = links.state(token, req.headers["x-session"]);
      send(res, 200, state.verified ? { ...state, wanted: wanted(await engine.get(links.open(token, req.headers["x-session"]).id)) } : state);
    }],
    ["POST", /^\/api\/h\/([A-Za-z0-9_-]{1,64})\/code$/, async (req, res, [token]) => send(res, 200, await links.sendCode(token))],
    ["POST", /^\/api\/h\/([A-Za-z0-9_-]{1,64})\/verify$/, async (req, res, [token]) => send(res, 200, await links.checkCode(token, (await readJson(req, 1024)).code))],
    ["POST", /^\/api\/h\/([A-Za-z0-9_-]{1,64})\/photo$/, async (req, res, [token], url) => {
      const visit = links.open(token, req.headers["x-session"]); // refused before the body is read
      const slot = url.searchParams.get("slot");
      if (!slot || !partIds.has(slot)) throw fail(400, "Unknown photo slot.");
      const body = await readBody(req, LIMITS.photo);
      const source = store.addFile(visit.id, body, checkUpload(body, "photo"), { origin: "homeowner", extra: { slot } });
      await engine.touch(visit.id);
      const now = engine.peek(visit.id)?.result.slots?.[slot], photo = now?.photos.find((p) => p.file === source.file);
      send(res, 201, { usable: photo ? photo.usable : null, reason: photo?.reason || null, wanted: wanted(engine.peek(visit.id)) });
    }],
    // WhatsApp: an exported chat with its media, and live messages from the Vonage sandbox
    ["POST", /^\/api\/visits\/([a-z0-9-]+)\/chat$/, async (req, res, [id]) => {
      store.get(id);
      const added = await importChat(req, id);
      engine.touch(id);
      send(res, 201, added);
    }],
    ["POST", /^\/api\/visits\/([a-z0-9-]+)\/phone$/, async (req, res, [id]) => {
      store.get(id);
      const phone = String((await readJson(req)).phone ?? "").replace(/[^\d+]/g, "").slice(0, 20);
      if (phone && phone.replace(/\D/g, "").length < 8) throw fail(400, "Give the number with its country code.");
      store.update(id, { phone: phone || null });
      send(res, 200, { phone: !!phone });
    }],
    ["POST", /^\/webhooks\/inbound$/, async (req, res, _, url) => send(res, 200, await inbound(req, url))],
    ["POST", /^\/webhooks\/status$/, async (req, res, _, url) => {
      const body = await readBody(req, 256 * 1024);
      if (!fromVonage(req, url, body)) throw fail(401, "This request is not signed.");
      send(res, 200, { ok: true });
    }],
    // voice: audio in, text with times out; text in, audio out
    ["POST", /^\/api\/listen$/, async (req, res) => {
      if (!listen) throw fail(503, "Voice is not set up on this server.");
      const body = await readBody(req, LIMITS.audio);
      const heard = await listen(body, checkUpload(body, "audio").mime);
      send(res, 200, heard);
    }],
    ["POST", /^\/api\/speak$/, async (req, res) => {
      if (!speak) throw fail(503, "Voice is not set up on this server.");
      const json = await readJson(req, 16 * 1024);
      const { audio, mime } = await speak(String(json.text ?? ""));
      res.writeHead(200, { ...SECURITY, "content-type": mime, "cache-control": "no-store" });
      res.end(audio);
    }],
    // the recorded sample conversation, for showing voice without a microphone
    ["GET", /^\/api\/samples$/, async (req, res) => {
      const file = join(samplesDir, "conversation", "conversation.json");
      send(res, 200, existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { lines: [] });
    }],
    ["GET", /^\/api\/samples\/(\d\d-[a-z]+\.ogg)$/, async (req, res, [name]) => {
      const file = join(samplesDir, "conversation", name);
      if (!existsSync(file)) throw fail(404, "Not found.");
      res.writeHead(200, { ...SECURITY, "content-type": "audio/ogg", "cache-control": "private, max-age=3600" });
      res.end(readFileSync(file));
    }],
    // the same visit, step by step as the conversation goes on
    ["GET", /^\/api\/live$/, async (req, res, _, url) => {
      const id = url.searchParams.get("id") || "";
      const visit = store.get(id);
      if (!lives.has(id)) {
        const transcript = transcriptOf(visit);
        const run = runLive({ template, transcript, decide, generate }).then((steps) => ({ id, template, transcript, steps }));
        run.catch(() => lives.delete(id));
        lives.set(id, run);
      }
      send(res, 200, await lives.get(id));
    }],
    ["GET", /^\/api\/visit$/, async (req, res, _, url) => send(res, 200, await engine.get(url.searchParams.get("id") || ""))], // older links
  ];

  const limiter = createLimiter();
  // the address a request comes from. Behind a reverse proxy that is the first entry of X-Forwarded-For,
  // which is only believed when the server was told it sits behind one (TRUST_PROXY=1).
  const ipOf = (req) => (trustProxy && String(req.headers["x-forwarded-for"] || "").split(",")[0].trim()) || req.socket.remoteAddress || "unknown";

  async function app(req, res) {
    try {
      const url = new URL(req.url, "http://localhost");
      // With APP_KEY set, only the homeowner link and the webhooks are open. Everything else needs the key:
      // open any page once with ?key=…, after that a cookie carries it.
      if (accessKey && !OPEN_PATHS.test(url.pathname)) {
        const given = url.searchParams.get("key");
        if (given && sameSecret(given, accessKey) && req.method === "GET") {
          url.searchParams.delete("key");
          res.writeHead(302, { ...SECURITY, location: url.pathname + url.search, "set-cookie": `kiebitz_key=${encodeURIComponent(accessKey)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=172800`, "cache-control": "no-store" });
          return res.end();
        }
        const cookie = /(?:^|;\s*)kiebitz_key=([^;]+)/.exec(req.headers.cookie || "");
        let held = ""; try { held = cookie ? decodeURIComponent(cookie[1]) : ""; } catch { held = ""; }
        if (!held || !sameSecret(held, accessKey)) { req.resume(); return send(res, 401, "Open this app with your access link.", "text/plain; charset=utf-8"); }
      }
      if (req.method === "POST") {
        const group = url.pathname.startsWith("/webhooks/") ? "webhook" : /^\/api\/h\/[^/]+\/(code|verify)$/.test(url.pathname) ? "code" : /^\/api\/visits\/[^/]+\/position$/.test(url.pathname) ? "position" : "post";
        const wait = limiter(ipOf(req), group, { ...LIMITS_PER_MINUTE, ...perMinute }[group]);
        if (wait) {
          req.resume(); // the body is not read
          res.writeHead(429, { ...SECURITY, "content-type": "application/json", "cache-control": "no-store", "retry-after": String(wait) });
          return res.end(JSON.stringify({ error: "Too many requests. Please wait a moment and try again." }));
        }
      }
      if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/webhooks/")) {
        const known = routes.filter(([, pattern]) => pattern.test(url.pathname));
        const route = known.find(([method]) => method === req.method);
        if (!route) return send(res, known.length ? 405 : 404, { error: known.length ? "This method is not supported here." : "Not found." });
        return await route[2](req, res, url.pathname.match(route[1]).slice(1), url);
      }
      if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, { error: "This method is not supported here." });
      if (/^\/h\/[A-Za-z0-9_-]{1,64}$/.test(url.pathname)) return send(res, 200, readFileSync(join(publicDir, "home.html")), TYPES[".html"]); // the page itself knows nothing; it asks the API
      // the checklist rules are plain code; the installer view uses the same file to apply them offline
      if (url.pathname === "/lib/checklist.mjs") return send(res, 200, readFileSync(join(ROOT, "core", "checklist.mjs")), TYPES[".mjs"]);
      if (url.pathname === "/lib/plan.mjs") return send(res, 200, readFileSync(join(ROOT, "twin", "plan.mjs")), TYPES[".mjs"]); // the page warps the photo with the same code
      if (url.pathname === "/lib/walls.mjs") return send(res, 200, readFileSync(join(ROOT, "twin", "walls.mjs")), TYPES[".mjs"]); // which plan.mjs imports
      let rel;
      try { rel = url.pathname === "/" ? "start.html" : decodeURIComponent(url.pathname.slice(1)); } catch { return send(res, 400, "Bad request", "text/plain; charset=utf-8"); }
      const base = resolve(publicDir), file = resolve(base, rel);
      if (!file.startsWith(base + sep) || !existsSync(file) || !statSync(file).isFile()) return send(res, 404, "Not found", "text/plain; charset=utf-8");
      return send(res, 200, readFileSync(file), TYPES[extname(file)] || "application/octet-stream");
    } catch (error) {
      if (res.headersSent) return res.end();
      if (error?.plain) return send(res, error.status || 400, { error: error.message });
      console.error(error); // the details stay in the server's log; the answer is a plain sentence, never a stack
      send(res, 500, { error: "Something went wrong while working on this request." });
    }
  }
  return Object.assign(app, { store, engine, routes, template });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const env = process.env;
  const runlog = createRunLog({ clickhouseUrl: env.CLICKHOUSE_URL || "", user: env.CLICKHOUSE_USER || "default", password: env.CLICKHOUSE_PASSWORD || "" });
  const onCall = (row) => runlog.call(row);
  const { decide } = createDecider({ apiKey: env.GEMINI_API_KEY, onCall });
  const { generate } = createGenerator({ apiKey: env.GEMINI_API_KEY, onCall });
  const { generate: generateLong } = createGenerator({ apiKey: env.GEMINI_API_KEY, onCall, timeoutMs: 600000, retries: 1 });
  const authorPlan = env.GEMINI_API_KEY ? async ({ buf, mime, widthMetres, title, info }) => forTheApp((await authorFigure({ buf, mime, generate: generateLong, widthMetres, info })).figure, { title }) : null;
  const voice = env.GRADIUM_API_KEY ? { listen: createListener({ apiKey: env.GRADIUM_API_KEY, onCall }).listen, speak: createSpeaker({ apiKey: env.GRADIUM_API_KEY, onCall }).speak } : {};
  const port = Number(env.PORT) || 8787;
  const whatsapp = createWhatsApp({ apiKey: env.VONAGE_API_KEY, apiSecret: env.VONAGE_API_SECRET, from: env.VONAGE_WHATSAPP_NUMBER || "14157386102" }); // the number of Vonage's WhatsApp sandbox, unless another is set
  const server = createServer(createApp({ authorPlan, decide, generate, ...voice, whatsapp, signatureSecret: env.VONAGE_SIGNATURE_SECRET || "", webhookSecret: env.WEBHOOK_SECRET || "",
    verifier: createVerifier({ apiKey: env.VONAGE_API_KEY, apiSecret: env.VONAGE_API_SECRET }), publicBase: env.PUBLIC_BASE_URL || "",
    vectorise: env.F13_BASE_URL && env.F13_API_KEY ? nodeVectoriser(env, { onCall }).vectorise : null, runlog, trustProxy: env.TRUST_PROXY === "1", accessKey: env.APP_KEY || "" }));
  // only this machine can reach it unless HOST says otherwise (the Docker image sets HOST=0.0.0.0)
  const host = env.HOST || "127.0.0.1";
  server.requestTimeout = 120000; server.headersTimeout = 20000;
  server.listen(port, host, () => console.log(`Kiebitz is on http://${host === "127.0.0.1" ? "localhost" : host}:${port}`));
  // A failed background job (a model call after an upload, a log write) must never take the server down.
  process.on("unhandledRejection", (error) => console.error("Background job failed:", error?.message || error));
  process.on("uncaughtException", (error) => console.error("Unexpected error:", error?.stack || error));
  server.on("clientError", (error, socket) => { if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\n\r\n"); });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { runlog.flush().finally(() => process.exit(0)); server.close(); server.closeAllConnections?.(); });
}
