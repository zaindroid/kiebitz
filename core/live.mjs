// The checklist while the conversation is still going on: the same pipeline, run on the conversation so far.
// Checkpoints sit on passage boundaries, so every finished passage is asked only once (the cache keeps it).
import { runVisit, DEFAULTS } from "./visit.mjs";
import { pool } from "./decide.mjs";
import { readValues, valuesSoFar } from "./values.mjs";
import { flatten } from "./checklist.mjs";

/** Line counts at which the checklist is worked out again. */
export function checkpoints(total, size = DEFAULTS.passageSize, overlap = DEFAULTS.overlap) {
  const out = [], step = Math.max(1, size - overlap);
  for (let k = size; k < total; k += step) out.push(k);
  if (total > 0) out.push(total);
  return out;
}

const slim = (result) => ({ ...result, tasks: Object.fromEntries(Object.entries(result.tasks).map(([id, { votes, whole, ...rest }]) => [id, rest])) });

/** What changed between two results: [{id, label, from, to, valueLabel}] for visible tasks. */
export function changes(before, after) {
  const out = [];
  for (const [id, t] of Object.entries(after.tasks)) {
    const old = before?.tasks[id];
    if (t.hidden) continue;
    if (!old || old.state !== t.state || old.value !== t.value) out.push({ id, label: t.label, from: old?.state ?? null, to: t.state, valueLabel: t.valueLabel });
  }
  return out;
}

/**
 * A conversation only grows, so an answer that was heard cannot become "not mentioned" later, and it does
 * not become unclear just because the model is less sure on the longer text. The last heard answer stays
 * until a different answer is heard or the conversation contradicts itself (two sources named).
 * While the conversation is still going on, "not sure yet" is shown as not heard; only the last step
 * (`settle`) reports it as unclear. `heard` carries the last heard answer of every task from step to step.
 */
const CLASHED = Symbol("clashed");

export function keepHeard(heard, after, settle = false) {
  const kept = new Set();
  for (const [id, now] of Object.entries(after.tasks)) {
    const old = heard[id];
    const clash = now.state === "unclear" && (now.candidates || []).some((c) => c.from);
    // a contradiction stays on the table until the end of the visit, so the item does not blink
    const open = heard[CLASHED]?.[id];
    if (open && !clash && !settle && now.state !== "unclear") { after.tasks[id] = { ...open, hidden: now.hidden }; continue; }
    if (clash) (heard[CLASHED] ??= {})[id] = now;
    if (old && !clash && now.state !== "filled") { after.tasks[id] = { ...old, hidden: now.hidden }; kept.add(id); }
    else if (!old && !clash && now.state === "unclear" && !settle) after.tasks[id] = { ...now, state: "missing", value: null, valueLabel: null, candidates: undefined }; // not sure yet is not news
    else if (now.state === "filled") heard[id] = now;
    else if (clash) delete heard[id];
  }
  if (!kept.size) return after;
  const labels = new Set([...kept].map((id) => after.tasks[id].label));
  after.verdict.blockers = after.verdict.blockers.filter((x) => !kept.has(x.id));
  if (after.verdict.optional) after.verdict.optional = after.verdict.optional.filter((x) => !kept.has(x.id));
  after.verdict.ready = after.verdict.blockers.length === 0;
  for (const seg of after.segments) { seg.open = seg.open.filter((label) => !labels.has(label)); if (!seg.open.length) seg.ready = true; }
  return after;
}

/** The result after the conversation so far (the first `upTo` lines). */
export function runPrefix({ template, transcript, decide, upTo, options, text = null }) {
  const noModel = async () => ({});
  return runVisit({ template, transcript: { ...transcript, segments: transcript.segments.slice(0, upTo) }, decide: upTo ? decide : noModel, text, options });
}

/** Every checkpoint of a recorded visit: [{upTo, timeSeconds, result, changed}], starting with the empty checklist. */
export async function runLive({ template, transcript, decide, generate = null, options = {}, concurrency = 3 }) {
  const o = { ...DEFAULTS, ...options }, points = [0, ...checkpoints(transcript.segments.length, o.passageSize, o.overlap)];
  // Free-text values are read once from the whole recording; each step shows those whose line has been heard.
  const read = generate && transcript.segments.length ? await readValues({ items: flatten(template), transcript, generate, decide, options: { lineMin: o.valueMin, passageSize: o.passageSize, overlap: o.overlap, concurrency: o.concurrency } }) : null;
  const heard = (upTo) => (read ? valuesSoFar(read, upTo ? transcript.segments[upTo - 1].timeSeconds : -1) : null);
  const results = await pool(points.map((upTo) => () => runPrefix({ template, transcript, decide, upTo, options, text: heard(upTo) })), concurrency);
  const answers = {};
  results.forEach((result, i) => keepHeard(answers, result, i === results.length - 1));
  return points.map((upTo, i) => ({
    upTo, timeSeconds: upTo ? transcript.segments[upTo - 1].timeSeconds : 0,
    result: slim(results[i]), changed: i ? changes(results[i - 1], results[i]) : [],
  }));
}
