// Speech to text with Gradium: audio in, text with times out. Disk cache and retries, like decide.mjs.
//   POST https://api.gradium.ai/api/speech/asr   raw audio body, answer as one JSON object per line
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const URL_ASR = "https://api.gradium.ai/api/speech/asr";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FORMATS = { "audio/wav": "wav", "audio/ogg": "opus" }; // what the service takes; the browser converts its recording to WAV

/** The lines of the answer -> {text, segments: [{text, start, stop}]}. A segment ends at each "end_text"; the service sends one per word or phrase. */
export function readTranscript(ndjson) {
  const segments = [];
  let open = null;
  for (const line of String(ndjson).split("\n")) {
    if (!line.trim()) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.type === "error") throw new Error(`Gradium: ${String(msg.message || "speech to text failed").slice(0, 200)}`);
    if (msg.type === "text" && typeof msg.text === "string") {
      if (!open) segments.push((open = { text: "", start: Number(msg.start_s) || 0, stop: null }));
      open.text += (open.text && !/^[.,!?;:]/.test(msg.text) ? " " : "") + msg.text.trim();
    } else if (msg.type === "end_text" && open) { open.stop = Number(msg.stop_s) || open.start; open = null; }
  }
  const done = segments.filter((s) => s.text).map((s) => ({ text: s.text, start: +s.start.toFixed(2), stop: +(s.stop ?? s.start).toFixed(2) }));
  const upper = (text) => text.charAt(0).toUpperCase() + text.slice(1);
  return { text: upper(done.map((s) => s.text).join(" ").replace(/\s+([.,!?;:])/g, "$1").trim()), segments: done };
}

export function createListener({ apiKey, cacheDir = ".cache/listen", fetchImpl = fetch, retries = 3, language = "en", onCall = null } = {}) {
  const stats = { requests: 0, cached: 0, ms: 0 };
  /** `mime` is what the bytes were found to be (see uploads.mjs). */
  async function listen(buf, mime, { language: lang = language, info = {} } = {}) {
    const format = FORMATS[mime];
    if (!format) throw Object.assign(new Error("Speech is taken as WAV or Ogg Opus."), { status: 415, plain: true });
    const config = JSON.stringify({ language: lang });
    const file = cacheDir ? join(cacheDir, createHash("sha256").update(config).update(buf).digest("hex").slice(0, 32) + ".json") : null;
    if (file && existsSync(file)) { stats.cached++; onCall?.({ ...info, model: "gradium-stt", ms: 0, tokens: 0, cached: true }); return JSON.parse(readFileSync(file, "utf8")); }
    if (!apiKey) throw new Error("GRADIUM_API_KEY is not set, and this recording is not in the cache.");
    const url = `${URL_ASR}?input_format=${format}&json_config=${encodeURIComponent(config)}`;
    for (let attempt = 0; ; attempt++) {
      const t0 = Date.now();
      const res = await fetchImpl(url, { method: "POST", headers: { "x-api-key": apiKey, "content-type": mime }, body: buf, signal: AbortSignal.timeout(60000) });
      const ms = Date.now() - t0;
      stats.ms += ms;
      if ((res.status === 429 || res.status >= 500) && attempt < retries) { await sleep(600 * 2 ** attempt); continue; }
      const body = await res.text();
      if (!res.ok) throw new Error(`Gradium speech to text ${res.status}: ${body.slice(0, 200)}`);
      const out = readTranscript(body);
      stats.requests++;
      onCall?.({ ...info, model: "gradium-stt", ms, tokens: 0, cached: false });
      if (file) { mkdirSync(cacheDir, { recursive: true }); writeFileSync(file, JSON.stringify(out)); }
      return out;
    }
  }
  return { listen, stats };
}
