// Free-text values: a text model proposes, code keeps only what an exact line states.
import test from "node:test";
import assert from "node:assert/strict";
import { flatten } from "../core/checklist.mjs";
import { readValues, textFields, lineAt } from "../core/values.mjs";
import { runVisit } from "../core/visit.mjs";
import { fakeDecide, fakeGenerate } from "./fake.mjs";

const text = (id, title, required = false) => ({ id, type: "Freetext", title, description: "", required, rows: 1, isSingleLine: true });
const template = { type: "h360Offer", blocks: [
  { name: "House", textColor: "#000", backgroundColor: "#fff", segments: [{ name: "Roof", textColor: "#000", backgroundColor: "#fff", items: [
    { id: "tile", type: "Radio", title: "Tile type", description: "", required: true, isDropdown: false, parts: [{ id: "pan", text: "Pantile" }, { id: "flat", text: "Flat tile" }] },
    text("pitch", "Roof pitch"), text("cabinet", "Cabinet code", true),
    { id: "meter-photo", type: "Image", title: "Meter", description: "", parts: [{ id: "slot", title: "Meter 1.8.0 (readable meter number and reading)", description: "", required: false, maxAttachments: 1, allowedAttachmentType: "Image" }] },
  ] }] },
  { name: "Grid", textColor: "#000", backgroundColor: "#fff", segments: [
    { name: "PV", textColor: "#000", backgroundColor: "#fff", items: [text("meter-a", "Meter number")] },
    { name: "Heat pump", textColor: "#000", backgroundColor: "#fff", items: [text("meter-b", "Meter number")] },
  ] },
] };
const say = ["A: Hello.", "B: The roofer said the pitch is 40, roughly.", "A: The roof is pantile.", "A: The number on the meter is 1ITR005.", "B: Coffee?", "A: The reading shows 48213 today.",
  "B: Here is the invoice, the pitch is 35.", "A: Thanks."];
const transcript = { meetingName: "Test visit", segments: say.map((line, i) => ({ timeSeconds: i * 10 + 0.5, speaker: line[0] === "A" ? "Speaker 1" : "Speaker 2", text: line.slice(3) })) };
const items = flatten(template);

test("text fields: same-named items are asked once, and a slot that wants a reading adds a fact", () => {
  const fields = textFields(items);
  assert.deepEqual(fields.map((f) => [f.label, f.targets.length]), [["Roof pitch", 1], ["Cabinet code", 1], ["Meter number", 2], ["Meter reading (1.8.0)", 1]]);
  assert.equal(lineAt(transcript.segments, 60.5), 6);
  assert.equal(lineAt(transcript.segments, 64), -1);                 // not the time of any line
});

test("a later value replaces the earlier one, both with their exact lines", async () => {
  const r = await readValues({ items, transcript, generate: fakeGenerate, decide: fakeDecide });
  assert.equal(r.tasks.pitch.state, "filled");
  assert.equal(r.tasks.pitch.value, "35");
  assert.equal(r.tasks.pitch.evidence[0].text, "Here is the invoice, the pitch is 35.");
  assert.deepEqual(r.tasks.pitch.other.map((x) => [x.value, x.when, x.evidence[0].timeSeconds]), [["40", "earlier", 10.5]]);
  assert.equal(r.tasks["meter-a"].value, "1");                       // the stand-in only reads digits; both items get it
  assert.equal(r.tasks["meter-b"].evidence[0].timeSeconds, 30.5);
  assert.equal(r.tasks.cabinet.state, "missing");
  assert.equal(r.facts.meter_reading.value, "48213");
});

test("a value is dropped when its line does not exist or does not state it", async () => {
  const generate = async () => ({ f0: { value: "35", lineSeconds: 999 }, f1: { value: "7", lineSeconds: 0.5 }, f2: { value: "1ITR005", lineSeconds: 30.5, more: [{ value: "2XYZ", lineSeconds: 40.5 }] } });
  const r = await readValues({ items, transcript, generate, decide: fakeDecide });
  assert.equal(r.tasks.pitch.state, "missing");                      // no line at 999 s
  assert.equal(r.tasks.cabinet.state, "missing");                    // "Hello." does not say 7
  assert.equal(r.tasks["meter-a"].value, "1ITR005");                 // kept, the second claim is not
  assert.deepEqual(r.dropped.map((d) => d.value), ["7", "2XYZ"]);
});

test("in a visit, text items are tasks: a required one that is missing blocks, the rest are filled with a quote", async () => {
  const r = await runVisit({ template, transcript, decide: fakeDecide, generate: fakeGenerate, options: { passageSize: 4, overlap: 1 } });
  assert.equal(r.tasks.pitch.kind, "text");
  assert.equal(r.verdict.pending.text, 0);
  assert.deepEqual(r.verdict.blockers.map((b) => b.id), ["cabinet"]);
  assert.deepEqual(r.verdict.toConfirm.map((c) => c.id), ["pitch"]);
  const without = await runVisit({ template, transcript, decide: fakeDecide, options: { passageSize: 4, overlap: 1 } });
  assert.equal(without.verdict.pending.text, 4);                     // no text model: still to do, as before
});
