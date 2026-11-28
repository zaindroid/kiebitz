// Photos: usable or not, which slot, and printed values against said values.
import test from "node:test";
import assert from "node:assert/strict";
import { flatten } from "../core/checklist.mjs";
import { analysePhoto, photoSlots, compareShown, nearReading, wholeReading } from "../core/photos.mjs";
import { runVisit } from "../core/visit.mjs";
import { fakeDecide, fakeGenerate, fakePhoto } from "./fake.mjs";
import { template, startApp, until } from "./helpers.mjs";

const items = flatten(template);
const look = (note, more = {}) => analysePhoto({ buf: fakePhoto(note), mime: "image/jpeg", items, decide: fakeDecide, generate: fakeGenerate, ...more });
const METER = "Meter 1.8.0 (readable meter number and reading)";

test("a dark or blurred photo is rejected with its reason, and nothing is read from it", async () => {
  const dark = await look(`slot=${METER}; dark; read:reading180=48213`);
  assert.equal(dark.usable, false);
  assert.equal(dark.reason, "Too dark or too bright to read.");
  assert.equal(dark.read, null);
  const both = await look("slot=Roof surfaces; blurred; glare");
  assert.equal(both.reason, "Glare or reflections hide the important part. Too blurred to read the details.");
  const slots = photoSlots(items, [{ sourceId: "s1", file: "a.jpg", ...dark }]);
  assert.deepEqual([slots["meter-slot"].state, slots["meter-slot"].reason, slots["roof-slot"].state], ["rejected", "Too dark or too bright to read.", "missing"]);
});

test("a good meter photo fills its slot and its printed values are read", async () => {
  const good = await look(`slot=${METER}; read:meterNumber=1ITR005,reading180=48312.7`);
  assert.deepEqual([good.usable, good.slot.label, good.slot.by], [true, METER, "model"]);
  assert.deepEqual(good.read, { kind: "meter", values: { meterNumber: "1ITR005", reading180: "48312.7", reading280: null } });
  assert.equal(photoSlots(items, [{ sourceId: "s1", file: "a.jpg", ...good }])["meter-slot"].state, "filled");
  const none = await look("a cat");
  assert.equal(none.slot, null);
  const chosen = await look("a cat", { chosenPartId: "roof-slot" });   // the person said where it goes
  assert.deepEqual([chosen.slot.label, chosen.slot.by], ["Roof surfaces", "person"]);
});

test("printed against said: equal confirms, different is a conflict with the line and the photo, unsaid is kept from the photo", () => {
  const line = { timeSeconds: 12, speaker: "Speaker 1", text: "The reading is 48213." };
  const said = (id, label, value) => ({ id, kind: "text", label, state: value ? "filled" : "missing", value, valueLabel: value, confidence: 0.9, evidence: value ? [line] : [] });
  const photo = (values) => ({ sourceId: "s9", file: "m.jpg", usable: true, read: { kind: "meter", values } });

  let tasks = { no: said("no", "Meter number", "1 ITR 005") }, facts = { meter_reading: { ...said("meter_reading", "Meter reading (1.8.0)", "48213"), kind: "fact" } };
  let conflicts = compareShown({ tasks, facts, photos: [photo({ meterNumber: "1ITR005", reading180: "48312.7", reading280: null })] });
  assert.equal(tasks.no.confirmedBy.file, "m.jpg");
  assert.equal(tasks.no.state, "filled");
  assert.equal(facts.meter_reading.state, "unclear");
  assert.deepEqual(facts.meter_reading.candidates.map((c) => [c.value, c.from]), [["48213", "conversation"], ["48312.7", "photo"]]);
  assert.deepEqual(conflicts, [{ id: "meter_reading", label: "Meter reading (1.8.0)", said: "48213", shown: "48312.7", file: "m.jpg", photos: [{ shown: "48312.7", file: "m.jpg" }], text: "said 48213, the photo shows 48312.7", line: { timeSeconds: 12, speaker: "Speaker 1", text: "The reading is 48213." } }]);

  tasks = { no: said("no", "Meter number", null) }; facts = { meter_reading: { ...said("meter_reading", "Meter reading (1.8.0)", "48312"), kind: "fact" } };
  conflicts = compareShown({ tasks, facts, photos: [photo({ meterNumber: "1ITR005", reading180: "048312,7 kWh", reading280: null })] });
  assert.deepEqual(conflicts, []);
  assert.deepEqual([tasks.no.state, tasks.no.value, tasks.no.fromPhoto, tasks.no.shown.file], ["filled", "1ITR005", true, "m.jpg"]);
  assert.equal(facts.meter_reading.confirmedBy.shown, "048312,7 kWh");
  assert.equal(wholeReading("048 312,7 kWh"), "48312");
  assert.equal(nearReading("48213", "48312.7"), true);                 // two digits swapped
  assert.equal(nearReading("48213", "61874"), false);
});

test("in a visit, a required empty slot would bring the installer back, and a filled one does not", async () => {
  const transcript = { meetingName: "t", segments: [{ timeSeconds: 1, speaker: "Speaker 1", text: "The roof is pantile." }] };
  const empty = await runVisit({ template, transcript, decide: fakeDecide, generate: fakeGenerate, photos: [] });
  assert.deepEqual(empty.verdict.blockers.map((b) => [b.id, b.state]), [["roof-slot", "no photo"]]);
  assert.equal(empty.segments[0].ready, false);
  const bad = await runVisit({ template, transcript, decide: fakeDecide, generate: fakeGenerate, photos: [{ sourceId: "s1", file: "r.jpg", ...(await look("slot=Roof surfaces; blurred")) }] });
  assert.deepEqual(bad.verdict.blockers.map((b) => [b.id, b.state, b.reason]), [["roof-slot", "photo rejected", "Too blurred to read the details."]]);
  const full = await runVisit({ template, transcript, decide: fakeDecide, generate: fakeGenerate, photos: [{ sourceId: "s1", file: "r.jpg", ...(await look("slot=Roof surfaces; corrugated_roof")) }, { sourceId: "s2", file: "c.jpg", ...(await look("a cat; glare")) }] });
  assert.equal(full.verdict.ready, true);
  assert.equal(full.segments[0].ready, true);
  assert.deepEqual(full.verdict.risks.map((r) => r.text), ["Corrugated roofing that may contain asbestos"]);
  assert.deepEqual(full.loosePhotos.map((p) => [p.file, p.reason]), [["c.jpg", "Glare or reflections hide the important part."]]);
});

test("server: an uploaded meter photo is compared with what was said", async () => {
  const t = await startApp();
  try {
    const { data: { id } } = await t.call("/api/visits", { method: "POST", json: {} });
    await t.call(`/api/visits/${id}/text`, { method: "POST", json: { text: "The reading on the meter shows 48213 today." } });
    await until(async () => (await t.call(`/api/visits/${id}`)).data.result.facts.meter_reading?.value === "48213");
    const up = await t.call(`/api/visits/${id}/photo`, { method: "POST", body: fakePhoto(`slot=${METER}; read:reading180=48312.7`), headers: { "content-type": "image/jpeg" } });
    assert.equal(up.status, 201);
    const data = await until(async () => { const r = (await t.call(`/api/visits/${id}`)).data; return r.result.slots["meter-slot"].state === "filled" && r; });
    assert.deepEqual(data.result.verdict.conflicts.map((c) => [c.label, c.said, c.shown, c.line.text]), [["Meter reading (1.8.0)", "48213", "48312.7", "The reading on the meter shows 48213 today."]]);
    assert.equal(data.result.slots["meter-slot"].photos[0].file, up.data.file);
    const dark = await t.call(`/api/visits/${id}/photo?slot=roof-slot`, { method: "POST", body: fakePhoto("dark"), headers: { "content-type": "image/jpeg" } });
    assert.equal(dark.status, 201);
    const after = await until(async () => { const r = (await t.call(`/api/visits/${id}`)).data; return r.result.slots["roof-slot"].state === "rejected" && r; });
    assert.equal(after.result.slots["roof-slot"].reason, "Too dark or too bright to read.");
    assert.equal((await t.call(`/api/visits/${id}/photo?slot=nope`, { method: "POST", body: fakePhoto("x"), headers: { "content-type": "image/jpeg" } })).status, 400);
  } finally { await t.close(); }
});

test("every photo that disagrees is listed, and photos that disagree with each other are a conflict of their own", () => {
  const line = { timeSeconds: 12, speaker: "Speaker 1", text: "The reading is 48213." };
  const fact = () => ({ meter_reading: { id: "meter_reading", kind: "fact", label: "Meter reading (1.8.0)", state: "filled", value: "48213", valueLabel: "48213", confidence: 0.9, evidence: [line] } });
  const photo = (file, reading180, meterNumber = null) => ({ sourceId: file, file, usable: true, read: { kind: "meter", values: { meterNumber, reading180, reading280: null } } });

  let facts = fact();
  let conflicts = compareShown({ tasks: {}, facts, photos: [photo("a.jpg", "48312.7"), photo("b.jpg", "48312.7"), photo("c.jpg", "27519.4")] });
  assert.deepEqual(conflicts.map((c) => [c.kind || "said", c.text]), [["said", "said 48213, the photos show 48312.7 and 27519.4"], ["photos", "two photos show different readings: 48312.7 and 27519.4"]]);
  assert.deepEqual(conflicts[0].photos, [{ shown: "48312.7", file: "a.jpg" }, { shown: "48312.7", file: "b.jpg" }, { shown: "27519.4", file: "c.jpg" }]);
  assert.deepEqual(conflicts[1].photos, [{ shown: "48312.7", file: "a.jpg" }, { shown: "27519.4", file: "c.jpg" }]);
  assert.deepEqual(facts.meter_reading.candidates.map((c) => [c.value, c.from]), [["48213", "conversation"], ["48312.7", "photo"], ["27519.4", "photo"]]);

  // one photo agrees with what was said, another does not: confirmed, and the photos still contradict each other
  facts = fact();
  conflicts = compareShown({ tasks: {}, facts, photos: [photo("a.jpg", "48213.2"), photo("c.jpg", "27519.4")] });
  assert.equal(facts.meter_reading.state, "filled");
  assert.equal(facts.meter_reading.confirmedBy.file, "a.jpg");
  assert.deepEqual(conflicts.map((c) => c.text), ["two photos show different readings: 48213.2 and 27519.4"]);

  // photos of two different meters show two readings: that is two meters, not a contradiction
  facts = fact();
  conflicts = compareShown({ tasks: {}, facts, photos: [photo("a.jpg", "48213", "1ESY111"), photo("c.jpg", "27519.4", "1EMH222")] });
  assert.deepEqual(conflicts, []);

  // nobody said it and the photos disagree: nothing is filled in from them
  facts = { meter_reading: { ...fact().meter_reading, state: "missing", value: null, valueLabel: null, evidence: [] } };
  conflicts = compareShown({ tasks: {}, facts, photos: [photo("a.jpg", "48312.7"), photo("c.jpg", "27519.4")] });
  assert.equal(facts.meter_reading.state, "missing");
  assert.equal(conflicts.length, 1);
});
