// The visit store, uploads, and the routes that add sources and report changes.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createStore, transcriptOf, parseLines } from "../core/store.mjs";
import { sniff, checkUpload } from "../core/uploads.mjs";
import { tempDirs, startApp, until, JPEG, PNG } from "./helpers.mjs";

test("store: recorded visits are seeded once, new sources are stamped in order", () => {
  const dirs = tempDirs();
  try {
    let clock = 1_000_000;
    const store = createStore({ dir: dirs.visitsDir, seedDir: dirs.dataDir, now: () => clock });
    assert.deepEqual(store.list().map((v) => [v.id, v.name, v.sources]), [["transcript-1", "Recorded visit", 3]]);
    const visit = store.create({ name: "  Mr. Hoffmann  ", phone: "+49 170 1234567" });
    assert.match(visit.id, /^[a-f0-9]{12}$/);
    assert.equal(visit.phone, "+491701234567");
    clock += 5000;
    const [a, b] = store.addLines(visit.id, [{ speaker: "Installer", text: "The roof is pantile." }, { text: "And the pitch is 35." }]);
    assert.deepEqual([a.timeSeconds, b.timeSeconds], [5, 6]);
    assert.equal(a.origin, "typed");
    const photo = store.addFile(visit.id, JPEG, sniff(JPEG));
    assert.match(photo.file, /^[a-f0-9]{20}\.jpg$/);
    assert.ok(existsSync(join(dirs.visitsDir, visit.id, photo.file)));
    assert.equal(store.filePath(visit.id, "visit.json"), null);                 // only generated names
    assert.equal(store.filePath(visit.id, "../transcript-1/visit.json"), null);
    assert.deepEqual(transcriptOf(store.get(visit.id)).segments.map((s) => s.text), ["The roof is pantile.", "And the pitch is 35."]);
    assert.throws(() => store.get("../etc"), /Unknown visit/);
    // a second start reads what is on disk and does not seed again
    const again = createStore({ dir: dirs.visitsDir, seedDir: dirs.dataDir, now: () => clock });
    assert.equal(again.list().length, 2);
    assert.equal(again.get(visit.id).sources.length, 3);
  } finally { dirs.cleanup(); }
});

test("uploads: the bytes decide what a file is", () => {
  assert.equal(sniff(JPEG).mime, "image/jpeg");
  assert.equal(sniff(PNG).ext, "png");
  assert.equal(sniff(Buffer.from("<html><script>alert(1)</script></html>")), null);
  assert.throws(() => checkUpload(Buffer.from("GIF89a" + "x".repeat(40)), "photo"), /Only JPEG, PNG or WebP/);
  assert.throws(() => checkUpload(Buffer.alloc(0), "photo"), /empty/);
  assert.deepEqual(parseLines("Customer: The roof is pantile.\n\njust a line"), [{ speaker: "Customer", text: "The roof is pantile." }, { speaker: "Speaker 1", text: "just a line" }]);
});

test("server: a posted line that answers an open item changes the result and is announced", async () => {
  const t = await startApp();
  try {
    const made = await t.call("/api/visits", { method: "POST", json: { name: "Test" } });
    assert.equal(made.status, 201);
    const id = made.data.id;
    const first = await t.call(`/api/visits/${id}`);
    assert.equal(first.data.result.tasks.tile.state, "missing");
    assert.equal(first.data.result.verdict.blockers.some((b) => b.id === "tile"), true);

    // listen for changes the way the page does
    const events = [];
    const stream = await fetch(`${t.base}/api/visits/${id}/events`);
    assert.match(stream.headers.get("content-type"), /text\/event-stream/);
    const reader = stream.body.getReader();
    (async () => { for (;;) { const { done, value } = await reader.read().catch(() => ({ done: true })); if (done) break; events.push(...Buffer.from(value).toString().split("\n\n").filter((e) => e.startsWith("event: result")).map((e) => JSON.parse(e.split("data: ")[1]))); } })();

    const posted = await t.call(`/api/visits/${id}/text`, { method: "POST", json: { text: "Looking at it now, the roof is pantile.", speaker: "Installer" } });
    assert.equal(posted.status, 201);
    const event = await until(() => events.find((e) => e.changed.some((c) => c.id === "tile")));
    assert.deepEqual(event.changed.filter((c) => c.id === "tile").map((c) => [c.to, c.valueLabel]), [["filled", "Pantile"]]);
    const after = await t.call(`/api/visits/${id}`);
    assert.equal(after.data.result.tasks.tile.valueLabel, "Pantile");
    assert.equal(after.data.result.tasks.tile.evidence[0].text, "Looking at it now, the roof is pantile.");
    assert.ok(after.data.version > first.data.version);

    // a whole transcript as plain text; the free-text value follows in a later update
    await t.call(`/api/visits/${id}/text`, { method: "POST", body: "Customer: The pitch is 35 degrees.\nInstaller: Thanks.", headers: { "content-type": "text/plain" } });
    await until(async () => (await t.call(`/api/visits/${id}`)).data.result.tasks.pitch.value === "35");
    await reader.cancel();
  } finally { await t.close(); }
});

test("server: uploads are checked, stored under generated names, and errors are plain", async () => {
  const t = await startApp();
  try {
    const { data: { id } } = await t.call("/api/visits", { method: "POST", json: {} });
    const ok = await t.call(`/api/visits/${id}/photo`, { method: "POST", body: JPEG, headers: { "content-type": "image/jpeg", "x-file-name": "../../evil.jpg" } });
    assert.equal(ok.status, 201);
    assert.match(ok.data.file, /^[a-f0-9]{20}\.jpg$/);
    assert.deepEqual(readdirSync(join(t.dirs.visitsDir, id)).filter((f) => f !== "visit.json"), [ok.data.file]);
    const served = await fetch(`${t.base}/api/visits/${id}/files/${ok.data.file}`);
    assert.equal(served.headers.get("content-type"), "image/jpeg");
    assert.equal(served.headers.get("x-content-type-options"), "nosniff");

    const html = await t.call(`/api/visits/${id}/photo`, { method: "POST", body: "<html>" + "x".repeat(40), headers: { "content-type": "image/jpeg" } });
    assert.deepEqual([html.status, html.data.error], [415, "Only JPEG, PNG or WebP photos are taken."]);
    const big = await t.call(`/api/visits/${id}/text`, { method: "POST", body: "a".repeat(2 * 1024 * 1024 + 10), headers: { "content-type": "text/plain" } });
    assert.equal(big.status, 413);
    assert.equal((await t.call("/api/visits/nope")).status, 404);
    assert.equal((await t.call(`/api/visits/${id}/files/visit.json`)).status, 404);
    assert.equal((await t.call(`/api/visits/${id}`, { method: "DELETE" })).status, 405);
    const bad = await t.call("/api/visits", { method: "POST", body: "{not json", headers: { "content-type": "application/json" } });
    assert.deepEqual([bad.status, bad.data.error], [400, "The request is not valid JSON."]);
  } finally { await t.close(); }
});
