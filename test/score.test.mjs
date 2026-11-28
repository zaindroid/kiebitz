// The score is plain code over a result and an answer key.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { scoreVisit, scoreTable, agrees } from "../core/score.mjs";

const key = { items: {
  tile: { label: "Tile type", type: "radio", expected: "Pantile", timeSeconds: 120, also: [130] },
  meter: { label: "Meter kind", type: "radio", expected: "Disc meter", timeSeconds: 40 },
  listed: { label: "Listed", type: "radio", expected: null, timeSeconds: null },
  owner: { label: "Ownership", type: "radio", expected: null, timeSeconds: null },
  pitch: { label: "Roof pitch", type: "text", expected: "35 degrees", timeSeconds: 200, mustContain: ["35"] },
  notes: { label: "Notes", type: "text", expected: "Cellar was flooded once.", timeSeconds: 300, also: [310] },
  later: { label: "Not run", type: "text", expected: "x", timeSeconds: 1 },
} };
const result = { tasks: {
  tile: { state: "filled", valueLabel: "Pantile", evidence: [{ timeSeconds: 130 }] },
  meter: { state: "missing", valueLabel: null, evidence: [] },
  listed: { state: "filled", valueLabel: "No", evidence: [] },
  owner: { state: "unclear", valueLabel: null, evidence: [] },
  pitch: { state: "filled", value: "40°", valueLabel: "40°", evidence: [{ timeSeconds: 150 }] },
  notes: { state: "filled", value: "Flooded in the early years", valueLabel: "Flooded in the early years", evidence: [{ timeSeconds: 310 }] },
} };

test("score: correct, wrong, left open, filled although not stated, quote on the expected line", () => {
  const s = scoreVisit(result, key);
  assert.equal(s.items, 6);                       // the item without a task is not counted
  assert.deepEqual(Object.fromEntries(s.rows.map((r) => [r.id, r.outcome])), { tile: "correct", meter: "open", listed: "extra", owner: "correct", pitch: "wrong", notes: "correct" });
  assert.deepEqual([s.correct, s.wrong, s.leftOpen, s.filledNotStated], [3, 1, 1, 1]);
  assert.deepEqual([s.quoteOnLine, s.quoteOf], [2, 2]);
  assert.match(scoreTable([{ visit: "visit-1", ...s }]), /visit-1\s+6\s+3\s+1\s+1\s+1\s+2\/2/);
});

test("score: a number or a meter number matches whatever the spacing", () => {
  assert.equal(agrees({ value: "1 ITR 0057 2148 69" }, { type: "text", mustContain: ["1ITR0057214869"] }), true);
  assert.equal(agrees({ value: "1.85 m and 71 cm" }, { type: "text", mustContain: ["71", "85"] }), true);
});

test("answer keys: every expected line exists in its transcript and every option is one of the template", () => {
  const template = JSON.parse(readFileSync("data/reonic/checklist.example.en.json", "utf8"));
  const options = new Map();
  for (const b of template.blocks) for (const s of b.segments) for (const i of s.items) {
    if (i.type === "Radio") options.set(i.id, i.parts.map((p) => p.text));
    if (i.type === "Checkbox") for (const p of i.parts) options.set(p.id, ["Yes", "No"]);
    if (i.type === "Freetext") options.set(i.id, null);
  }
  for (const n of [1, 2, 3]) {
    const answers = JSON.parse(readFileSync(`data/answers/visit-${n}.json`, "utf8"));
    const times = new Set(JSON.parse(readFileSync(`data/reonic/${answers.visit}.json`, "utf8")).segments.map((s) => s.timeSeconds));
    for (const [id, a] of Object.entries(answers.items)) {
      assert.ok(options.has(id), `visit ${n}: ${a.label} is an item of the template`);
      if (a.expected == null) continue;
      if (options.get(id)) assert.ok(options.get(id).includes(a.expected), `visit ${n}: ${a.label}`);
      for (const t of [a.timeSeconds, ...(a.also || []), ...(a.earlier || []).map((e) => e.timeSeconds)]) assert.ok(times.has(t), `visit ${n}: ${a.label} line ${t}`);
    }
  }
});
