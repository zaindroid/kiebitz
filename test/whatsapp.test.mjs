// WhatsApp: exported chats, the zip they come in, and live messages through signed webhooks.
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, createHash } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { parseChat, unzip, createWhatsApp, signedByVonage, sameSecret, missingReply, messageReply, greeting, bookingLines, choiceMessage } from "../core/whatsapp.mjs";
import { fakePhoto } from "./fake.mjs";
import { startApp, until } from "./helpers.mjs";

/** A small zip writer for the tests: the first file stored, the others deflated. */
function zip(files) {
  const locals = [], central = [];
  let offset = 0;
  files.forEach(([name, data], i) => {
    const body = i ? deflateRawSync(data) : data, n = Buffer.from(name);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(i ? 8 : 0, 8); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
    const dir = Buffer.alloc(46); dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(i ? 8 : 0, 10); dir.writeUInt32LE(body.length, 20); dir.writeUInt32LE(data.length, 24); dir.writeUInt16LE(n.length, 28); dir.writeUInt32LE(offset, 42);
    locals.push(local, n, body); central.push(dir, n);
    offset += 30 + n.length + body.length;
  });
  const dirSize = central.reduce((sum, b) => sum + b.length, 0), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(dirSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...central, end]);
}
const jwt = (body, secret, claims = {}) => {
  const part = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = `${part({ alg: "HS256", typ: "JWT" })}.${part({ iat: Math.floor(Date.now() / 1000), payload_hash: createHash("sha256").update(body).digest("hex"), ...claims })}`;
  return `Bearer ${head}.${createHmac("sha256", secret).update(head).digest("base64url")}`;
};

test("an exported chat is read in both formats, with multi-line messages and attachments", () => {
  const bracket = parseChat(readFileSync(new URL("../data/samples/whatsapp/_chat.txt", import.meta.url), "utf8"));
  assert.equal(bracket.length, 7);                                      // the encryption notice is not a message
  assert.deepEqual(bracket[2], { sender: "Peter Hoffmann", at: "2026-11-28T09:21:15", text: "Good morning. No, the building is not listed.\nThere is no heritage protection on it, I checked with the town.", attachment: null });
  assert.deepEqual(bracket[5], { sender: "Peter Hoffmann", at: "2026-11-28T09:31:05", text: "", attachment: "00000007-PHOTO-2026-11-28-09-31-05.jpg" });
  const dash = parseChat(["11/28/26, 2:03 PM - Tom Berger: The roof is pantile.", "second line", "11/28/26, 2:05 PM - Anna added Ben", "11/28/26, 12:10 AM - Anna: IMG-20261128-WA0001.jpg (file attached)", "11/28/26, 2:06 PM - Anna: <Media omitted>"].join("\r\n"));
  assert.deepEqual(dash, [{ sender: "Tom Berger", at: "2026-11-28T14:03:00", text: "The roof is pantile.\nsecond line", attachment: null }, { sender: "Anna", at: "2026-11-28T00:10:00", text: "", attachment: "IMG-20261128-WA0001.jpg" }]);
  assert.deepEqual(parseChat("28/11/2026, 14:03 - Tom: Hello").map((m) => m.at), ["2026-11-28T14:03:00"]);
  assert.deepEqual(parseChat("no chat here"), []);
});

test("the zip is unpacked with limits, and names are never paths", () => {
  const files = unzip(zip([["_chat.txt", Buffer.from("hello")], ["../../evil/photo.jpg", fakePhoto("x")]]));
  assert.deepEqual(files.map((f) => [f.name, f.data.length]), [["_chat.txt", 5], ["photo.jpg", fakePhoto("x").length]]);
  assert.throws(() => unzip(Buffer.from("not a zip at all, just some text")), /not a zip/);
  assert.throws(() => unzip(zip([["a.txt", Buffer.from("x")], ["big.bin", Buffer.alloc(5000)]]), { maxFile: 1000 }), /too large/);
});

test("server: an imported chat fills an item with the message as evidence, and its photo goes to its slot", async () => {
  const t = await startApp();
  try {
    const { data: { id } } = await t.call("/api/visits", { method: "POST", json: {} });
    const chat = ["[28.11.26, 09:21:15] Peter Hoffmann: Looking at it now, the roof is pantile.", "[28.11.26, 09:31:05] Peter Hoffmann: <attached: 00000007-PHOTO-2026-11-28-09-31-05.jpg>", "[28.11.26, 09:32:00] Peter Hoffmann: <attached: missing.jpg>"].join("\n");
    const sent = await t.call(`/api/visits/${id}/chat`, { method: "POST", body: zip([["WhatsApp Chat/_chat.txt", Buffer.from(chat)], ["00000007-PHOTO-2026-11-28-09-31-05.jpg", fakePhoto("slot=Roof surfaces")]]), headers: { "content-type": "application/zip" } });
    assert.deepEqual([sent.status, sent.data], [201, { messages: 1, photos: 1, voice: 0, skipped: 1 }]);
    const data = await until(async () => { const d = (await t.call(`/api/visits/${id}`)).data; return d.result.tasks.tile.state === "filled" && d.result.slots["roof-slot"].state === "filled" && d; });
    const quote = data.result.tasks.tile.evidence[0];
    assert.deepEqual([quote.speaker, quote.text, quote.message, quote.at, quote.origin], ["Peter Hoffmann", "Looking at it now, the roof is pantile.", true, "2026-11-28T09:21:15", "whatsapp"]);
    // the plain text file alone works too
    const plain = await t.call(`/api/visits/${id}/chat`, { method: "POST", body: "28/11/2026, 14:03 - Tom: The pitch is 35 degrees.", headers: { "content-type": "text/plain" } });
    assert.equal(plain.data.messages, 1);
    assert.equal((await t.call(`/api/visits/${id}/chat`, { method: "POST", body: "nothing to see", headers: { "content-type": "text/plain" } })).status, 400);
  } finally { await t.close(); }
});

test("server: a signed inbound message from a linked number fills the item and gets a short reply", async () => {
  const replies = [];
  const whatsapp = { send: async (to, text) => { replies.push([to, text]); return { sent: true }; }, fetchMedia: async (url) => { assert.equal(url, "https://api.nexmo.com/v1/files/abc"); return fakePhoto("slot=Roof surfaces"); } };
  const t = await startApp({ whatsapp, signatureSecret: "sig-secret", webhookSecret: "url-secret" });
  try {
    const { data: { id } } = await t.call("/api/visits", { method: "POST", json: { name: "Linked", phone: "+49 170 1234567" } });
    const post = (body, headers) => t.call("/webhooks/inbound", { method: "POST", body, headers: { "content-type": "application/json", ...headers } });
    const text = JSON.stringify({ channel: "whatsapp", message_type: "text", from: "491701234567", to: "14157386102", text: "Looking at it now, the roof is pantile.", message_uuid: "m-1", timestamp: "2026-11-28T10:00:00Z", profile: { name: "Peter" } });

    assert.equal((await post(text, {})).status, 401);                                             // not signed
    assert.equal((await post(text, { authorization: jwt(text, "wrong") })).status, 401);
    assert.equal((await post(text, { authorization: jwt(text + " ", "sig-secret") })).status, 401); // signed for another body
    const ok = await post(text, { authorization: jwt(text, "sig-secret") });
    assert.deepEqual([ok.status, ok.data.visit, ok.data.messages], [200, id, 1]);
    assert.deepEqual((await post(text, { authorization: jwt(text, "sig-secret") })).data, { ignored: true });   // delivered twice

    const data = await until(async () => { const d = (await t.call(`/api/visits/${id}`)).data; return d.result.tasks.tile.state === "filled" && d; });
    assert.deepEqual([data.result.tasks.tile.valueLabel, data.result.tasks.tile.evidence[0].speaker, data.result.tasks.tile.evidence[0].message], ["Pantile", "Peter", true]);
    await until(() => replies.length === 1);
    assert.deepEqual(replies[0], ["491701234567", "Hi Peter, this is the assistant of your installer.\n\n✅ Tile type: Pantile\n\nNext:\n☐ Photo: Roof surfaces\n☐ Photo: Floor plan of the house (a paper plan is fine)"]);

    // an image, proved by the shared secret in the address instead of a signature
    const image = JSON.stringify({ channel: "whatsapp", message_type: "image", from: "491701234567", image: { url: "https://api.nexmo.com/v1/files/abc" }, message_uuid: "m-2" });
    const viaKey = await t.call("/webhooks/inbound?key=url-secret", { method: "POST", body: image, headers: { "content-type": "application/json" } });
    assert.deepEqual([viaKey.status, viaKey.data.photos], [200, 1]);
    await until(() => replies.length === 2);
    assert.equal(replies[1][1], "✅ Photo: Roof surfaces\n\nNext:\n☐ Photo: Floor plan of the house (a paper plan is fine)");

    // a number that is not linked to a visit is ignored, and nothing is sent to it
    const stranger = JSON.stringify({ channel: "whatsapp", message_type: "text", from: "4915100000000", text: "The roof is flat tile.", message_uuid: "m-3" });
    assert.deepEqual((await post(stranger, { authorization: jwt(stranger, "sig-secret") })).data, { ignored: true });
    assert.equal(replies.length, 2);
    // the installer says the photo is not right: it no longer fills its slot, and the sender is asked for another one
    const sent = Object.values((await t.call(`/api/visits/${id}`)).data.result.slots).find((x) => x.photos.length).photos[0];
    assert.deepEqual([sent.usable, sent.origin], [true, "whatsapp"]);
    const unfit = await t.call(`/api/visits/${id}/files/${sent.file}/unfit`, { method: "POST", json: { reason: "This is the garage, not the roof." } });
    assert.deepEqual([unfit.status, unfit.data], [200, { ok: true, told: true }]);
    assert.equal(replies[2][1], "The photo you sent for *Roof surfaces* cannot be used: This is the garage, not the roof. Please send it again.");
    const roof = await until(async () => { const s = Object.values((await t.call(`/api/visits/${id}`)).data.result.slots).find((x) => x.photos.length); return s.state === "rejected" && s; });
    assert.deepEqual([roof.photos[0].usable, roof.photos[0].marked, roof.photos[0].reason], [false, true, "This is the garage, not the roof."]);
    assert.equal((await t.call(`/api/visits/${id}/files/00000000000000000000.jpg/unfit`, { method: "POST", json: {} })).status, 404);
    assert.equal((await t.call("/webhooks/status", { method: "POST", body: "{}", headers: { authorization: jwt("{}", "sig-secret") } })).status, 200);
    assert.equal((await t.call("/webhooks/status", { method: "POST", body: "{}" })).status, 401);
  } finally { await t.close(); }
});

test("sending: basic auth to the sandbox, one message after the other with a gap, media only from Vonage", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url: String(url), at: Date.now(), init }); return new Response(JSON.stringify({ message_uuid: "u" + calls.length }), { status: 202, headers: { "content-type": "application/json" } }); };
  const wa = createWhatsApp({ apiKey: "key", apiSecret: "secret", from: "+1 415 738 6102", fetchImpl, gapMs: 120 });
  const out = await Promise.all([wa.send("+49 170 1234567", "one"), wa.send("491701234567", "two"), wa.send("491701234567", "three")]);
  assert.deepEqual(out.map((o) => o.id), ["u1", "u2", "u3"]);
  assert.deepEqual(calls.map((c) => JSON.parse(c.init.body).text), ["one", "two", "three"]);
  assert.ok(calls[1].at - calls[0].at >= 110 && calls[2].at - calls[1].at >= 110, "at least the gap between two messages");
  assert.equal(calls[0].url, "https://messages-sandbox.nexmo.com/v1/messages");
  assert.equal(calls[0].init.headers.authorization, "Basic " + Buffer.from("key:secret").toString("base64"));
  assert.deepEqual(JSON.parse(calls[0].init.body), { from: "14157386102", to: "491701234567", message_type: "text", text: "one", channel: "whatsapp" });
  await assert.rejects(wa.fetchMedia("https://evil.example/steal", 1000), /only fetched from Vonage/);
  await assert.rejects(wa.fetchMedia("http://api.nexmo.com/v1/files/x", 1000), /only fetched from Vonage/);
  assert.deepEqual(await createWhatsApp({}).send("1", "x"), { sent: false, reason: "WhatsApp is not set up." });
});

test("signatures, shared secret and the reply text", () => {
  const body = Buffer.from('{"a":1}');
  assert.equal(signedByVonage(jwt(body, "s"), body, "s"), true);
  assert.equal(signedByVonage(jwt(body, "s"), body, ""), false);
  assert.equal(signedByVonage(jwt(body, "s", { iat: Math.floor(Date.now() / 1000) - 3600 }), body, "s"), false);   // an old token, replayed
  assert.equal(signedByVonage("Bearer a.b", body, "s"), false);
  assert.equal(sameSecret("abc", "abc"), true);
  assert.equal(sameSecret("abd", "abc"), false);
  assert.equal(sameSecret("", ""), false);
  const blockers = [{ label: "Tile type", state: "missing" }, { label: "Ownership", state: "unclear" }, { label: "A?", state: "missing" }, { label: "B", state: "missing" }, { label: "Roof: Roof surfaces", kind: "photo" }];
  assert.equal(missingReply({ verdict: { ready: false, blockers } }, 3), "☐ Photo: Roof surfaces\n☐ Tile type?\n☐ Ownership?"); // a few boxes, never the whole list
  // the reply to one message: what it did first, and the list only when it changed or is asked for
  const roof = { id: "roof", label: "Roof: Roof surfaces", photos: [{ file: "a.jpg", usable: true }, { file: "dark.jpg", usable: false, reason: "Too dark." }] };
  const after = { verdict: { ready: false, blockers }, slots: { roof }, tasks: { tile: { id: "tile", label: "Tile type", state: "filled", valueLabel: "Pantile" } }, loosePhotos: [{ file: "cat.jpg", usable: true }] };
  assert.equal(messageReply({ before: { tasks: {} }, after, text: "Pantile.", repeat: true }), "✅ Tile type: Pantile");
  assert.equal(messageReply({ before: after, after, text: "Hello", repeat: true }).split("\n")[0], "Thanks. That did not answer one of the open points.");
  assert.equal(messageReply({ before: after, after, text: "List", repeat: true }), "Still open:\n" + missingReply(after, 3));
  assert.equal(messageReply({ before: after, after, file: "a.jpg", repeat: true }).split("\n")[0], "✅ Photo: Roof surfaces");
  assert.equal(messageReply({ before: after, after, file: "dark.jpg", repeat: true }).split("\n")[0], "⚠️ That photo cannot be used: Too dark. Please send it again.");
  assert.equal(messageReply({ before: after, after, file: "cat.jpg", repeat: true }).split("\n")[0], "Thanks for the photo. It is not one of the photos we need.");
  assert.equal(messageReply({ before: after, after: { ...after, verdict: { ready: true, blockers: [] } }, file: "a.jpg" }), "✅ Photo: Roof surfaces\n\n✅ That is everything. Thank you!");
});

test("a booking opens the visit with what the customer answered there, and greets them on WhatsApp with what is left", async () => {
  assert.deepEqual(bookingLines({ name: "Peter Example", answers: { "Tile type?": "Pantile", Empty: " " }, notes: "We own the house.\nIt is detached." }),
    [{ speaker: "Peter Example", text: "Tile type: Pantile." }, { speaker: "Peter Example", text: "We own the house." }, { speaker: "Peter Example", text: "It is detached." }]);
  assert.equal(greeting("Peter Example", { verdict: { ready: false, blockers: [{ label: "Roof: Roof surfaces", kind: "photo" }] } }),
    "Hi Peter, your installer visit is booked. To save time on the day, please send me:\n\n☐ Photo: Roof surfaces\n\nJust reply here, one at a time.");
  const replies = [];
  const whatsapp = { send: async (to, text) => { replies.push([to, text]); return { sent: true }; }, fetchMedia: async () => null };
  const t = await startApp({ whatsapp, webhookSecret: "url-secret" });
  try {
    const made = await t.call("/api/bookings", { method: "POST", json: { name: "Peter Example", phone: "+49 170 7654321", job: "Solar PV", answers: { "Tile type": "The roof is pantile" } } });
    assert.deepEqual([made.status, made.data.name, made.data.lines, made.data.greeted], [201, "Solar PV, Peter Example", 1, true]);
    assert.equal(replies[0][0], "+491707654321");
    assert.match(replies[0][1], /^Hi Peter, your installer visit is booked\./);
    const data = (await t.call(`/api/visits/${made.data.id}`)).data;
    assert.deepEqual([data.result.tasks.tile.valueLabel, data.result.tasks.tile.evidence[0].origin], ["Pantile", "booking"]);
    // their first message is not greeted a second time
    const text = JSON.stringify({ channel: "whatsapp", message_type: "text", from: "491707654321", text: "Hello", message_uuid: "b-1", profile: { name: "Peter" } });
    await t.call("/webhooks/inbound?key=url-secret", { method: "POST", body: text, headers: { "content-type": "application/json" } });
    await until(() => replies.length === 2);
    assert.equal(/^Hi Peter/.test(replies[1][1]), false);
    // a booking without a phone number is taken too, and nobody is written to
    const quiet = await t.call("/api/bookings", { method: "POST", json: { name: "No Phone", notes: "The roof is pantile." } });
    assert.deepEqual([quiet.status, quiet.data.greeted, replies.length], [201, false, 2]);
  } finally { await t.close(); }
});

test("an answer or a photo that cannot be placed is asked back with numbered choices, and the number settles it", async () => {
  const replies = [];
  const whatsapp = { send: async (to, text) => { replies.push(text); return { sent: true }; }, fetchMedia: async () => fakePhoto("nothing useful") };
  const t = await startApp({ whatsapp, webhookSecret: "k" });
  try {
    const made = await t.call("/api/bookings", { method: "POST", json: { name: "Peter", phone: "+49 170 7654321" } });
    const say = async (message) => {
      const n = replies.length;
      await t.call("/webhooks/inbound?key=k", { method: "POST", body: JSON.stringify({ channel: "whatsapp", from: "491707654321", profile: { name: "Peter" }, message_uuid: "u" + n, ...message }), headers: { "content-type": "application/json" } });
      await until(() => replies.length > n);
      return replies.at(-1);
    };
    // words that fit no option: the question is put with its options
    assert.equal(await say({ message_type: "text", text: "Saturday works for us" }), "I could not match that to the checklist. Tile type?\n1. Pantile\n2. Flat tile\nReply with the number.");
    assert.equal(await say({ message_type: "text", text: "1" }), "✅ Tile type: Pantile\n\nNext:\n☐ Photo: Roof surfaces\n☐ Photo: Floor plan of the house (a paper plan is fine)");
    // a photo the check cannot place: the sender says which one it is
    assert.equal(await say({ message_type: "image", image: { url: "https://api.nexmo.com/v1/files/abc" } }), "Thanks for the photo. Which one is it?\n1. Roof surfaces\n2. Floor plan of the house\n3. None of these\nReply with the number.");
    assert.equal(await say({ message_type: "text", text: "1" }), "✅ Photo: Roof surfaces\n\nNext:\n☐ Photo: Floor plan of the house (a paper plan is fine)");
    // the floor plan is asked for too; a photo said to be the plan waits for the installer on the plan page
    assert.equal(await say({ message_type: "image", image: { url: "https://api.nexmo.com/v1/files/abc" } }), "Thanks for the photo. Which one is it?\n1. Floor plan of the house\n2. None of these\nReply with the number.");
    assert.equal(await say({ message_type: "text", text: "1" }), "✅ Floor plan\n\n✅ That is everything. Thank you!");
    const plan = (await t.call(`/api/visits/${made.data.id}/plan`)).data;
    assert.deepEqual([plan.has, /^[a-f0-9]{20}\.jpg$/.test(plan.photo)], [false, true]);
    const data = (await t.call(`/api/visits/${made.data.id}`)).data;
    assert.equal(Object.values(data.result.slots).find((slot) => slot.label === "Roof: Roof surfaces").state, "filled");
  } finally { await t.close(); }
});

test("questions go out as buttons to tap where WhatsApp takes them, and a tapped button is the answer", async () => {
  // up to three answers are buttons, more are a list; long labels are cut for the button and kept whole below it
  const two = choiceMessage("Which one is it?", [{ label: "Roof surfaces" }, { label: "None of these" }]).interactive;
  assert.deepEqual([two.type, two.action.buttons.map((b) => [b.reply.id, b.reply.title])], ["button", [["opt:1", "Roof surfaces"], ["opt:2", "None of these"]]]);
  const five = choiceMessage("How big?", ["< 5 kWp", "5-7 kWp", "7-10 kWp", "10-15 kWp", "As much as possible on the whole roof"].map((label) => ({ label }))).interactive;
  assert.deepEqual([five.type, five.action.sections[0].rows.length, five.action.sections[0].rows[4]], ["list", 5, { id: "opt:5", title: "As much as possible on…", description: "As much as possible on the whole roof" }]);

  const texts = [], asked = [];
  const whatsapp = { send: async (to, text) => { texts.push(text); return { sent: true }; }, sendChoices: async (to, text, options) => { asked.push([text, options.map((o) => o.label)]); return { sent: true }; }, fetchMedia: async () => null };
  const t = await startApp({ whatsapp, webhookSecret: "k" });
  try {
    await t.call("/api/bookings", { method: "POST", json: { name: "Peter", phone: "+49 170 7654321" } });
    const inbound = (message) => t.call("/webhooks/inbound?key=k", { method: "POST", body: JSON.stringify({ channel: "whatsapp", from: "491707654321", profile: { name: "Peter" }, ...message }), headers: { "content-type": "application/json" } });
    await inbound({ message_type: "text", text: "Saturday works for us", message_uuid: "c-1" });
    await until(() => asked.length === 1);
    assert.deepEqual(asked[0], ["I could not match that to the checklist. Tile type?", ["Pantile", "Flat tile"]]);
    await inbound({ message_type: "reply", reply: { id: "opt:2", title: "Flat tile" }, message_uuid: "c-2" });
    await until(() => texts.length === 2);
    assert.equal(texts[1].split("\n")[0], "✅ Tile type: Flat tile");
  } finally { await t.close(); }
});
