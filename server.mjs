// Kiebitz web app. Zero dependencies.
//   node --env-file=.env server.mjs        then open http://localhost:8787
import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createDecider } from "./core/decide.mjs";
import { createGenerator } from "./core/generate.mjs";
import { runLive } from "./core/live.mjs";
import { createStore, transcriptOf, parseLines } from "./core/store.mjs";
import { createListener } from "./core/listen.mjs";
import { createSpeaker } from "./core/speak.mjs";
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

export function createApp({ decide, generate = null, listen = null, speak = null, samplesDir = join(ROOT, "data", "samples"), dataDir = join(ROOT, "data", "reonic"), visitsDir = join(ROOT, "data", "visits"), publicDir = join(ROOT, "public"), templateFile = "checklist.example.en.json" }) {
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
  const extras = async (visit) => ({ photos: await pool(photosOf(visit).map((source) => () => look(visit, source)), 3), signatures: visit.signatures || {} });
  const engine = createEngine({ store, template, decide, generate, extras });
  const lives = new Map(); // visit id -> promise of its live steps, worked out once

  const send = (res, status, body, type = "application/json") => {
    res.writeHead(status, { ...SECURITY, "content-type": type, "cache-control": "no-store" });
    res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };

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
    ["GET", /^\/api\/visits$/, async (req, res) => send(res, 200, { visits: store.list() })],
    ["POST", /^\/api\/visits$/, async (req, res) => {
      const json = await readJson(req);
      const visit = store.create({ name: json.name, phone: json.phone });
      send(res, 201, { id: visit.id, name: visit.name });
    }],
    ["GET", /^\/api\/visits\/([a-z0-9-]+)$/, async (req, res, [id]) => send(res, 200, await engine.get(id))],
    ["POST", /^\/api\/visits\/([a-z0-9-]+)\/text$/, async (req, res, [id]) => {
      store.get(id);
      const added = await addText(req, id);
      engine.touch(id);
      send(res, 201, { added: added.map((s) => ({ id: s.id, timeSeconds: s.timeSeconds, speaker: s.speaker, text: s.text })) });
    }],
    ["POST", /^\/api\/visits\/([a-z0-9-]+)\/photo$/, async (req, res, [id], url) => {
      store.get(id);
      const body = await readBody(req, LIMITS.photo);
      const slot = url.searchParams.get("slot"); // the slot the person picked, if they picked one
      if (slot && !partIds.has(slot)) throw fail(400, "Unknown photo slot.");
      const source = store.addFile(id, body, checkUpload(body, "photo"), { extra: slot ? { slot } : {} });
      engine.touch(id);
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
    ["GET", /^\/api\/visits\/([a-z0-9-]+)\/events$/, async (req, res, [id]) => { // server-sent events: one message per change
      store.get(id);
      res.writeHead(200, { ...SECURITY, "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive", "x-accel-buffering": "no" });
      const write = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      write("hello", { version: engine.peek(id)?.version || 0 });
      const off = engine.subscribe(id, (event) => write("result", event));
      const beat = setInterval(() => res.write(": still here\n\n"), 25000);
      req.on("close", () => { off(); clearInterval(beat); });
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

  async function app(req, res) {
    try {
      const url = new URL(req.url, "http://localhost");
      if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/webhooks/")) {
        const known = routes.filter(([, pattern]) => pattern.test(url.pathname));
        const route = known.find(([method]) => method === req.method);
        if (!route) return send(res, known.length ? 405 : 404, { error: known.length ? "This method is not supported here." : "Not found." });
        return await route[2](req, res, url.pathname.match(route[1]).slice(1), url);
      }
      if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, { error: "This method is not supported here." });
      // the checklist rules are plain code; the installer view uses the same file to apply them offline
      if (url.pathname === "/lib/checklist.mjs") return send(res, 200, readFileSync(join(ROOT, "core", "checklist.mjs")), TYPES[".mjs"]);
      let rel;
      try { rel = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname.slice(1)); } catch { return send(res, 400, "Bad request", "text/plain; charset=utf-8"); }
      const base = resolve(publicDir), file = resolve(base, rel);
      if (!file.startsWith(base + sep) || !existsSync(file) || !statSync(file).isFile()) return send(res, 404, "Not found", "text/plain; charset=utf-8");
      return send(res, 200, readFileSync(file), TYPES[extname(file)] || "application/octet-stream");
    } catch (error) {
      if (res.headersSent) return res.end();
      if (error?.plain) return send(res, error.status || 400, { error: error.message });
      console.error(error);
      send(res, 500, { error: "Something went wrong while working on this request." });
    }
  }
  return Object.assign(app, { store, engine, routes, template });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { decide } = createDecider({ apiKey: process.env.GEMINI_API_KEY });
  const { generate } = createGenerator({ apiKey: process.env.GEMINI_API_KEY });
  const voice = process.env.GRADIUM_API_KEY ? { listen: createListener({ apiKey: process.env.GRADIUM_API_KEY }).listen, speak: createSpeaker({ apiKey: process.env.GRADIUM_API_KEY }).speak } : {};
  const port = Number(process.env.PORT) || 8787;
  createServer(createApp({ decide, generate, ...voice })).listen(port, "127.0.0.1", () => console.log(`Kiebitz is on http://localhost:${port}`));
}
