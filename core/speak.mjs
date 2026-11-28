// Text to speech with Gradium: text in, audio out. Disk cache and retries, like decide.mjs.
//   POST https://api.gradium.ai/api/speech/tts   {text, voice_id, output_format, only_audio: true} -> audio bytes
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const URL_TTS = "https://api.gradium.ai/api/speech/tts";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const VOICES = { installer: "2rvLkgYrTjtRKncj", customer: "So1JQqkLvBzUhTIP", app: "So1JQqkLvBzUhTIP" }; // Warren, Lydia
export const SPEAK_MAX = 1400; // characters in one request
const TYPES = { wav: "audio/wav", opus: "audio/ogg" };

export function createSpeaker({ apiKey, voice = VOICES.app, cacheDir = ".cache/speak", fetchImpl = fetch, retries = 3, onCall = null } = {}) {
  const stats = { requests: 0, cached: 0, ms: 0 };
  /** -> {audio: Buffer, mime} */
  async function speak(text, { voice: useVoice = voice, format = "wav", info = {} } = {}) {
    const clean = String(text ?? "").replace(/[<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, SPEAK_MAX);
    if (!clean) throw Object.assign(new Error("There is nothing to say."), { status: 400, plain: true });
    if (!TYPES[format]) throw new Error("Unknown audio format.");
    const body = JSON.stringify({ text: clean, voice_id: useVoice, output_format: format, only_audio: true });
    const file = cacheDir ? join(cacheDir, createHash("sha256").update(body).digest("hex").slice(0, 32) + (format === "wav" ? ".wav" : ".ogg")) : null;
    if (file && existsSync(file)) { stats.cached++; onCall?.({ ...info, model: "gradium-tts", ms: 0, tokens: 0, cached: true }); return { audio: readFileSync(file), mime: TYPES[format] }; }
    if (!apiKey) throw new Error("GRADIUM_API_KEY is not set, and this sentence is not in the cache.");
    for (let attempt = 0; ; attempt++) {
      const t0 = Date.now();
      const res = await fetchImpl(URL_TTS, { method: "POST", headers: { "x-api-key": apiKey, "content-type": "application/json" }, body, signal: AbortSignal.timeout(60000) });
      const ms = Date.now() - t0;
      stats.ms += ms;
      if ((res.status === 429 || res.status >= 500) && attempt < retries) { await sleep(600 * 2 ** attempt); continue; }
      if (!res.ok) throw new Error(`Gradium text to speech ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const audio = Buffer.from(await res.arrayBuffer());
      if (audio.length < 64) throw new Error("Gradium text to speech returned no audio.");
      stats.requests++;
      onCall?.({ ...info, model: "gradium-tts", ms, tokens: 0, cached: false });
      if (file) { mkdirSync(cacheDir, { recursive: true }); writeFileSync(file, audio); }
      return { audio, mime: TYPES[format] };
    }
  }
  return { speak, stats };
}
