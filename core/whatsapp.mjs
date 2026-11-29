// WhatsApp, two ways in:
//   1. an exported chat (_chat.txt, alone or inside the .zip WhatsApp makes, with its media files)
//   2. live messages through the Vonage Messages API sandbox (webhooks in, a short reply out)
// Either way a message becomes a source of the visit, with its sender and time.
import { createHmac, timingSafeEqual, createHash } from "node:crypto";
import { inflateRawSync } from "node:zlib";

// ---- exported chats ----
const BRACKET = /^\[(\d{1,2})[./](\d{1,2})[./](\d{2,4}),?\s+(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?\s*([AaPp])?\.?\s?[Mm]?\.?\]\s(.*)$/;
const DASH = /^(\d{1,2})[./](\d{1,2})[./](\d{2,4}),?\s+(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?\s*([AaPp])?\.?\s?[Mm]?\.?\s[-–]\s(.*)$/;
const ATTACHED = [/<attached:\s*([^>]+)>/i, /^(.+\.[A-Za-z0-9]{2,5})\s+\(file attached\)/, /<Anhang:\s*([^>]+)>/i, /^(.+\.[A-Za-z0-9]{2,5})\s+\(Datei angehängt\)/];
const invisible = /[‎‏‪-‮⁦-⁩﻿]/g;

/**
 * The text of an exported chat -> [{sender, at, text, attachment}].
 * Reads both formats WhatsApp writes ("[28.11.26, 14:03:22] Name: text" and "28/11/2026, 14:03 - Name: text"),
 * joins lines that continue a message, and leaves out system notices, which have no sender.
 */
export function parseChat(text) {
  const rows = [];
  for (const raw of String(text).replace(invisible, "").split(/\r?\n/)) {
    const m = raw.match(BRACKET) || raw.match(DASH);
    if (!m) { if (rows.length && raw.trim()) rows.at(-1).text += "\n" + raw; continue; }
    const [, a, b, y, h, min, sec, half, rest] = m;
    const colon = rest.indexOf(": ");
    if (colon < 1 || colon > 60) { rows.push({ system: true, text: "" }); continue; } // "Messages are end-to-end encrypted", "X added Y"
    rows.push({ a: +a, b: +b, y: +y, h: +h, min: +min, sec: +(sec || 0), half: half?.toLowerCase() || null, sender: rest.slice(0, colon).trim(), text: rest.slice(colon + 2) });
  }
  const messages = rows.filter((r) => !r.system);
  // day first unless a date in the file can only be read month first
  const monthFirst = messages.some((r) => r.b > 12) && !messages.some((r) => r.a > 12);
  return messages.map((r) => {
    const day = monthFirst ? r.b : r.a, month = monthFirst ? r.a : r.b, year = r.y < 100 ? 2000 + r.y : r.y;
    const hour = r.half === "p" && r.h < 12 ? r.h + 12 : r.half === "a" && r.h === 12 ? 0 : r.h;
    const pad = (n) => String(n).padStart(2, "0");
    let body = r.text.trim(), attachment = null;
    for (const pattern of ATTACHED) { const hit = body.match(pattern); if (hit) { attachment = hit[1].trim(); body = body.replace(hit[0], "").trim(); break; } }
    if (/^<?(Media omitted|image omitted|audio omitted|Medien ausgeschlossen)>?$/i.test(body)) body = "";
    return { sender: r.sender.slice(0, 60), at: `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(r.min)}:${pad(r.sec)}`, text: body, attachment };
  }).filter((msg) => msg.text || msg.attachment);
}

// ---- the .zip WhatsApp exports ----
/**
 * The files in a zip: [{name, data}]. Reads the central directory, takes stored and deflated entries,
 * and refuses anything that would unpack to more than the limits (so a small upload cannot fill the disk).
 */
export function unzip(buf, { maxFiles = 300, maxFile = 25 * 1024 * 1024, maxTotal = 120 * 1024 * 1024 } = {}) {
  const fail = (message) => Object.assign(new Error(message), { status: 400, plain: true });
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) if (buf.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw fail("This is not a zip file.");
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16), total = 0;
  if (count > maxFiles) throw fail("The zip has too many files.");
  const files = [];
  for (let n = 0; n < count; n++) {
    if (at + 46 > buf.length || buf.readUInt32LE(at) !== 0x02014b50) throw fail("The zip file is damaged.");
    const method = buf.readUInt16LE(at + 10), packed = buf.readUInt32LE(at + 20), size = buf.readUInt32LE(at + 24);
    const nameLen = buf.readUInt16LE(at + 28), extraLen = buf.readUInt16LE(at + 30), commentLen = buf.readUInt16LE(at + 32), local = buf.readUInt32LE(at + 42);
    const name = buf.subarray(at + 46, at + 46 + nameLen).toString("utf8");
    at += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/")) continue;
    if (size > maxFile || (total += size) > maxTotal) throw fail("A file in the zip is too large.");
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) throw fail("The zip file is damaged.");
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28), body = buf.subarray(start, start + packed);
    let data;
    if (method === 0) data = Buffer.from(body);
    else if (method === 8) { try { data = inflateRawSync(body, { maxOutputLength: maxFile }); } catch { throw fail("A file in the zip could not be unpacked."); } }
    else throw fail("The zip uses a packing method that is not supported.");
    files.push({ name: name.split(/[\\/]/).pop(), data }); // only the last part of the name is ever looked at, and never used as a path
  }
  return files;
}

// ---- Vonage Messages API ----
const SANDBOX = "https://messages-sandbox.nexmo.com/v1/messages";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const digits = (number) => String(number ?? "").replace(/\D/g, "");
export const sameNumber = (a, b) => digits(a).length >= 8 && digits(a).replace(/^00/, "") === digits(b).replace(/^00/, "");

/** Sends WhatsApp texts through the sandbox, at most one a second, in order. */
export function createWhatsApp({ apiKey, apiSecret, from, fetchImpl = fetch, gapMs = 1100, url = SANDBOX } = {}) {
  let last = 0, chain = Promise.resolve();
  const ready = !!(apiKey && apiSecret && from);
  const auth = "Basic " + Buffer.from(`${apiKey}:${apiSecret}`).toString("base64");
  function send(to, text) {
    if (!ready) return Promise.resolve({ sent: false, reason: "WhatsApp is not set up." });
    const job = chain.then(async () => {
      const wait = last + gapMs - Date.now();
      if (wait > 0) await sleep(wait);
      last = Date.now();
      const res = await fetchImpl(url, { method: "POST", headers: { authorization: auth, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ from: digits(from), to: digits(to), message_type: "text", text: String(text).slice(0, 1000), channel: "whatsapp" }), signal: AbortSignal.timeout(20000) });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`Vonage ${res.status}: ${String(json.title || json.detail || "the message was not accepted").slice(0, 200)}`);
      return { sent: true, id: json.message_uuid || null };
    });
    chain = job.catch(() => {});
    return job;
  }
  /** Media of an inbound message. Credentials are only ever sent to Vonage's own hosts. */
  async function fetchMedia(mediaUrl, limit) {
    let target;
    try { target = new URL(mediaUrl); } catch { throw new Error("The media address is not valid."); }
    if (target.protocol !== "https:" || !/(^|\.)(nexmo\.com|vonage\.com)$/i.test(target.hostname)) throw new Error("Media is only fetched from Vonage.");
    const res = await fetchImpl(target, { headers: ready ? { authorization: auth } : {}, redirect: "error", signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(`Vonage media ${res.status}`);
    if (Number(res.headers.get("content-length") || 0) > limit) throw new Error("The media file is too large.");
    const data = Buffer.from(await res.arrayBuffer());
    if (data.length > limit) throw new Error("The media file is too large.");
    return data;
  }
  return { send, fetchMedia, ready };
}

/**
 * Is this webhook really from Vonage? Vonage signs each one: "Authorization: Bearer <JWT>", HS256 with the
 * account's signature secret, and the token carries the SHA-256 of the body as payload_hash.
 */
export function signedByVonage(authorization, body, secret, now = Date.now()) {
  if (!secret) return false;
  const token = String(authorization || "").replace(/^Bearer\s+/i, "").split(".");
  if (token.length !== 3) return false;
  const expected = createHmac("sha256", secret).update(`${token[0]}.${token[1]}`).digest();
  let given, claims, header;
  try { given = Buffer.from(token[2], "base64url"); header = JSON.parse(Buffer.from(token[0], "base64url").toString()); claims = JSON.parse(Buffer.from(token[1], "base64url").toString()); } catch { return false; }
  if (header.alg !== "HS256" || given.length !== expected.length || !timingSafeEqual(given, expected)) return false;
  if (claims.exp && claims.exp * 1000 < now - 60000) return false;
  if (claims.iat && Math.abs(now - claims.iat * 1000) > 10 * 60000) return false; // an old token, replayed
  return !claims.payload_hash || claims.payload_hash === createHash("sha256").update(body).digest("hex");
}
/** The other way a webhook may prove itself: a shared secret in the URL, compared without leaking timing. */
export function sameSecret(given, secret) {
  if (!secret || !given) return false;
  const a = createHash("sha256").update(String(given)).digest(), b = createHash("sha256").update(String(secret)).digest();
  return timingSafeEqual(a, b);
}

const shortName = (x) => String(x.label || "").split(": ").pop().replace(/[?.]+$/, "");

/** What is still missing, as two short lists in WhatsApp's own formatting (*bold*, one item per line). */
export function missingReply(result, max = 4) {
  const v = result.verdict;
  if (v.ready) return "Thank you. Nothing is missing for this visit now.";
  const said = v.blockers.filter((b) => b.kind !== "photo"), shots = v.blockers.filter((b) => b.kind === "photo");
  const block = (title, items) => (items.length ? [`*${title} (${items.length})*`, ...items.slice(0, max).map((b) => `- ${shortName(b)}`), ...(items.length > max ? [`- and ${items.length - max} more`] : [])].join("\n") : "");
  return [block("Photos still needed", shots), block("Still to answer", said)].filter(Boolean).join("\n\n").slice(0, 900);
}

/**
 * The first message to a customer: who is writing, what this chat is for, and what they can already send
 * before the visit. Sent when the booking arrives, or as the answer to their first message.
 */
export function greeting(name, result) {
  const hello = `Hello${name ? ` ${String(name).trim().split(/\s+/)[0]}` : ""}, this is the assistant of your installer.`;
  if (result.verdict.ready) return `${hello} Everything needed for the visit is already in. Thank you.`;
  return [`${hello} You can send photos and answers here before the visit, so the visit itself is short. One at a time is easiest.`, missingReply(result, 5), "Send *list* at any time to see what is left."].join("\n\n").slice(0, 1400);
}

/** The lines a booking brings: its answers as "Question: answer", and its free notes sentence by sentence. */
export function bookingLines({ name = "", answers = {}, notes = "" } = {}) {
  const who = String(name || "Customer").slice(0, 40), lines = [];
  for (const [question, answer] of Object.entries(answers && typeof answers === "object" ? answers : {}).slice(0, 80)) {
    const q = String(question).replace(/[?:.\s]+$/, "").slice(0, 200), a = String(answer ?? "").trim().slice(0, 500);
    if (q && a) lines.push({ speaker: who, text: `${q}: ${a}${/[.!?]$/.test(a) ? "" : "."}` });
  }
  for (const text of String(notes || "").split(/\n+/).map((t) => t.trim()).filter(Boolean).slice(0, 40)) lines.push({ speaker: who, text: text.slice(0, 2000) });
  return lines;
}

/** The message to the sender when the installer has marked a photo as not right. */
export const unfitMessage = (slotLabel, reason) => `The photo you sent${slotLabel ? ` for *${shortName({ label: slotLabel })}*` : ""} cannot be used: ${String(reason || "it does not show what is needed").replace(/[.\s]+$/, "")}. Please send it again.`;

/** What one message did, as plain facts for a notice on the installer's phone: {fits, usable, reason, noted}. */
export function messageFacts({ before = null, after, file = null }) {
  const slot = file ? Object.values(after.slots || {}).find((s) => s.photos.some((p) => p.file === file)) : null;
  const photo = file ? (slot ? slot.photos.find((p) => p.file === file) : (after.loosePhotos || []).find((p) => p.file === file)) : null;
  const noted = Object.values(after.tasks || {}).filter((t) => !t.hidden && t.state === "filled" && before && before.tasks?.[t.id]?.state !== "filled").map((t) => shortName(t));
  return { fits: slot ? shortName(slot) : null, usable: photo ? !!photo.usable : null, reason: photo?.reason || null, noted };
}

/**
 * The reply to one message: first what that message did (the photo was saved or could not be used, an
 * answer was noted), then what is still missing. The full list is sent when it has changed or when the
 * person asks for it with "list"; otherwise one line with the counts, so the same text is not sent twice.
 */
export function messageReply({ before = null, after, file = null, text = "", repeat = false, hello = "" }) {
  const v = after.verdict, head = [], asked = /^\s*(list|status|what is missing|\?)\s*$/i.test(text);
  if (file) {
    const slot = Object.values(after.slots || {}).find((s) => s.photos.some((p) => p.file === file));
    const photo = slot ? slot.photos.find((p) => p.file === file) : (after.loosePhotos || []).find((p) => p.file === file);
    if (slot && photo.usable) head.push(`Photo saved for *${shortName(slot)}*. Thank you.`);
    else if (photo && !photo.usable) head.push(`That photo could not be used: ${String(photo.reason || "it is not clear enough").replace(/[.\s]+$/, "")}. Please send it again.`);
    else head.push("Photo received. It does not show anything that is still needed.");
  }
  const noted = Object.values(after.tasks || {}).filter((t) => !t.hidden && t.state === "filled" && before && before.tasks?.[t.id]?.state !== "filled");
  if (noted.length) head.push(`Noted: ${noted.slice(0, 3).map((t) => `*${shortName(t)}* is ${t.valueLabel ?? t.value}`).join("; ")}${noted.length > 3 ? `, and ${noted.length - 3} more` : ""}.`);
  else if (text && !asked && !file) head.push("Message received. It did not answer any of the open questions.");
  const shots = v.blockers.filter((b) => b.kind === "photo").length, said = v.blockers.length - shots;
  const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const tail = v.ready ? "Nothing is missing for this visit now."
    : repeat && !asked ? `Still open: ${count(shots, "photo", "photos")} and ${count(said, "answer", "answers")}. Send *list* to see them.`
      : missingReply(after);
  return [hello, head.join("\n"), tail].filter(Boolean).join("\n\n").slice(0, 1400);
}
