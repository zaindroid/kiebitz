// The homeowner's link: nothing without the code, a lock after five wrong codes, and an end after 48 hours.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createLinks, createVerifier, LINK } from "../core/homeowner.mjs";
import { createStore } from "../core/store.mjs";
import { fakePhoto } from "./fake.mjs";
import { startApp, tempDirs } from "./helpers.mjs";

// a stand-in for Vonage Verify: the code is always 4711
const fakeVerifier = () => { const sent = []; return { sent, ready: true, start: async (number) => { sent.push(number); return { requestId: "req-" + sent.length }; }, check: async (requestId, code) => code === "4711" }; };

test("server: an upload is refused without a verified code and accepted after it", async () => {
  const verifier = fakeVerifier();
  const t = await startApp({ verifier, publicBase: "https://kiebitz.example/" });
  try {
    const { data: { id } } = await t.call("/api/visits", { method: "POST", json: { name: "Mr. Hoffmann" } });
    const noPhone = await t.call(`/api/visits/${id}/link`, { method: "POST" });
    assert.deepEqual([noPhone.status, noPhone.data.error], [400, "Add the customer's phone number first. The code is sent to it."]);
    await t.call(`/api/visits/${id}/phone`, { method: "POST", json: { phone: "+49 170 1234567" } });
    const made = await t.call(`/api/visits/${id}/link`, { method: "POST" });
    assert.match(made.data.url, /^https:\/\/kiebitz\.example\/h\/[A-Za-z0-9_-]{32}$/);
    const token = made.data.url.split("/").pop(), h = `/api/h/${token}`;
    assert.ok(!readFileSync(join(t.dirs.visitsDir, id, "visit.json"), "utf8").includes(token), "the token itself is not stored");

    // the page is served, and before the code it learns only the end of the number
    const page = await fetch(`${t.base}/h/${token}`);
    assert.match(await page.text(), /Photos for your installer/);
    assert.equal(page.headers.get("referrer-policy"), "no-referrer");
    assert.deepEqual(Object.keys((await t.call(h)).data).sort(), ["codeSent", "expiresAt", "phoneEnd", "verified"]);
    assert.equal((await t.call(h)).data.phoneEnd, "567");

    const photo = { method: "POST", body: fakePhoto("roof"), headers: { "content-type": "image/jpeg" } };
    const refused = await t.call(`${h}/photo?slot=roof-slot`, photo);
    assert.deepEqual([refused.status, refused.data.error], [401, "Enter the code that was sent to your phone first."]);
    assert.equal((await t.call(`${h}/photo?slot=roof-slot`, { ...photo, headers: { ...photo.headers, "x-session": "made-up" } })).status, 401);
    assert.equal((await t.call(`${h}/verify`, { method: "POST", json: { code: "4711" } })).status, 400);     // no code was asked for yet

    assert.deepEqual((await t.call(`${h}/code`, { method: "POST" })).data, { sent: true, phoneEnd: "567" });
    assert.deepEqual(verifier.sent, ["+491701234567"]);
    assert.equal((await t.call(`${h}/code`, { method: "POST" })).status, 429);                                 // not twice within a minute
    const wrong = await t.call(`${h}/verify`, { method: "POST", json: { code: "0000" } });
    assert.deepEqual([wrong.status, wrong.data.error], [403, "That code is not right. 4 tries left."]);
    const right = await t.call(`${h}/verify`, { method: "POST", json: { code: "4711" } });
    assert.equal(right.status, 200);
    const session = { "x-session": right.data.session };

    const state = await t.call(h, { headers: session });
    assert.deepEqual([state.data.verified, state.data.wanted], [true, [{ id: "roof-slot", label: "Roof surfaces", state: "missing", reason: null }]]);
    const accepted = await t.call(`${h}/photo?slot=roof-slot`, { ...photo, headers: { ...photo.headers, ...session } });
    assert.deepEqual([accepted.status, accepted.data], [201, { usable: true, reason: null, wanted: [] }]);
    const visit = (await t.call(`/api/visits/${id}`)).data;
    assert.equal(visit.result.slots["roof-slot"].state, "filled");
    assert.equal(t.app.store.get(id).sources.at(-1).origin, "homeowner");
    assert.equal((await t.call(`${h}/photo?slot=nope`, { ...photo, headers: { ...photo.headers, ...session } })).status, 400);
    const dark = await t.call(`${h}/photo?slot=meter-slot`, { method: "POST", body: fakePhoto("dark"), headers: { "content-type": "image/jpeg", ...session } });
    assert.deepEqual([dark.data.usable, dark.data.reason], [false, "Too dark or too bright to read."]);

    // a new link replaces the old one
    await t.call(`/api/visits/${id}/link`, { method: "POST" });
    assert.equal((await t.call(h, { headers: session })).status, 404);
    assert.equal((await t.call("/api/h/short")).status, 404);
  } finally { await t.close(); }
});

test("links: five wrong codes lock the link, and it expires after 48 hours", async () => {
  const dirs = tempDirs();
  try {
    let clock = Date.parse("2026-11-28T10:00:00Z");
    const store = createStore({ dir: dirs.visitsDir, now: () => clock }), verifier = fakeVerifier();
    const links = createLinks({ store, verifier, now: () => clock });
    const visit = store.create({ name: "v", phone: "+491701234567" });
    const { token } = links.create(visit.id);
    await links.sendCode(token);
    for (let i = 1; i <= 4; i++) await assert.rejects(links.checkCode(token, "1234"), (e) => e.status === 403 && e.message.includes(`${5 - i} tr`));
    await assert.rejects(links.checkCode(token, "1234"), (e) => e.status === 423);
    await assert.rejects(links.checkCode(token, "4711"), (e) => e.status === 423);       // the right code comes too late
    assert.throws(() => links.state(token), (e) => e.status === 423);

    const fresh = links.create(visit.id).token;
    assert.equal(links.state(fresh).verified, false);
    await links.sendCode(fresh);
    const { session } = await links.checkCode(fresh, "4711");
    assert.equal(links.open(fresh, session).id, visit.id);
    clock += (LINK.hours * 3600 - 1) * 1000;
    assert.equal(links.state(fresh, session).verified, true);
    clock += 2000;
    assert.throws(() => links.open(fresh, session), (e) => e.status === 410 && /expired/.test(e.message));

    // no more than five codes are sent for one link
    const third = links.create(visit.id).token;
    for (let i = 0; i < LINK.maxSends; i++) { await links.sendCode(third); clock += 61000; }
    await assert.rejects(links.sendCode(third), (e) => e.status === 429);
  } finally { dirs.cleanup(); }
});

test("Vonage Verify client: the two calls and their fields", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push([String(url), Object.fromEntries(init.body)]); return new Response(JSON.stringify(calls.length === 1 ? { status: "0", request_id: "abc" } : { status: calls.length === 2 ? "0" : "16" })); };
  const v = createVerifier({ apiKey: "k", apiSecret: "s", fetchImpl });
  assert.deepEqual(await v.start("+49 170 1234567"), { requestId: "abc" });
  assert.equal(await v.check("abc", "4711"), true);
  assert.equal(await v.check("abc", "0000"), false);
  assert.deepEqual(calls[0], ["https://api.nexmo.com/verify/json", { api_key: "k", api_secret: "s", number: "491701234567", brand: "Kiebitz", code_length: "4" }]);
  assert.deepEqual(calls[1], ["https://api.nexmo.com/verify/check/json", { api_key: "k", api_secret: "s", request_id: "abc", code: "4711" }]);
  await assert.rejects(createVerifier({}).start("1"), (e) => e.status === 503);
});
