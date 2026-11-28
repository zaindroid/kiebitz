// generate({system, parts, schema}) -> parsed JSON from a Gemini model, with a disk cache and retries.
// Used where a closed question is not enough: free-text values and reading printed values off a photo.
// What comes back is never trusted as it is; the caller checks it against a line or a photo.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createGenerator({ apiKey, model = "gemini-4-neon", cacheDir = ".cache/generate", fetchImpl = fetch, retries = 2, timeoutMs = 240000, onCall = null } = {}) {
  const stats = { requests: 0, cached: 0, inputTokens: 0, ms: 0 };
  async function generate({ system, parts, schema, model: useModel = model, info = {} }) {
    const body = JSON.stringify({
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      contents: [{ role: "user", parts }],
      generationConfig: { temperature: 0, responseMimeType: "application/json", ...(schema ? { responseSchema: schema } : {}) },
    });
    const file = cacheDir ? join(cacheDir, createHash("sha256").update(useModel + "\n" + body).digest("hex").slice(0, 32) + ".json") : null;
    if (file && existsSync(file)) {
      stats.cached++;
      onCall?.({ ...info, model: useModel, ms: 0, tokens: 0, cached: true });
      return JSON.parse(readFileSync(file, "utf8")).value;
    }
    if (!apiKey) throw new Error("GEMINI_API_KEY is not set, and this request is not in the cache.");
    for (let attempt = 0; ; attempt++) {
      const t0 = Date.now();
      let res;
      try { res = await fetchImpl(`${BASE}/${useModel}:generateContent`, { method: "POST", headers: { "x-goog-api-key": apiKey, "content-type": "application/json" }, body, signal: AbortSignal.timeout(timeoutMs) }); }
      catch (error) {
        if (attempt < retries) { await sleep(600 * 2 ** attempt); continue; }
        throw new Error(`Gemini ${useModel} did not answer (${error.name === "TimeoutError" ? "timed out" : "no connection"}).`);
      }
      const ms = Date.now() - t0;
      stats.ms += ms;
      if ((res.status === 429 || res.status >= 500) && attempt < retries) { await sleep(600 * 2 ** attempt); continue; }
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`Gemini ${useModel} ${res.status}: ${String(json.error?.message || "").slice(0, 300)}`);
      const text = (json.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
      let value;
      try { value = JSON.parse(text); } catch { throw new Error(`Gemini ${useModel} did not return JSON.`); }
      const tokens = json.usageMetadata?.promptTokenCount || 0;
      stats.requests++; stats.inputTokens += tokens;
      onCall?.({ ...info, model: useModel, ms, tokens, cached: false });
      if (file) { mkdirSync(cacheDir, { recursive: true }); writeFileSync(file, JSON.stringify({ value, usage: json.usageMetadata || null })); }
      return value;
    }
  }
  return { generate, stats };
}
