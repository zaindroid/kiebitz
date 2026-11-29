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
  const post = (to, message) => {
    if (!ready) return Promise.resolve({ sent: false, reason: "WhatsApp is not set up." });
    const job = chain.then(async () => {
      const wait = last + gapMs - Date.now();
      if (wait > 0) await sleep(wait);
      last = Date.now();
      const res = await fetchImpl(url, { method: "POST", headers: { authorization: auth, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ from: digits(from), to: digits(to), channel: "whatsapp", ...message }), signal: AbortSignal.timeout(20000) });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`Vonage ${res.status}: ${String(json.title || json.detail || "the message was not accepted").slice(0, 200)}`);
      return { sent: true, id: json.message_uuid || null };
    });
    chain = job.catch(() => {});
    return job;
  };
  const send = (to, text) => post(to, { message_type: "text", text: String(text).slice(0, 1000) });
  /** A question with its answers to tap: buttons for up to three, a list to pick from for more. */
  const sendChoices = (to, text, options) => post(to, { message_type: "custom", custom: choiceMessage(text, options) });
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
  return { send, sendChoices, fetchMedia, ready };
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

// What a customer can most easily send from home comes first: these photos, then these questions.
const EASY_PHOTOS = [/meter cabinet/i, /current heating system/i, /nameplate/i, /roof tile/i, /roof surfaces to cover/i];
const EASY_ASKS = [/system size/i, /competing offer/i];
// Not asked on WhatsApp: the date is set where the customer booked, and the rest is for the installer on site.
const NOT_ASKED = [/when should the project/i];
const rank = (order) => (b) => { const at = order.findIndex((re) => re.test(b.label)); return at < 0 ? order.length : at; };
/**
 * The few things to ask for next: at most `max`, the easy ones first. Photos come before questions, because
 * a photo is what a customer can give best from home; `more` are extra things to send, such as the floor plan.
 */
export function nextThings(result, max = 4, more = []) {
  const blockers = result.verdict.blockers || [];
  const shots = blockers.filter((b) => b.kind === "photo").sort((a, b) => rank(EASY_PHOTOS)(a) - rank(EASY_PHOTOS)(b));
  const asks = blockers.filter((b) => b.kind !== "photo" && !NOT_ASKED.some((re) => re.test(b.label))).sort((a, b) => rank(EASY_ASKS)(a) - rank(EASY_ASKS)(b));
  // a mix: a photo, the extra things, another photo, then questions, so a short list shows both kinds
  const photos = [...shots.slice(0, 1), ...more, ...shots.slice(1)], half = Math.ceil(max / 2);
  const take = Math.max(half, max - asks.length);
  return [...photos.slice(0, take), ...asks.slice(0, max - Math.min(take, photos.length)), ...photos.slice(take)].slice(0, max);
}
// A few checklist questions, put the way one would ask a customer.
const PLAINLY = [[/desired system size/i, "How big should the system be (in kWp)"], [/competing offer/i, "Have you received another offer"], [/smart energy management/i, "Do you want smart energy management"]];
const boxLine = (b) => (b.kind === "photo" ? `☐ Photo: ${shortName(b)}` : `☐ ${PLAINLY.find(([re]) => re.test(b.label))?.[1] || shortName(b)}?`);

/** What to send next, as a short checklist: a few open boxes, never the whole list. */
export function missingReply(result, max = 4, more = []) {
  const next = nextThings(result, max, more);
  return next.length ? next.map(boxLine).join("\n") : "✅ That is everything. Thank you!";
}

/**
 * The first message to a customer: short, and with only a few things to send. Sent when the booking
 * arrives, or as the answer to their first message.
 */
export function greeting(name, result, { date = "", more = [] } = {}) {
  const hello = `Hi${name ? ` ${String(name).trim().split(/\s+/)[0]}` : ""}, your installer visit is booked${date ? ` for ${date}` : ""}.`;
  if (!nextThings(result, 4, more).length) return `${hello} We already have everything we need. Thank you!`;
  return [`${hello} To save time on the day, please send me:`, missingReply(result, 4, more), "Just reply here, one at a time."].join("\n\n");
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

/**
 * A message in the customer's own words, read generously: which fixed answer of which open question does
 * it mean? `asks` is [{label, options: [{label}]}]. One request to the decision model; an answer is taken
 * from 0.5. Returns {ask, option} or null.
 */
export async function meantOption({ text, asks, decide, info = {} }) {
  const withOptions = asks.filter((a) => a.options?.length);
  if (!text || !withOptions.length || !decide) return null;
  const questions = Object.fromEntries(withOptions.map((a, i) => [`q${i}`, { type: "choice",
    instructions: `A customer wrote this message to their installer on WhatsApp. Does it answer the question "${a.label}?" Choose the answer it means, also when it is worded loosely or gives a number that falls into a range.`,
    criteria: { ...Object.fromEntries(a.options.map((o, k) => [`o${k}`, o.label])), none: "The message does not answer this question." } }]));
  const answers = await decide([{ type: "text", text: `The customer's message:\n\n${text}` }], questions, { ...info, pass: "whatsapp" });
  let best = null;
  withOptions.forEach((ask, i) => {
    const [id, p = 0] = Object.entries(answers[`q${i}`]?.probabilities || {}).sort((a, b) => b[1] - a[1])[0] || [];
    const option = /^o\d+$/.test(id || "") ? ask.options[Number(id.slice(1))] : null;
    if (option && p >= 0.5 && (!best || p > best.p)) best = { ask, option, p };
  });
  return best;
}

/**
 * WhatsApp's own message with answers to tap. Up to three options are reply buttons (20 characters each);
 * more become a list to pick from (24 characters, with the full text under it). The id of option n is "opt:n".
 */
export function choiceMessage(text, options) {
  const short = (label, max) => (label.length > max ? label.slice(0, max - 1).trimEnd() + "…" : label);
  const body = { text: String(text).slice(0, 1000) };
  if (options.length <= 3) return { type: "interactive", interactive: { type: "button", body, action: { buttons: options.map((o, i) => ({ type: "reply", reply: { id: `opt:${i + 1}`, title: short(o.label, 20) } })) } } };
  return { type: "interactive", interactive: { type: "list", body, action: { button: "Choose", sections: [{ title: "Answers", rows: options.slice(0, 10).map((o, i) => ({ id: `opt:${i + 1}`, title: short(o.label, 24), ...(o.label.length > 24 ? { description: o.label.slice(0, 72) } : {}) })) }] } } };
}

/** A question back to the sender. With options they are numbered, to be answered with the number; without, a plain answer is asked for. */
export const askBack = (question, options) => (options?.length ? [question, ...options.map((o, i) => `${i + 1}. ${o.label}`), "Reply with the number."].join("\n") : `${question}\nPlease reply with just the answer.`);
/** The option a reply means: its number, or its text. Null when it is neither. */
export function pickOption(options, text) {
  const said = String(text ?? "").trim().replace(/[.)\s]+$/, "").toLowerCase(), n = /^\d{1,2}$/.test(said) ? Number(said) : 0;
  return (n ? options[n - 1] : options.find((o) => o.label.toLowerCase() === said)) || null;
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
 * The reply to one message: a tick or a warning for what that message did, then the next few things to
 * send. When nothing has changed the list is left out, so the same text is not sent twice; "list" asks for it.
 */
export function messageReply({ before = null, after, file = null, text = "", repeat = false, hello = "", more = [], did = "" }) {
  const v = after.verdict, head = did ? [did] : [], asked = /^\s*(list|status|what is missing|\?)\s*$/i.test(text);
  if (file) {
    const slot = Object.values(after.slots || {}).find((s) => s.photos.some((p) => p.file === file));
    const photo = slot ? slot.photos.find((p) => p.file === file) : (after.loosePhotos || []).find((p) => p.file === file);
    if (slot && photo.usable) head.push(`✅ Photo: ${shortName(slot)}`);
    else if (photo && !photo.usable) head.push(`⚠️ That photo cannot be used: ${String(photo.reason || "it is not clear enough").replace(/[.\s]+$/, "")}. Please send it again.`);
    else head.push("Thanks for the photo. It is not one of the photos we need.");
  }
  const noted = Object.values(after.tasks || {}).filter((t) => !t.hidden && t.state === "filled" && before && before.tasks?.[t.id]?.state !== "filled");
  for (const t of noted.slice(0, 3)) head.push(`✅ ${shortName(t)}: ${t.valueLabel ?? t.value}`);
  if (!noted.length && text && !asked && !file) head.push("Thanks. That did not answer one of the open points.");
  const left = nextThings(after, 3, more);
  const tail = !left.length ? "✅ That is everything. Thank you!" : repeat && !asked ? "" : `${head.length ? "Next:" : "Still open:"}\n${missingReply(after, 3, more)}`;
  return [hello, head.join("\n"), tail].filter(Boolean).join("\n\n").slice(0, 1200);
}
