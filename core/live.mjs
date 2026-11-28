// The checklist while the conversation is still going on: the same pipeline, run on the conversation so far.
// Checkpoints sit on passage boundaries, so every finished passage is asked only once (the cache keeps it).
import { runVisit, DEFAULTS } from "./visit.mjs";
import { pool } from "./decide.mjs";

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

/** The result after the conversation so far (the first `upTo` lines). */
export function runPrefix({ template, transcript, decide, upTo, options }) {
  const noModel = async () => ({});
  return runVisit({ template, transcript: { ...transcript, segments: transcript.segments.slice(0, upTo) }, decide: upTo ? decide : noModel, options });
}

/** Every checkpoint of a recorded visit: [{upTo, timeSeconds, result, changed}], starting with the empty checklist. */
export async function runLive({ template, transcript, decide, options = {}, concurrency = 3 }) {
  const o = { ...DEFAULTS, ...options }, points = [0, ...checkpoints(transcript.segments.length, o.passageSize, o.overlap)];
  const results = await pool(points.map((upTo) => () => runPrefix({ template, transcript, decide, upTo, options })), concurrency);
  return points.map((upTo, i) => ({
    upTo, timeSeconds: upTo ? transcript.segments[upTo - 1].timeSeconds : 0,
    result: slim(results[i]), changed: i ? changes(results[i - 1], results[i]) : [],
  }));
}
