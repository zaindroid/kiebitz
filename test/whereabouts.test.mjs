// Where the installer is without tracking: from what is said, from the photo just taken, and steps that stay in the room.
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { roomFromTalk, roomQuestion, pinOfPhoto, WHEREABOUTS } from "../core/whereabouts.mjs";
import { tracedFigure } from "../twin/plan.mjs";
import { stepWithin, roomAt } from "../public/pose.js";
import { reasonText, alertText } from "../public/map.js";
import { fakeDecide, fakePhoto } from "./fake.mjs";
import { template, startApp, tempDirs, until } from "./helpers.mjs";

const figure = tracedFigure([{ name: "Hall", points: [[0, 0], [4, 0], [4, 3], [0, 3]] }, { name: "Boiler room", points: [[4, 0], [8, 0], [8, 3], [4, 3]] }]);
const talk = (...lines) => lines.map((text, i) => ({ timeSeconds: i * 10 + 5, speaker: i % 2 ? "Speaker 2" : "Speaker 1", text }));

test("what is said moves the position only when the model is sure, and the line is kept as the reason", async () => {
  const q = roomQuestion(figure);
  assert.deepEqual(q.criteria, { "room-1": "Hall", "room-2": "Boiler room", not_clear: "It is not clear from this which room they are in." });
  const found = await roomFromTalk({ figure, segments: talk("Good morning.", "Come in.", "Shall we look at the heating?", "Yes, down here is the boiler room."), decide: fakeDecide });
  assert.deepEqual([found.room.id, found.room.name, found.p, found.line], ["room-2", "Boiler room", 0.9, { timeSeconds: 35, speaker: "Speaker 2", text: "Yes, down here is the boiler room." }]);
  assert.equal(await roomFromTalk({ figure, segments: talk("Good morning.", "Coffee?"), decide: fakeDecide }), null);       // no room is named
  const unsure = async () => ({ room: { probabilities: { "room-2": WHEREABOUTS.sureFrom - 0.01, not_clear: 0.2 } } });
  assert.equal(await roomFromTalk({ figure, segments: talk("Somewhere near the boiler."), decide: unsure }), null);         // not sure enough
  // only the last six lines are looked at
  let seen = "";
  await roomFromTalk({ figure, segments: talk("We start in the hall.", "a", "b", "c", "d", "e", "f"), decide: async (input) => { seen = input[0].text; return {}; } });
  assert.equal(seen.includes("hall"), false);
  // rooms without real names cannot be told apart by talk: nothing is asked
  let asked = 0;
  const nameless = tracedFigure([{ name: "", points: [[0, 0], [4, 0], [4, 3], [0, 3]] }]);
  assert.equal(await roomFromTalk({ figure: nameless, segments: talk("In the hall."), decide: async () => { asked++; return {}; } }), null);
  assert.equal(asked, 0);
});

test("a photo is taken where its slot's pin is; steps never leave the room", () => {
  const slots = { cab: { id: "cab", label: "Meter cabinet: Open meter cabinet", photos: [{ file: "a.jpg", usable: true }, { file: "dark.jpg", usable: false }] }, roof: { id: "roof", label: "Roof", photos: [{ file: "r.jpg", usable: true }] } };
  const pins = [{ id: "cab", x: 2.5, y: 2, label: "Meter cabinet" }];
  assert.deepEqual(pinOfPhoto(pins, slots, "a.jpg").pin, pins[0]);
  assert.equal(pinOfPhoto(pins, slots, "dark.jpg"), null);       // a rejected photo says nothing
  assert.equal(pinOfPhoto(pins, slots, "r.jpg"), null);          // its slot has no pin
  const rooms = figure.parts.slice(1).map((p) => ({ id: p.id, points: p.solids[0].points }));
  assert.equal(roomAt(rooms, { x: 2, y: 2 }).id, "room-1");
  const inside = stepWithin(rooms, { x: 2, y: 2 }, 90, 0.7);
  assert.deepEqual([+inside.x.toFixed(2), +inside.y.toFixed(2)], [2.7, 2]);
  assert.deepEqual(stepWithin(rooms, { x: 4.2, y: 2 }, 90, 0.7), { x: 4.2, y: 2 });   // the wall to the boiler room is 0.3 m away: the step is not taken
  const free = stepWithin(rooms, { x: 20, y: 20 }, 0, 0.7);                              // not in any room: nothing holds the step back
  assert.deepEqual([free.x, +free.y.toFixed(2)], [20, 19.3]);
  assert.equal(reasonText({ reason: { kind: "line", text: "Down here." } }), 'Heard: "Down here."');
  assert.equal(reasonText({ reason: { kind: "photo", slot: "Open meter cabinet" } }), 'From the photo for "Open meter cabinet".');
  assert.equal(alertText({ alert: [{ text: "Old screw-in fuses" }] }), "Careful here: Old screw-in fuses.");
  assert.equal(alertText({ alert: [] }), "");
});

test("server: a photo and a heard line each move the position with their reason, and a hazard is reported once", async () => {
  const dirs = tempDirs();
  const withCabinet = structuredClone(template);
  withCabinet.blocks[0].segments[1].items.push({ id: "cab-item", type: "Image", title: "Photos of the meter cabinet", description: "", parts: [{ id: "cab", title: "Open meter cabinet", description: "", required: false, maxAttachments: 3, allowedAttachmentType: "Image" }] });
  writeFileSync(join(dirs.dataDir, "checklist.example.en.json"), JSON.stringify(withCabinet));
  const t = await startApp({ dataDir: dirs.dataDir, visitsDir: dirs.visitsDir });
  try {
    const { data: { id } } = await t.call("/api/visits", { method: "POST", json: {} });
    await t.call(`/api/visits/${id}/plan/trace`, { method: "POST", json: { rooms: [{ name: "Hall", points: [[0, 0], [4, 0], [4, 3], [0, 3]] }, { name: "Boiler room", points: [[4, 0], [8, 0], [8, 3], [4, 3]] }] } });
    await t.call(`/api/visits/${id}`);
    const where = async () => (await t.call(`/api/visits/${id}/position`)).data.last;

    // the installer photographs the open meter cabinet: old fuses show, and the pin for it is in the hall
    const up = await t.call(`/api/visits/${id}/photo`, { method: "POST", body: fakePhoto("slot=Open meter cabinet; screw_fuses"), headers: { "content-type": "image/jpeg" } });
    let at = await until(async () => { const p = await where(); return p?.source === "photo" && p; });
    assert.deepEqual([at.roomName, at.reason, at.accuracy], ["Hall", { kind: "photo", file: up.data.file, slot: "Open meter cabinet" }, 1]);
    assert.deepEqual(at.alert.map((h) => h.text), ["Old screw-in fuses or a spinning-disc meter"]);

    // still next to it: the hazard is near, but it is not announced again
    const again = (await t.call(`/api/visits/${id}/position`, { method: "POST", json: { x: at.x + 0.5, y: at.y } })).data;
    assert.deepEqual([again.near.length, again.alert, again.reason], [1, [], null]);
    // a phone cannot claim a position came from the conversation
    assert.equal((await t.call(`/api/visits/${id}/position`, { method: "POST", json: { x: 1, y: 1, source: "conversation" } })).data.source, "tap");

    // what is said next puts them in the boiler room
    await t.call(`/api/visits/${id}/text`, { method: "POST", json: { text: "Right, down here is the boiler room.", speaker: "Customer" } });
    at = await until(async () => { const p = await where(); return p?.source === "conversation" && p; });
    assert.deepEqual([at.roomName, at.reason.kind, at.reason.text, at.reason.sure, at.near], ["Boiler room", "line", "Right, down here is the boiler room.", 0.9, []]);
    // more talk in the same room does not throw a finer position away
    await t.call(`/api/visits/${id}/position`, { method: "POST", json: { x: 7, y: 1, source: "sensors" } });
    await t.call(`/api/visits/${id}/text`, { method: "POST", json: { text: "The boiler room is quite low.", speaker: "Installer" } });
    await new Promise((r) => setTimeout(r, 150));
    assert.deepEqual([(await where()).source, (await where()).x], ["sensors", 7]);
  } finally { await t.close(); dirs.cleanup(); }
});
