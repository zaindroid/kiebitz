// Offline: the parts that are plain code. What is open is worked out without a server, and queued
// entries are sent in order when the connection is back.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { visibility } from "../core/checklist.mjs";
import { openThings, withLocal } from "../public/open.js";
import { drain } from "../public/queue.js";
import { startApp } from "./helpers.mjs";

const radio = (id, title, parts, more = {}) => ({ id, type: "Radio", title, description: "", required: true, isDropdown: false, parts: parts.map(([pid, text]) => ({ id: pid, text })), ...more });
const template = { type: "h360Offer", blocks: [{ name: "House", segments: [{ name: "Roof", items: [
  radio("heritage", "Building status", [["listed", "Heritage listed"], ["plain", "Ordinary building"]]),
  { id: "permit", type: "Image", title: "Permit", description: "", conditionalAction: { action: "show", condition: { type: "partFilled", filled: true, itemId: "heritage", partId: "listed" } },
    parts: [{ id: "permit-photo", title: "Heritage permit", description: "", required: true, maxAttachments: 1, allowedAttachmentType: "Image" }] },
  radio("tile", "Tile type", [["pan", "Pantile"], ["flat", "Flat tile"]]),
] }] }] };
const missing = (id, label) => ({ id, label, state: "missing", evidence: [] });
const result = { tasks: { heritage: missing("heritage", "Building status"), tile: missing("tile", "Tile type") }, slots: { "permit-photo": { state: "missing", photos: [] } }, hiddenItems: ["permit"],
  verdict: { ready: false, blockers: [{ id: "heritage", label: "Building status", state: "missing" }, { id: "tile", label: "Tile type", state: "missing" }], toConfirm: [] } };

test("offline: a tapped option counts as answered and the show/hide rules follow it, without a server", () => {
  assert.deepEqual(openThings(template, result).map((t) => t.id), ["heritage", "tile"]);
  const queued = [{ visit: "v", kind: "text", thing: "heritage", label: "Building status", pick: { value: "listed", label: "Heritage listed" }, text: "Building status: Heritage listed." },
    { visit: "v", kind: "photo", thing: "x", blob: null }, { visit: "v", kind: "text", thing: null, text: "A free sentence." }];
  const shown = withLocal(template, result, queued, visibility);
  assert.deepEqual(openThings(template, shown).map((t) => [t.id, t.kind]), [["permit-photo", "photo"], ["tile", "choice"]]);  // the permit slot appeared
  assert.deepEqual(shown.verdict.blockers.map((b) => b.id), ["tile"]);
  assert.equal(shown.tasks.heritage.local, true);
  assert.equal(result.tasks.heritage.state, "missing");                                                                  // the server's result is not touched
  const plain = withLocal(template, result, [{ ...queued[0], pick: { value: "plain", label: "Ordinary building" } }], visibility);
  assert.deepEqual(openThings(template, plain).map((t) => t.id), ["tile"]);
  assert.equal(withLocal(template, result, [], visibility), result);
});

test("offline: the queue is sent in order and stops at the first entry that cannot go out", async () => {
  const sent = [], removed = [];
  const offline = () => Object.assign(new Error("No connection."), { offline: true });
  const entries = [{ key: 1, text: "a" }, { key: 2, text: "b" }, { key: 3, text: "c" }, { key: 4, text: "d" }];
  let out = await drain(entries, async (e) => { if (e.key === 3) throw offline(); sent.push(e.text); }, async (key) => removed.push(key));
  assert.deepEqual([sent, removed, out], [["a", "b"], [1, 2], { sent: 2, dropped: 0, left: 2 }]);
  // back online: the rest goes out; an entry the server refuses is dropped and does not block the others
  out = await drain(entries.slice(2), async (e) => { if (e.key === 3) throw new Error("Unknown visit."); sent.push(e.text); }, async (key) => removed.push(key));
  assert.deepEqual([sent, removed, out], [["a", "b", "d"], [1, 2, 3, 4], { sent: 1, dropped: 1, left: 0 }]);
});

test("the app shell: every file the service worker keeps is served, and the rules file is the one the server uses", async () => {
  const t = await startApp({ publicDir: new URL("../public", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1") });
  try {
    const shell = JSON.parse(readFileSync(new URL("../public/sw.js", import.meta.url), "utf8").match(/const SHELL = (\[[^\]]+\])/)[1]);
    for (const path of shell) assert.equal((await fetch(t.base + path)).status, 200, path);
    assert.equal(await (await fetch(t.base + "/lib/checklist.mjs")).text(), readFileSync(new URL("../core/checklist.mjs", import.meta.url), "utf8"));
    const sw = await fetch(t.base + "/sw.js");
    assert.match(sw.headers.get("content-type"), /javascript/);
    assert.match(sw.headers.get("content-security-policy"), /worker-src 'self'/);
  } finally { await t.close(); }
});
