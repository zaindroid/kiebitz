// The homeowner's link: a page where missing photos can be added after the visit.
// The link alone is not enough. Before an upload is taken, a code is sent to the visit's phone number with
// Vonage Verify and has to be typed in. Tokens are random and expire after 48 hours; five wrong codes
// lock the link. Only hashes of the token and of the session key are stored.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const LINK = { hours: 48, maxWrong: 5, maxSends: 5, sendGapMs: 60000 };
const hash = (value) => createHash("sha256").update(String(value)).digest("hex");
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };
const fail = (status, message) => Object.assign(new Error(message), { status, plain: true });

/** Vonage Verify: send a code to a phone, then check what was typed. As in tools/try-vonage.mjs. */
export function createVerifier({ apiKey, apiSecret, fetchImpl = fetch, brand = "Kiebitz" } = {}) {
  const ready = !!(apiKey && apiSecret);
  const post = async (path, fields) => {
    const res = await fetchImpl("https://api.nexmo.com" + path, { method: "POST", body: new URLSearchParams({ api_key: apiKey, api_secret: apiSecret, ...fields }), signal: AbortSignal.timeout(20000) });
    const text = await res.text();
    try { return JSON.parse(text); } catch { return { status: String(res.status), error_text: text.slice(0, 200) }; }
  };
  return {
    ready,
    /** -> {requestId} */
    async start(number) {
      if (!ready) throw fail(503, "Codes cannot be sent from this server.");
      const r = await post("/verify/json", { number: String(number).replace(/\D/g, ""), brand, code_length: "4" });
      if (r.status !== "0") throw fail(502, "The code could not be sent. Please try again in a moment.");
      return { requestId: r.request_id };
    },
    /** -> true when the code is the one that was sent */
    async check(requestId, code) {
      if (!ready) throw fail(503, "Codes cannot be checked on this server.");
      const r = await post("/verify/check/json", { request_id: requestId, code });
      return r.status === "0";
    },
  };
}

export function createLinks({ store, verifier, now = () => Date.now() }) {
  /** The visit a token belongs to, with its link, or an error that says why not. */
  function find(token) {
    if (!/^[A-Za-z0-9_-]{32}$/.test(String(token))) throw fail(404, "This link is not valid.");
    const visit = store.byLink(hash(token));
    if (!visit) throw fail(404, "This link is not valid.");
    const link = visit.link;
    if (now() > link.expiresAt) throw fail(410, "This link has expired. Please ask your installer for a new one.");
    if (link.locked) throw fail(423, "This link is locked after too many wrong codes. Please ask your installer for a new one.");
    return { visit, link };
  }
  const save = (visit, patch) => store.update(visit.id, { link: { ...visit.link, ...patch } });
  const verified = (link, session) => !!session && !!link.sessionHash && same(hash(session), link.sessionHash);

  return {
    /** A new link for a visit. The old one stops working. The token is returned once and not kept. */
    create(visitId) {
      const visit = store.get(visitId);
      if (!visit.phone) throw fail(400, "Add the customer's phone number first. The code is sent to it.");
      const token = randomBytes(24).toString("base64url");
      store.update(visitId, { link: { tokenHash: hash(token), createdAt: now(), expiresAt: now() + LINK.hours * 3600 * 1000, wrong: 0, sends: 0, lastSend: 0, locked: false, requestId: null, sessionHash: null } });
      return { token, expiresAt: new Date(now() + LINK.hours * 3600 * 1000).toISOString() };
    },
    /** What the page may know before a code was entered: nothing about the visit but the end of the number. */
    state(token, session) {
      const { visit, link } = find(token);
      return { verified: verified(link, session), phoneEnd: visit.phone.replace(/\D/g, "").slice(-3), codeSent: !!link.requestId, expiresAt: new Date(link.expiresAt).toISOString() };
    },
    async sendCode(token) {
      const { visit, link } = find(token);
      if (link.sends >= LINK.maxSends) throw fail(429, "No more codes can be sent for this link. Please ask your installer for a new one.");
      if (now() - link.lastSend < LINK.sendGapMs) throw fail(429, "A code was just sent. Please wait a minute before asking for another.");
      const { requestId } = await verifier.start(visit.phone);
      save(visit, { requestId, sends: link.sends + 1, lastSend: now() });
      return { sent: true, phoneEnd: visit.phone.replace(/\D/g, "").slice(-3) };
    },
    /** -> {session} when the code is right. A wrong code counts; the fifth one locks the link. */
    async checkCode(token, code) {
      const { visit, link } = find(token);
      if (!link.requestId) throw fail(400, "Ask for a code first.");
      if (!/^\d{4,6}$/.test(String(code))) throw fail(400, "The code is 4 digits.");
      if (await verifier.check(link.requestId, String(code))) {
        const session = randomBytes(24).toString("base64url");
        save(visit, { sessionHash: hash(session), wrong: 0, requestId: null, verifiedAt: now() });
        return { session };
      }
      const wrong = link.wrong + 1, locked = wrong >= LINK.maxWrong;
      save(visit, { wrong, locked });
      throw fail(locked ? 423 : 403, locked ? "This link is locked after too many wrong codes. Please ask your installer for a new one." : `That code is not right. ${LINK.maxWrong - wrong} ${LINK.maxWrong - wrong === 1 ? "try" : "tries"} left.`);
    },
    /** The visit, only for a session that entered the right code. */
    open(token, session) {
      const { visit, link } = find(token);
      if (!verified(link, session)) throw fail(401, "Enter the code that was sent to your phone first.");
      return visit;
    },
  };
}
