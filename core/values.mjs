// Free-text items (meter number, roof pitch, passage sizes, distances, notes).
//
//   1. One request per visit asks a Gemini model for each field's value and the line that states it.
//   2. Code checks every answer: the line must exist, and the decision model must confirm (0.6 or more)
//      that this very line states this value. Anything that fails is dropped.
//
// So a value only ever reaches the checklist together with an exact transcript line. A later value
// replaces an earlier one; the earlier one is kept under `other`, as for closed questions.
import { clean } from "./checklist.mjs";
import { makePassages, quoteOf as lineQuote, oneLine } from "./passages.mjs";
import { pool } from "./decide.mjs";

/** Things the checklist has no field for but a photo slot asks to be readable. Compared with photos later. */
export const FACTS = [
  { id: "meter_reading", when: /reading/i, label: "Meter reading (1.8.0)", ask: "The reading of the main electricity meter, register 1.8.0, as digits." },
  { id: "feed_in_reading", when: /2\.8\.0/, label: "Meter reading (2.8.0)", ask: "The reading of register 2.8.0 (fed into the grid) of the electricity meter, as digits." },
  { id: "heating_nameplate", when: /nameplate/i, label: "Nameplate of the current heating", ask: "Maker, model, year and power in kW of the current heating, as read from its nameplate." },
];

/** Freetext items -> fields to ask about. Items with the same title and description are asked once. */
export function textFields(items) {
  const fields = [];
  for (const item of items.filter((i) => i.type === "Freetext")) {
    const label = clean(item.title), hint = clean(item.description);
    const same = fields.find((f) => f.kind === "text" && f.label === label && f.hint === hint);
    if (same) same.targets.push({ id: item.id, segmentKey: item.segmentKey });
    else fields.push({ key: `f${fields.length}`, kind: "text", label, hint, targets: [{ id: item.id, segmentKey: item.segmentKey }] });
  }
  const slotLabels = items.filter((i) => i.type === "Image").flatMap((i) => i.parts.map((p) => clean(p.title) || clean(i.title)));
  for (const fact of FACTS) if (slotLabels.some((l) => fact.when.test(l))) fields.push({ key: `f${fields.length}`, kind: "fact", label: fact.label, hint: fact.ask, targets: [{ id: fact.id, segmentKey: null }] });
  return fields;
}

const SYSTEM = [
  "You read the transcript of an installer's visit to a customer's house and pull out values for a form.",
  "Use only what is said in the transcript. Never guess and never calculate.",
  "Keep to what the line itself says and add no words of your own.",
  "For each field give the value as short as possible, and lineSeconds: the number in square brackets at the start of the one line that states it.",
  "Write numbers as digits and spelled-out serial numbers as one string of characters.",
  "If a value is corrected later in the visit, give the later value and list the replaced one under earlier, with its line.",
  "A field that collects remarks can have several separate facts: put the most important one in value and each further one under more, each with its own line.",
  "Answer every field. If the transcript does not state a field, return null for its value and lineSeconds.",
].join(" ");

const PAIR = { type: "OBJECT", properties: { value: { type: "STRING" }, lineSeconds: { type: "NUMBER" } }, required: ["value", "lineSeconds"] };
const FIELD = { type: "OBJECT", required: ["value", "lineSeconds"], propertyOrdering: ["value", "lineSeconds", "earlier", "more"],
  properties: { value: { type: "STRING", nullable: true }, lineSeconds: { type: "NUMBER", nullable: true }, earlier: { type: "ARRAY", items: PAIR }, more: { type: "ARRAY", items: PAIR } } };
// one required property per field, so the model has to answer every one of them
const schemaFor = (fields) => ({ type: "OBJECT", required: fields.map((f) => f.key), propertyOrdering: fields.map((f) => f.key), properties: Object.fromEntries(fields.map((f) => [f.key, FIELD])) });

/** The closed question behind every kept value. Numbers may be spelled out in the line, and a guess still counts as said. */
export const checkQuestion = (seconds, label, value) =>
  `Is this value said in the line that starts with [${seconds}s]? Numbers may be spelled out in words, and the speaker may be unsure. Field: ${label}. Value: ${value}.`;

const promptLine = (s) => `[${s.timeSeconds}] ${s.speaker}: ${oneLine(s.text)}`;

/** The index of the line a model pointed at, or -1. The seconds must be those of a real line. */
export function lineAt(segments, seconds) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds)) return -1;
  let best = -1, gap = Infinity;
  segments.forEach((s, i) => { const d = Math.abs(s.timeSeconds - seconds); if (d < gap) { gap = d; best = i; } });
  return gap <= 0.5 ? best : -1;
}

export async function readValues({ items, transcript, generate, decide, options = {} }) {
  const o = { lineMin: 0.6, passageSize: 14, overlap: 4, concurrency: 4, ...options };
  const fields = textFields(items), segments = transcript.segments;
  const empty = { tasks: {}, facts: {}, dropped: [], counts: { fields: fields.length, claims: 0, kept: 0, checkRequests: 0 } };
  if (!fields.length) return empty;

  const ask = fields.map((f) => `${f.key}: ${f.label}${f.hint ? ` (${f.hint})` : ""}`).join("\n");
  const text = `Fields:\n${ask}\n\nTranscript of the visit${transcript.meetingName ? ` "${transcript.meetingName}"` : ""}:\n\n${segments.map(promptLine).join("\n")}`;
  // nothing said yet: every field is open, and no model is asked
  const answer = !segments.length ? {} : await generate({ system: SYSTEM, parts: [{ text }], schema: schemaFor(fields), info: { pass: "values" } });

  // every (field, value, line) the model named, as long as the line exists
  const claims = [];
  for (const field of fields) {
    const row = answer?.[field.key];
    if (!row || typeof row !== "object") continue;
    const add = (role, pair) => {
      const value = clean(pair?.value).slice(0, 400), line = lineAt(segments, pair?.lineSeconds);
      if (value && !/^(none|null|n\/a|unknown|not stated|-+)$/i.test(value) && line >= 0) claims.push({ field, role, value, line });
    };
    add("value", row);
    for (const pair of Array.isArray(row.more) ? row.more.slice(0, 6) : []) add("more", pair);
    for (const pair of Array.isArray(row.earlier) ? row.earlier.slice(0, 3) : []) add("earlier", pair);
  }

  // check: does that line state that value? Asked of the passage the line sits deepest in.
  const passages = makePassages(segments, o.passageSize, o.overlap);
  const home = (line) => {
    let best = 0, depth = -1;
    for (const p of passages) { if (line < p.start || line > p.end) continue; const d = Math.min(line - p.start, p.end - line); if (d > depth) { depth = d; best = p.index; } }
    return best;
  };
  const byPassage = new Map();
  for (const c of claims) { const p = home(c.line); if (!byPassage.has(p)) byPassage.set(p, []); byPassage.get(p).push(c); }
  await pool([...byPassage].map(([pi, list]) => async () => {
    const questions = {};
    list.forEach((c, i) => {
      questions[`c${i}`] = { type: "noul", instructions: checkQuestion(Math.round(segments[c.line].timeSeconds), c.field.label, c.value) };
    });
    const answers = await decide([{ type: "text", text: `Part of a site visit conversation.\n\n${passages[pi].text}` }], questions, { pass: "value-check" });
    list.forEach((c, i) => { c.score = answers[`c${i}`]?.noul ?? 0; });
  }), o.concurrency);

  const quoteOf = (c) => lineQuote(segments[c.line], segments[c.line - 1], c.score, true);
  const tasks = {}, facts = {};
  let kept = 0;
  for (const field of fields) {
    const ok = claims.filter((c) => c.field === field && c.score >= o.lineMin);
    const main = [...ok.filter((c) => c.role === "value"), ...ok.filter((c) => c.role === "more")];
    // a correction belongs to a field with one value; a list of remarks has no "earlier"
    const earlier = main.length === 1 ? ok.filter((c) => c.role === "earlier" && c.value !== main[0].value) : [];
    kept += main.length + earlier.length;
    const value = main.length ? [...new Set(main.map((c) => c.value))].join("; ") : null;
    for (const target of field.targets) {
      const task = {
        id: target.id, itemId: target.id, kind: field.kind, label: field.label, segmentKey: target.segmentKey,
        state: main.length ? "filled" : "missing", value, valueLabel: value,
        confidence: main.length ? +Math.min(...main.map((c) => c.score)).toFixed(2) : 0,
        evidence: main.map(quoteOf), parts: main.map((c) => ({ value: c.value, timeSeconds: segments[c.line].timeSeconds })),
        ...(earlier.length ? { other: earlier.map((c) => ({ value: c.value, valueLabel: c.value, when: "earlier", evidence: [quoteOf(c)] })) } : {}),
      };
      if (field.kind === "fact") facts[target.id] = task; else tasks[target.id] = task;
    }
  }
  // what the model said but the line check refused, for --debug and the run log
  const dropped = claims.filter((c) => !(c.score >= o.lineMin)).map((c) => ({ label: c.field.label, role: c.role, value: c.value, timeSeconds: segments[c.line].timeSeconds, score: +(c.score ?? 0).toFixed(2) }));
  return { tasks, facts, dropped, counts: { fields: fields.length, claims: claims.length, kept, checkRequests: byPassage.size } };
}

/**
 * What of these values had been said by `seconds` into the visit. Used when a recorded visit is played
 * back: a value appears when its line is heard, and a value that is corrected later shows first as it was.
 */
export function valuesSoFar(read, seconds) {
  const cutTask = (task) => {
    const parts = (task.parts || []).filter((p) => p.timeSeconds <= seconds);
    const other = (task.other || []).filter((x) => x.evidence.every((e) => e.timeSeconds <= seconds));
    if (parts.length) {
      const value = [...new Set(parts.map((p) => p.value))].join("; "), evidence = task.evidence.filter((e) => e.timeSeconds <= seconds);
      const { other: _, ...rest } = task;
      return { ...rest, value, valueLabel: value, evidence, parts, ...(other.length ? { other } : {}) };
    }
    if (other.length) { // only the value that is replaced later has been said so far
      const { other: _, ...rest } = task, first = other[0];
      return { ...rest, state: "filled", value: first.value, valueLabel: first.value, evidence: first.evidence, parts: [{ value: first.value, timeSeconds: first.evidence[0].timeSeconds }] };
    }
    const { other: _, ...rest } = task;
    return { ...rest, state: "missing", value: null, valueLabel: null, confidence: 0, evidence: [], parts: [] };
  };
  const each = (group) => Object.fromEntries(Object.entries(group).map(([id, task]) => [id, cutTask(task)]));
  return { ...read, tasks: each(read.tasks), facts: each(read.facts) };
}
