// Kiebitz web app. Zero dependencies.
//   node --env-file=.env server.mjs        then open http://localhost:8787
import { createServer } from "node:http";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createDecider } from "./core/decide.mjs";
import { createGenerator } from "./core/generate.mjs";
import { runVisit } from "./core/visit.mjs";
import { runLive } from "./core/live.mjs";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg" };
const SECURITY = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "SAMEORIGIN",
  "content-security-policy": "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'self'",
};

export function createApp({ decide, generate = null, dataDir = join(ROOT, "data", "reonic"), publicDir = join(ROOT, "public"), templateFile = "checklist.example.en.json" }) {
  const runs = new Map(); // visit id -> promise of its result, so a visit is only worked out once
  const readJson = (name) => JSON.parse(readFileSync(join(dataDir, name), "utf8"));
  const send = (res, status, body, type = "application/json") => {
    res.writeHead(status, { ...SECURITY, "content-type": type, "cache-control": "no-store" });
    res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };
  const listVisits = () => readdirSync(dataDir).filter((f) => /^transcript-[a-z0-9-]+\.json$/.test(f)).sort()
    .map((f) => ({ id: f.slice(0, -5), name: readJson(f).meetingName || f.slice(0, -5) }));

  return async function app(req, res) {
    try {
      const url = new URL(req.url, "http://localhost");
      if (req.method !== "GET") return send(res, 405, { error: "Only GET is supported." });
      if (url.pathname === "/api/health") return send(res, 200, { ok: true });
      if (url.pathname === "/api/visits") return send(res, 200, { visits: listVisits() });
      if (url.pathname === "/api/visit") {
        const id = url.searchParams.get("id") || "";
        if (!/^transcript-[a-z0-9-]+$/.test(id) || !existsSync(join(dataDir, id + ".json"))) return send(res, 404, { error: "Unknown visit." });
        if (!runs.has(id)) {
          const run = (async () => {
            const template = readJson(templateFile), transcript = readJson(id + ".json"), t0 = Date.now();
            const result = await runVisit({ template, transcript, decide, generate });
            return { id, template, transcript, result, seconds: +((Date.now() - t0) / 1000).toFixed(1) };
          })();
          run.catch(() => runs.delete(id));
          runs.set(id, run);
        }
        return send(res, 200, await runs.get(id));
      }
      if (url.pathname === "/api/live") { // the same visit, step by step as the conversation goes on
        const id = url.searchParams.get("id") || "";
        if (!/^transcript-[a-z0-9-]+$/.test(id) || !existsSync(join(dataDir, id + ".json"))) return send(res, 404, { error: "Unknown visit." });
        const key = "live:" + id;
        if (!runs.has(key)) {
          const run = (async () => {
            const template = readJson(templateFile), transcript = readJson(id + ".json");
            return { id, template, transcript, steps: await runLive({ template, transcript, decide }) };
          })();
          run.catch(() => runs.delete(key));
          runs.set(key, run);
        }
        return send(res, 200, await runs.get(key));
      }
      let rel;
      try { rel = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname.slice(1)); } catch { return send(res, 400, "Bad request", "text/plain; charset=utf-8"); }
      const base = resolve(publicDir), file = resolve(base, rel);
      if (!file.startsWith(base + sep) || !existsSync(file) || !statSync(file).isFile()) return send(res, 404, "Not found", "text/plain; charset=utf-8");
      return send(res, 200, readFileSync(file), TYPES[extname(file)] || "application/octet-stream");
    } catch (error) {
      console.error(error);
      send(res, 500, { error: "Something went wrong while working on this request." });
    }
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { decide } = createDecider({ apiKey: process.env.GEMINI_API_KEY });
  const { generate } = createGenerator({ apiKey: process.env.GEMINI_API_KEY });
  const port = Number(process.env.PORT) || 8787;
  createServer(createApp({ decide, generate })).listen(port, "127.0.0.1", () => console.log(`Kiebitz is on http://localhost:${port}`));
}
