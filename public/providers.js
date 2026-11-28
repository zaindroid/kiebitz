// The four abilities of the app behind one interface: decide, read, listen, speak.
// Each has an online provider (the server and its models) and an offline provider (what the device can do
// on its own), and one switch chooses between them: automatically from the connection, or by hand.
import { api } from "./dom.js";
import { play } from "./audio.js";

// ---- the switch ----
const listeners = new Set();
let forced = localStorage.getItem("kiebitz-offline") === "1", reachable = true;
export const net = {
  get online() { return !forced && navigator.onLine && reachable; },
  get forced() { return forced; },
  /** The manual toggle, for showing the offline mode on a connected device. */
  force(off) { forced = !!off; localStorage.setItem("kiebitz-offline", forced ? "1" : "0"); listeners.forEach((fn) => fn()); },
  /** Called when a request could not reach the server at all, or reached it again. */
  reached(ok) { if (reachable !== ok) { reachable = ok; listeners.forEach((fn) => fn()); } },
  onChange(fn) { listeners.add(fn); },
};
addEventListener("online", () => { reachable = true; listeners.forEach((fn) => fn()); });
addEventListener("offline", () => listeners.forEach((fn) => fn()));

/** A request that says clearly when the server could not be reached. */
export async function call(path, options) {
  if (!net.online) throw Object.assign(new Error("No connection."), { offline: true });
  try { const out = await api(path, options); net.reached(true); return out; }
  catch (error) { if (error instanceof TypeError) { net.reached(false); throw Object.assign(new Error("No connection."), { offline: true }); } throw error; }
}

// ---- offline providers ----
// Closed questions: Chrome's built-in model, when it is there and ready. Its answer is only a suggestion
// shown on the device; the line is still queued and the server decides when the connection is back.
async function localModelReady() {
  try { return typeof LanguageModel !== "undefined" && (await LanguageModel.availability()) === "available"; } catch { return false; }
}
async function suggestOffline(line, things) {
  const choices = things.filter((t) => t.kind === "choice" && !t.yesNo).slice(0, 12);
  if (!choices.length || !(await localModelReady())) return [];
  const schema = { type: "object", properties: Object.fromEntries(choices.map((t, i) => [`q${i}`, { type: "string", enum: [...t.item.parts.map((p) => p.text), "not said"] }])), required: choices.map((_, i) => `q${i}`) };
  const session = await LanguageModel.create({ initialPrompts: [{ role: "system", content: "You get one sentence from a site visit and a list of questions with their options. For each question pick the option the sentence states, or \"not said\". Never guess." }] });
  try {
    const answer = JSON.parse(await session.prompt(`Sentence: ${line}\n\n${choices.map((t, i) => `q${i}: ${t.label} Options: ${t.item.parts.map((p) => p.text).join(" | ")}`).join("\n")}`, { responseConstraint: schema }));
    return choices.map((t, i) => ({ thing: t, part: t.item.parts.find((p) => p.text === answer[`q${i}`]) })).filter((x) => x.part);
  } catch { return []; } finally { session.destroy?.(); }
}

// Listening: the browser's own recognition, if it can run on the device.
const Recognition = typeof window !== "undefined" ? window.SpeechRecognition || window.webkitSpeechRecognition : null;
async function localListenReady() {
  if (!Recognition) return false;
  try { return !Recognition.available || (await Recognition.available({ langs: ["en-US"], processLocally: true })) === "available"; } catch { return false; }
}
function listenOffline() {
  const rec = new Recognition();
  rec.lang = "en-US"; rec.interimResults = false; rec.continuous = true;
  if ("processLocally" in rec) rec.processLocally = true;
  let text = "";
  rec.onresult = (event) => { for (let i = event.resultIndex; i < event.results.length; i++) if (event.results[i].isFinal) text += " " + event.results[i][0].transcript; };
  rec.start();
  return { stop: () => new Promise((done) => { rec.onend = () => done({ text: text.trim(), segments: [] }); rec.onerror = () => done({ text: text.trim(), segments: [] }); rec.stop(); }) };
}

// Speaking: Phonon in the browser if its files are served from /vendor/phonon/ and the model loads,
// otherwise the browser's own voice.
let phonon = null;
async function phononVoice() {
  if (phonon === null) {
    phonon = (async () => {
      try { const { PhononTTS } = await import("/vendor/phonon/phonon-tts.js"); return await PhononTTS.load({ lang: "en" }); } catch { return false; }
    })();
  }
  return phonon;
}
async function speakOffline(text) {
  const voice = await phononVoice();
  if (voice) { try { await play(await voice.synthWav(text)); return "phonon"; } catch { /* fall through to the browser's voice */ } }
  if (!window.speechSynthesis) throw new Error("This device has no voice.");
  await new Promise((done) => {
    const say = new SpeechSynthesisUtterance(text);
    say.lang = "en-GB"; say.onend = done; say.onerror = done;
    speechSynthesis.cancel(); speechSynthesis.speak(say);
  });
  return "browser";
}

// ---- the interface ----
export const abilities = {
  // decide: a new line of conversation -> the checklist. Online the server works it out.
  decide: {
    online: (visit, line) => call(`/api/visits/${encodeURIComponent(visit)}/text`, { method: "POST", json: line }),
    offline: (line, things) => suggestOffline(line.text, things),
    offlineReady: localModelReady,
  },
  // read: a photo -> usable or not, its slot, and the values printed on it. No device can do that alone, so it waits.
  read: {
    online: (visit, blob, slot) => call(`/api/visits/${encodeURIComponent(visit)}/photo${slot ? `?slot=${encodeURIComponent(slot)}` : ""}`, { method: "POST", body: blob, type: blob.type || "application/octet-stream" }),
    offline: async () => null,
    offlineReady: async () => false,
  },
  // listen: sound -> text
  listen: {
    online: (wav, type = "audio/wav") => call("/api/listen", { method: "POST", body: wav, type }),
    offline: listenOffline,
    offlineReady: localListenReady,
  },
  // speak: text -> sound, played
  speak: {
    online: async (text) => {
      if (!net.online) throw Object.assign(new Error("No connection."), { offline: true });
      let res;
      try { res = await fetch("/api/speak", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) }); }
      catch { net.reached(false); throw Object.assign(new Error("No connection."), { offline: true }); }
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "The verdict could not be spoken.");
      await play(await res.blob());
      return "server";
    },
    offline: speakOffline,
    offlineReady: async () => !!window.speechSynthesis || !!(await phononVoice()),
  },
};
