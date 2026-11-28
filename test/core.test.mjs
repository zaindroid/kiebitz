// Runs with: node --test
// A fake decision model stands in for the API, so the combining rules are tested without a network.
import test from "node:test";
import assert from "node:assert/strict";
import { flatten, visibility, tasksOf } from "../core/checklist.mjs";
import { makePassages } from "../core/passages.mjs";
import { transcriptQuestions, photoQuestions, riskQuestions, NOT_STATED } from "../core/questions.mjs";
import { combine, runVisit, DEFAULTS } from "../core/visit.mjs";
import { fakeDecide } from "./fake.mjs";

const template = { type: "h360Offer", blocks: [{ name: "House", textColor: "#000", backgroundColor: "#fff", segments: [
  { name: "Roof", textColor: "#000", backgroundColor: "#fff", items: [
    { id: "tile", type: "Radio", title: "Tile type", description: "", required: true, isDropdown: false, parts: [{ id: "pan", text: "Pantile" }, { id: "flat", text: "Flat tile" }] },
    { id: "heritage", type: "Radio", title: "Building status", description: "", required: true, isDropdown: false, parts: [{ id: "listed", text: "Heritage listed" }, { id: "plain", text: "Ordinary building" }] },
    { id: "permit", type: "Image", title: "Permit", description: "", conditionalAction: { action: "show", condition: { type: "partFilled", filled: true, itemId: "heritage", partId: "listed" } },
      parts: [{ id: "permit-photo", title: "Heritage permit", description: "", required: true, maxAttachments: 1, allowedAttachmentType: "Image" }] },
    { id: "sig", type: "Signature", title: "Signature", description: "", required: true, locksSegment: true, signingPersonType: "User" },
  ] },
  { name: "Cellar", textColor: "#000", backgroundColor: "#fff", items: [
    { id: "meter", type: "Radio", title: "Meter kind", description: "", required: true, isDropdown: false, parts: [{ id: "digital", text: "Digital meter" }, { id: "disc", text: "Disc meter" }] },
    { id: "water", type: "Checkbox", title: "Hot water", description: "", parts: [{ id: "tank", text: "storage tank", required: false }, { id: "instant", text: "instant heater", required: false }] },
    { id: "quality", type: "Checkbox", title: "Photo quality check", description: "", parts: [{ id: "q1", text: "No reflections", required: false }] },
    { id: "meter-photo-a", type: "Image", title: "Meter", description: "", parts: [{ id: "slot-a", title: "Meter 1.8.0", description: "", required: false, maxAttachments: 1, allowedAttachmentType: "Image" }] },
    { id: "meter-photo-b", type: "Image", title: "Meter again", description: "", parts: [{ id: "slot-b", title: "Meter 1.8.0", description: "", required: false, maxAttachments: 1, allowedAttachmentType: "Image" }] },
  ] },
] }] };

const say = ["A: Hello.", "B: Come in.", "A: What tiles are on the roof?", "B: I think flat tile.", "A: Fine.", "B: Coffee?", "A: Please.", "B: Here.",
  "B: There is a storage tank in the cellar.", "A: Good.", "B: Mind the step.", "A: Thanks.", "A: Looking at it now, the roof is pantile.", "B: Oh.", "A: And it is an ordinary building?", "B: Yes."];
const transcript = { meetingName: "Test visit", segments: say.map((line, i) => ({ timeSeconds: i * 10, speaker: line[0] === "A" ? "Speaker 1" : "Speaker 2", text: line.slice(3) })) };

test("passages overlap and cover every line", () => {
  const p = makePassages(transcript.segments, 4, 1);
  assert.equal(p[0].lines.length, 4);
  assert.equal(p[1].start, 3);
  assert.equal(p.at(-1).end, transcript.segments.length - 1);
});

test("questions come from the template; the photo quality item is not asked of the transcript", () => {
  const { questions } = transcriptQuestions(flatten(template));
  assert.deepEqual(Object.keys(questions).sort(), ["heritage", "instant", "meter", "tank", "tile"]);
  assert.ok(NOT_STATED in questions.tile.criteria);
});

test("photo slots with the same label are one option", () => {
  const { slotOptions, slotParts } = photoQuestions(flatten(template));
  const key = Object.keys(slotOptions).find((k) => slotOptions[k] === "Meter 1.8.0");
  assert.deepEqual(slotParts[key], ["slot-a", "slot-b"]);
  assert.deepEqual(Object.keys(riskQuestions("Open meter cabinet")), ["risk_screw_fuses"]);
  assert.deepEqual(Object.keys(riskQuestions("Meter 1.8.0")), []);
});

test("combine: nothing said is missing, a split with no passage behind it is unclear", () => {
  assert.equal(combine([], [{ id: NOT_STATED, p: 0.8 }], DEFAULTS).state, "missing");
  const split = combine([], [{ id: "semi", p: 0.58 }, { id: "single", p: 0.27 }], DEFAULTS);
  assert.equal(split.state, "unclear");
  assert.deepEqual(split.candidates.map((c) => c.id), ["semi", "single"]);
  assert.equal(combine([], [{ id: "yes", p: 0.9 }], DEFAULTS).state, "filled");
  // the two passes name different options: unclear, never a silent pick
  const clash = combine([{ passage: 3, value: "single", p: 0.84 }], [{ id: "semi", p: 0.58 }, { id: "single", p: 0.27 }], DEFAULTS);
  assert.equal(clash.state, "unclear");
  // the whole conversation decides between passages; the other statement is kept and marked as later
  const both = combine([{ passage: 2, value: "yes", p: 0.8 }, { passage: 9, value: "no", p: 0.9 }], [{ id: "yes", p: 0.55 }], DEFAULTS);
  assert.equal(both.value, "yes");
  assert.deepEqual(both.others.map((x) => [x.value, x.when]), [["no", "later"]]);
  // the whole conversation names nothing: its leaning among the stated options beats "the latest passage wins"
  const lean = combine([{ passage: 2, value: "yes", p: 0.89 }, { passage: 9, value: "no", p: 0.9 }], [{ id: "not_stated", p: 0.61 }, { id: "yes", p: 0.34 }], DEFAULTS);
  assert.equal(lean.value, "yes");
  assert.deepEqual(lean.others.map((x) => [x.value, x.when]), [["no", "later"]]);
  // a weak vote for another option is noise, not a change
  assert.equal(combine([{ passage: 2, value: "yes", p: 0.75 }, { passage: 9, value: "no", p: 0.95 }], [{ id: "no", p: 0.9 }], DEFAULTS).others.length, 0);
});

test("a visit: later statement wins, quotes are exact lines, hidden items do not block", async () => {
  const r = await runVisit({ template, transcript, decide: fakeDecide, options: { passageSize: 4, overlap: 1 } });
  const tile = r.tasks.tile;
  assert.equal(tile.state, "filled");
  assert.equal(tile.valueLabel, "Pantile");
  assert.equal(tile.evidence[0].text, "Looking at it now, the roof is pantile.");
  assert.equal(tile.evidence[0].timeSeconds, 120);
  assert.equal(tile.other[0].valueLabel, "Flat tile");
  assert.equal(tile.other[0].when, "earlier");
  assert.equal(tile.other[0].evidence[0].text, "I think flat tile.");
  assert.ok(transcript.segments.some((s) => s.text === tile.evidence[0].text), "the quote is a line of the source");
  assert.equal(r.tasks.heritage.valueLabel, "Ordinary building");
  assert.equal(r.tasks.tank.value, "yes");
  assert.equal(r.tasks.instant.state, "missing");
  assert.equal(r.tasks.meter.state, "missing");
  assert.deepEqual(r.verdict.blockers.map((b) => b.id), ["meter"]);          // instant heater is not required
  assert.deepEqual(r.verdict.toConfirm.map((c) => c.id), ["tile"]);
  assert.equal(r.segments.find((s) => s.name === "Roof").ready, true);       // the permit photo is hidden, the signature is a person's job
  assert.equal(r.segments.find((s) => s.name === "Cellar").ready, false);
  assert.equal(r.verdict.pending.signatures, 1);
});

test("show/hide follows the template: the permit slot appears only for a listed building", () => {
  const shown = visibility(template, (item, part) => item === "heritage" && part === "listed");
  const hidden = visibility(template, () => false);
  assert.equal(shown.hiddenItems.has("permit"), false);
  assert.equal(hidden.hiddenItems.has("permit"), true);
  assert.equal(tasksOf(flatten(template).find((i) => i.id === "sig"))[0].person, true);
});

test("live: the checklist follows the conversation and never looks ahead", async () => {
  const { runLive, checkpoints } = await import("../core/live.mjs");
  assert.deepEqual(checkpoints(30), [14, 24, 30]);
  assert.deepEqual(checkpoints(5), [5]);
  const template = { blocks: [{ name: "B", segments: [{ name: "S", items: [
    { id: "tile", type: "Radio", title: "Tile type", required: true, parts: [{ id: "flat", text: "Flat tile" }, { id: "pan", text: "Pantile" }] }] }] }] };
  const segments = Array.from({ length: 30 }, (_, i) => ({ timeSeconds: i * 10, speaker: "A", text: i === 20 ? "It is pantile." : "Nothing here." }));
  const steps = await runLive({ template, transcript: { meetingName: "t", segments }, decide: fakeDecide });
  assert.deepEqual(steps.map((s) => s.upTo), [0, 14, 24, 30]);
  assert.deepEqual(steps.map((s) => s.result.tasks.tile.state), ["missing", "missing", "filled", "filled"]);
  assert.deepEqual(steps[2].changed.map((c) => [c.id, c.to, c.valueLabel]), [["tile", "filled", "Pantile"]]);
  assert.equal(steps[2].result.tasks.tile.votes, undefined);
});

test("live: a heard answer stays until another is heard or the conversation contradicts itself", async () => {
  const { keepHeard } = await import("../core/live.mjs");
  const step = (a, b) => ({ tasks: { a: { id: "a", label: "A", ...a }, b: { id: "b", label: "B", ...b } },
    verdict: { ready: false, blockers: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }, segments: [{ open: ["A", "B"], ready: false }] });
  const heard = {};
  keepHeard(heard, step({ state: "filled", value: "x" }, { state: "filled", value: "y" }));
  // less sure on a longer text: unclear without two sources, then missing. Both keep the heard answer.
  const weak = keepHeard(heard, step({ state: "unclear", value: null, candidates: [{ value: "x", p: 0.5 }] }, { state: "filled", value: "y" }));
  assert.equal(weak.tasks.a.value, "x");
  const gone = keepHeard(heard, step({ state: "missing", value: null }, { state: "filled", value: "z" }));
  assert.equal(gone.tasks.a.state, "filled");
  assert.equal(gone.tasks.b.value, "z");
  assert.deepEqual(gone.verdict.blockers.map((x) => x.id), ["b"]);
  assert.deepEqual(gone.segments[0].open, ["B"]);
  // never heard and merely unsure: shown as not heard while the visit runs, as unclear at the end
  const unsure = () => step({ state: "filled", value: "x" }, { state: "filled", value: "z" });
  const early = unsure(); early.tasks.c = { id: "c", label: "C", state: "unclear", value: null, candidates: [{ value: "q", p: 0.4 }] };
  assert.equal(keepHeard({}, early).tasks.c.state, "missing");
  const end = unsure(); end.tasks.c = { id: "c", label: "C", state: "unclear", value: null, candidates: [{ value: "q", p: 0.4 }] };
  assert.equal(keepHeard({}, end, true).tasks.c.state, "unclear");
  // a real contradiction turns it unclear
  const clash = keepHeard(heard, step({ state: "unclear", value: null, candidates: [{ value: "x", from: "whole conversation" }, { value: "w", from: "one passage" }] }, { state: "filled", value: "z" }));
  assert.equal(clash.tasks.a.state, "unclear");
  // the contradiction stays on the table while the visit runs; the last step shows what the full run says
  assert.equal(keepHeard(heard, step({ state: "filled", value: "x" }, { state: "filled", value: "z" })).tasks.a.state, "unclear");
  assert.equal(keepHeard(heard, step({ state: "filled", value: "x" }, { state: "filled", value: "z" }), true).tasks.a.state, "filled");
});
