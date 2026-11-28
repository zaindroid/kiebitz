// One function, decide(input, questions) -> answers, with a disk cache and retries.
// The cache means a visit is only paid for once while developing, which keeps request counts low.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const URL = "https://generativelanguage.googleapis.com/v1beta/decisions";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createDecider({ apiKey, model = "gemini-decision-1", cacheDir = ".cache/decisions", fetchImpl = fetch, retries = 3, timeoutMs = 90000, onCall = null } = {}) {
  const stats = { requests: 0, cached: 0, inputTokens: 0, ms: 0 };
  // `info` ({visit, pass}) is only passed on to onCall, for the run log.
  async function decide(input, questions, info = {}) {
    const body = JSON.stringify({ model, input, questions });
    const file = cacheDir ? join(cacheDir, createHash("sha256").update(body).digest("hex").slice(0, 32) + ".json") : null;
    if (file && existsSync(file)) { stats.cached++; onCall?.({ ...info, model, ms: 0, tokens: 0, cached: true }); return JSON.parse(readFileSync(file, "utf8")).answers; }
    if (!apiKey) throw new Error("GEMINI_API_KEY is not set, and this request is not in the cache.");
    for (let attempt = 0; ; attempt++) {
      const t0 = Date.now();
      let res;
      try { res = await fetchImpl(URL, { method: "POST", headers: { "x-goog-api-key": apiKey, "content-type": "application/json" }, body, signal: AbortSignal.timeout(timeoutMs) }); }
      catch (error) { // no answer in time, or no connection: try again, then give up with a plain message
        if (attempt < retries) { await sleep(600 * 2 ** attempt); continue; }
        throw new Error(`Decisions API did not answer (${error.name === "TimeoutError" ? "timed out" : "no connection"}).`);
      }
      const ms = Date.now() - t0;
      stats.ms += ms;
      if ((res.status === 429 || res.status >= 500) && attempt < retries) { await sleep(600 * 2 ** attempt); continue; }
      const json = await res.json();
      if (!res.ok) throw new Error(`Decisions API ${res.status}: ${String(json.error?.message || "").slice(0, 300)}`);
      stats.requests++; stats.inputTokens += json.usage?.total_input_tokens || 0;
      onCall?.({ ...info, model, ms, tokens: json.usage?.total_input_tokens || 0, cached: false });
      if (file) { mkdirSync(cacheDir, { recursive: true }); writeFileSync(file, JSON.stringify({ answers: json.answers, usage: json.usage })); }
      return json.answers;
    }
  }
  return { decide, stats };
}

/** Runs async jobs a few at a time and keeps their order. */
export async function pool(jobs, limit = 4) {
  const results = new Array(jobs.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, jobs.length) }, async () => {
    while (next < jobs.length) { const i = next++; results[i] = await jobs[i](); }
  }));
  return results;
}
