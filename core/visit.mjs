// One site visit: a checklist template + a transcript -> every closed item answered, with the exact
// line that supports it, or flagged as missing or unclear. The model only ever scores options that the
// template or the transcript supplies; it never writes an answer or a quote.
//
//   pass 1  the whole conversation, all questions, one request
//   pass 2  each passage on its own, all questions, one request per passage
//   pass 3  for each answer, which line of its passage states it
//
// Combining the passes is plain code (see combine), so the same inputs always give the same result.
import { flatten, visibility, tasksOf } from "./checklist.mjs";
import { makePassages, transcriptText } from "./passages.mjs";
import { transcriptQuestions, NOT_STATED } from "./questions.mjs";
import { pool } from "./decide.mjs";

export const DEFAULTS = { passageMin: 0.7, globalMin: 0.6, lineMin: 0.5, passageSize: 14, overlap: 4, concurrency: 4, quotesPerAnswer: 1 };

const ranked = (answer) => Object.entries(answer?.probabilities || {}).sort((a, b) => b[1] - a[1]).map(([id, p]) => ({ id, p }));

/** Votes from single passages + the whole-conversation answer -> one finding. */
export function combine(votes, globalRanked, o) {
  const g = globalRanked[0] || { id: NOT_STATED, p: 0 };
  const gSure = g.id !== NOT_STATED && g.p >= o.globalMin;
  if (!votes.length) {
    if (gSure) return { state: "filled", value: g.id, confidence: g.p, passages: [], weakEvidence: true };
    if (g.id === NOT_STATED) return { state: "missing", confidence: g.p, passages: [] };
    return { state: "unclear", confidence: g.p, candidates: globalRanked.filter((r) => r.id !== NOT_STATED).slice(0, 2), passages: [] };
  }
  const last = votes[votes.length - 1];
  // the whole-conversation answer decides between passages that disagree; otherwise the latest passage wins
  const value = gSure && votes.some((v) => v.value === g.id) ? g.id : last.value;
  const mine = votes.filter((v) => v.value === value);
  const others = votes.filter((v) => v.value !== value);
  const finding = { state: "filled", value, confidence: Math.max(...mine.map((v) => v.p)), passages: mine.map((v) => v.passage).reverse() };
  if (others.length) finding.earlier = [...new Set(others.map((v) => v.value))].map((v) => ({ value: v, passages: others.filter((x) => x.value === v).map((x) => x.passage).reverse() }));
  if (gSure && !votes.some((v) => v.value === g.id)) { finding.state = "unclear"; finding.candidates = [{ id: value, p: finding.confidence }, g]; }
  return finding;
}

export async function runVisit({ template, transcript, decide, options = {} }) {
  const o = { ...DEFAULTS, ...options };
  const items = flatten(template);
  const { questions, meta } = transcriptQuestions(items);
  const ids = Object.keys(questions);
  const passages = makePassages(transcript.segments, o.passageSize, o.overlap);

  const global = await decide([{ type: "text", text: `Transcript of a site visit: ${transcript.meetingName || ""}\n\n${transcriptText(transcript)}` }], questions);
  const perPassage = await pool(passages.map((p) => () => decide([{ type: "text", text: `Part of a site visit conversation.\n\n${p.text}` }], questions)), o.concurrency);

  const findings = {};
  for (const id of ids) {
    const votes = [];
    passages.forEach((p, i) => {
      const top = ranked(perPassage[i]?.[id])[0];
      if (top && top.id !== NOT_STATED && top.p >= o.passageMin) votes.push({ passage: i, value: top.id, p: top.p });
    });
    findings[id] = combine(votes, ranked(global[id]), o);
  }

  // pass 3: find the line. One request per passage that supports at least one answer.
  const wanted = new Map(); // passage index -> [{id, value}]
  const want = (passage, id, value) => { if (!wanted.has(passage)) wanted.set(passage, []); wanted.get(passage).push({ id, value }); };
  for (const id of ids) {
    const f = findings[id];
    f.passages.slice(0, o.quotesPerAnswer).forEach((p) => want(p, id, f.value));
    for (const e of f.earlier || []) e.passages.slice(0, 1).forEach((p) => want(p, id, e.value));
  }
  const labelOf = (id, value) => meta[id].options[value] ?? value;
  const quoteJobs = [...wanted].map(([pi, list]) => async () => {
    const p = passages[pi], qs = {}, keys = [];
    list.forEach(({ id, value }) => p.lines.forEach((line, li) => {
      const key = `e${keys.length}`;
      keys.push({ id, value, li });
      qs[key] = { type: "noul", instructions: `Does the line that starts with [${Math.round(line.timeSeconds)}s] itself state the fact behind this answer? Question: ${meta[id].label}. Answer: ${labelOf(id, value)}.` };
    }));
    const answers = await decide([{ type: "text", text: `Part of a site visit conversation.\n\n${p.text}` }], qs);
    const best = new Map();
    keys.forEach(({ id, value, li }, k) => {
      const score = answers[`e${k}`]?.noul ?? 0, tag = `${id}|${value}`;
      if (!best.has(tag) || score > best.get(tag).score) best.set(tag, { id, value, li, score });
    });
    return [...best.values()].map(({ id, value, li, score }) => {
      const line = p.lines[li], before = p.lines[li - 1];
      return { id, value, quote: { timeSeconds: line.timeSeconds, speaker: line.speaker, text: line.text, context: before ? `${before.speaker}: ${before.text}` : null, score, sure: score >= o.lineMin } };
    });
  });
  const quotes = (await pool(quoteJobs, o.concurrency)).flat();

  // results per task
  const tasks = {};
  for (const id of ids) {
    const f = findings[id], m = meta[id];
    const mine = quotes.filter((q) => q.id === id);
    tasks[id] = {
      id, itemId: m.itemId, kind: m.kind, label: m.label, segmentKey: m.segmentKey, state: f.state,
      value: f.value ?? null, valueLabel: f.value ? labelOf(id, f.value) : null, confidence: +f.confidence.toFixed(2),
      evidence: mine.filter((q) => q.value === f.value).map((q) => q.quote),
      ...(f.weakEvidence ? { weakEvidence: true } : {}),
      ...(f.candidates ? { candidates: f.candidates.map((c) => ({ value: c.id, valueLabel: labelOf(id, c.id), p: +c.p.toFixed(2) })) } : {}),
      ...(f.earlier ? { earlier: f.earlier.map((e) => ({ value: e.value, valueLabel: labelOf(id, e.value), evidence: mine.filter((q) => q.value === e.value).map((q) => q.quote) })) } : {}),
    };
  }

  // template rules: show/hide, then which segments are ready
  const partFilled = (itemId, partId) => {
    const radio = tasks[itemId], box = tasks[partId];
    if (radio?.kind === "radio") return radio.state === "filled" && radio.value === partId;
    if (box?.kind === "checkbox") return box.state === "filled" && box.value === "yes";
    return false; // image uploads are added by the photo pipeline
  };
  const { hiddenItems } = visibility(template, partFilled);
  const segments = [], blockers = [], toConfirm = [], pending = { photos: 0, text: 0, signatures: 0 };
  for (const item of items) {
    let seg = segments.find((s) => s.key === item.segmentKey);
    if (!seg) segments.push((seg = { key: item.segmentKey, block: item.block, name: item.segment, ready: true, open: [] }));
    if (hiddenItems.has(item.id)) { for (const t of tasksOf(item)) if (tasks[t.id]) tasks[t.id].hidden = true; continue; }
    for (const t of tasksOf(item)) {
      if (t.person) { pending.signatures++; continue; }
      const result = tasks[t.id];
      if (!result) { // not a closed question: a photo slot or free text, handled elsewhere
        if (item.type === "Image") pending.photos++; else pending.text++;
        if (t.required) { seg.ready = false; seg.open.push(t.label); }
        continue;
      }
      if (result.earlier) toConfirm.push({ id: t.id, label: t.label, now: result.valueLabel, earlier: result.earlier.map((e) => e.valueLabel) });
      if (result.state !== "filled" && t.required) { seg.ready = false; seg.open.push(t.label); blockers.push({ id: t.id, label: t.label, state: result.state, candidates: result.candidates || null }); }
    }
  }
  return {
    meetingName: transcript.meetingName || null, tasks, segments,
    verdict: { ready: blockers.length === 0, blockers, toConfirm, pending },
    counts: { questions: ids.length, passages: passages.length, quoteRequests: quoteJobs.length },
  };
}
