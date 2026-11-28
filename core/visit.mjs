// One site visit: a checklist template + a transcript -> every closed item answered, with the exact
// line that supports it, or flagged as missing or unclear. The model only ever scores options that the
// template or the transcript supplies; it never writes an answer or a quote.
//
//   pass 1  the whole conversation, all questions, one request
//   pass 2  each passage on its own, all questions, one request per passage
//   pass 3  for each answer, which line of its passage states it
//   text    free-text items, when a text model is given: one request, then a line check per value
//
// Combining the passes is plain code (see combine), so the same inputs always give the same result.
import { flatten, visibility, tasksOf } from "./checklist.mjs";
import { makePassages, transcriptText, quoteOf } from "./passages.mjs";
import { transcriptQuestions, NOT_STATED } from "./questions.mjs";
import { pool } from "./decide.mjs";
import { readValues } from "./values.mjs";
import { photoSlots, compareShown, loosePhotos } from "./photos.mjs";

export const DEFAULTS = {
  passageMin: 0.7,   // a passage counts as stating an option from this probability
  changeMin: 0.85,   // a different option in another passage is only reported from this probability
  lineMin: 0.8,      // a line is only shown as the quote from this score
  valueMin: 0.6,     // a free-text value is kept when the decision model confirms its line from this score
  softMin: 0.25,     // a passage is searched for a quote when it gives the answer at least this probability
  overruleMax: 0.75, // below this, a whole-conversation answer without a line gives way to one with a line
  passageSize: 14, overlap: 4, concurrency: 4, quotesPerAnswer: 3,
};

const ranked = (answer) => Object.entries(answer?.probabilities || {}).sort((a, b) => b[1] - a[1]).map(([id, p]) => ({ id, p }));

/**
 * Votes from single passages + the whole-conversation answer -> one finding.
 * The whole-conversation pass has seen every correction, so when it names an option it decides, and the
 * passages supply the evidence. When it names none (a fact mentioned once, in passing), the passages decide:
 * the option the whole conversation ranks highest among those the passages state, else the latest one.
 * When the two passes name different options, the item is unclear.
 */
export function combine(votes, globalRanked, o) {
  const g = globalRanked[0] || { id: NOT_STATED, p: 0 };
  const gNames = g.id !== NOT_STATED;
  if (!votes.length) {
    if (gNames && g.p >= 0.6) return { state: "filled", value: g.id, confidence: g.p, passages: [], others: [] };
    if (!gNames) return { state: "missing", confidence: g.p, passages: [], others: [] };
    return { state: "unclear", confidence: g.p, candidates: globalRanked.filter((r) => r.id !== NOT_STATED).slice(0, 2), passages: [], others: [] };
  }
  const last = votes[votes.length - 1];
  if (gNames && !votes.some((v) => v.value === g.id)) {
    return { state: "unclear", confidence: g.p, candidates: [{ ...g, from: "whole conversation" }, { id: last.value, p: last.p, from: "one passage" }], passages: [], others: [] };
  }
  const leaning = globalRanked.find((r) => r.id !== NOT_STATED && votes.some((v) => v.value === r.id));
  const value = gNames ? g.id : leaning ? leaning.id : last.value;
  const mine = votes.filter((v) => v.value === value);
  const strong = votes.filter((v) => v.value !== value && v.p >= o.changeMin);
  const latestMine = Math.max(...mine.map((v) => v.passage));
  const others = [...new Set(strong.map((v) => v.value))].map((v) => {
    const ps = strong.filter((x) => x.value === v).map((x) => x.passage).reverse();
    return { value: v, passages: ps, when: ps[0] > latestMine ? "later" : "earlier" };
  });
  return { state: "filled", value, confidence: Math.max(...mine.map((v) => v.p)), passages: mine.map((v) => v.passage).reverse(), others };
}

export async function runVisit({ template, transcript, decide, generate = null, text = null, photos = null, signatures = null, options = {} }) {
  const o = { ...DEFAULTS, ...options };
  const items = flatten(template);
  const { questions, meta } = transcriptQuestions(items);
  const ids = Object.keys(questions);
  const passages = makePassages(transcript.segments, o.passageSize, o.overlap);

  const global = await decide([{ type: "text", text: `Transcript of a site visit: ${transcript.meetingName || ""}\n\n${transcriptText(transcript)}` }], questions, { pass: "whole" });
  const perPassage = await pool(passages.map((p) => () => decide([{ type: "text", text: `Part of a site visit conversation.\n\n${p.text}` }], questions, { pass: "passage" })), o.concurrency);

  const findings = {};
  for (const id of ids) {
    const votes = [];
    passages.forEach((p, i) => {
      const top = ranked(perPassage[i]?.[id])[0];
      if (top && top.id !== NOT_STATED && top.p >= o.passageMin) votes.push({ passage: i, value: top.id, p: top.p });
    });
    const f = { ...combine(votes, ranked(global[id]), o), votes };
    // Where no passage clearly states the answer, the passages that lean towards it are searched for the line.
    const lean = (value) => passages.map((p, i) => ({ i, p: perPassage[i]?.[id]?.probabilities?.[value] ?? 0 }))
      .filter((x) => x.p >= o.softMin).sort((a, b) => b.p - a.p).slice(0, o.quotesPerAnswer).map((x) => x.i);
    if (f.state === "filled" && !f.passages.length) f.passages = lean(f.value);
    if (f.state === "unclear" && f.candidates?.some((c) => c.from)) { // the two passes disagree: a line decides
      const [whole, passage] = f.candidates;
      f.clash = { whole: { ...whole, passages: lean(whole.id) }, passage: { ...passage, passages: votes.filter((v) => v.value === passage.id).map((v) => v.passage).reverse() } };
    }
    findings[id] = f;
  }

  // pass 3: find the line. One request per passage that supports at least one answer.
  const wanted = new Map(); // passage index -> [{id, value}]
  const want = (passage, id, value) => { if (!wanted.has(passage)) wanted.set(passage, []); wanted.get(passage).push({ id, value }); };
  for (const id of ids) {
    const f = findings[id];
    f.passages.slice(0, o.quotesPerAnswer).forEach((p) => want(p, id, f.value));
    for (const e of f.others) e.passages.slice(0, 1).forEach((p) => want(p, id, e.value));
    if (f.clash) for (const side of [f.clash.whole, f.clash.passage]) side.passages.slice(0, o.quotesPerAnswer).forEach((p) => want(p, id, side.id));
  }
  const labelOf = (id, value) => meta[id].options[value] ?? value;
  const quoteJobs = [...wanted].map(([pi, list]) => async () => {
    const p = passages[pi], qs = {}, keys = [];
    list.forEach(({ id, value }) => p.lines.forEach((line, li) => {
      const key = `e${keys.length}`;
      keys.push({ id, value, li });
      qs[key] = { type: "noul", instructions: `Does the line that starts with [${Math.round(line.timeSeconds)}s] itself state the fact behind this answer? Question: ${meta[id].label}. Answer: ${labelOf(id, value)}.` };
    }));
    const answers = await decide([{ type: "text", text: `Part of a site visit conversation.\n\n${p.text}` }], qs, { pass: "line" });
    const best = new Map();
    keys.forEach(({ id, value, li }, k) => {
      const score = answers[`e${k}`]?.noul ?? 0, tag = `${id}|${value}`;
      if (!best.has(tag) || score > best.get(tag).score) best.set(tag, { id, value, li, score });
    });
    return [...best.values()].map(({ id, value, li, score }) => {
      const line = p.lines[li], before = p.lines[li - 1];
      return { id, value, quote: quoteOf(line, before, score, score >= o.lineMin) };
    });
  });
  const quotes = (await pool(quoteJobs, o.concurrency)).flat();

  // results per task. A quote is only kept when its line scores high enough, and another option is only
  // reported when a specific line states it.
  const tasks = {};
  for (const id of ids) {
    const f = findings[id], m = meta[id];
    const sure = quotes.filter((q) => q.id === id && q.quote.sure);
    if (f.clash) {
      // The whole conversation named one option and a passage another. Whichever has an exact line wins:
      // the whole-conversation answer first, the passage answer only when the whole pass was not sure.
      const has = (side) => sure.some((q) => q.value === side.id), { whole, passage } = f.clash;
      const winner = has(whole) ? whole : has(passage) && whole.p < o.overruleMax ? passage : null;
      if (winner) {
        const loser = winner === whole ? passage : whole;
        const last = (side) => Math.max(-1, ...sure.filter((q) => q.value === side.id).map((q) => q.quote.timeSeconds));
        Object.assign(f, { state: "filled", value: winner.id, confidence: winner.p, candidates: undefined,
          others: has(loser) ? [{ value: loser.id, passages: [], when: last(loser) > last(winner) ? "later" : "earlier" }] : [] });
      }
    }
    const evidence = sure.filter((q) => q.value === f.value).map((q) => q.quote);
    const other = f.others.map((e) => ({ value: e.value, valueLabel: labelOf(id, e.value), when: e.when, evidence: sure.filter((q) => q.value === e.value).map((q) => q.quote) })).filter((e) => e.evidence.length);
    tasks[id] = {
      id, itemId: m.itemId, kind: m.kind, label: m.label, segmentKey: m.segmentKey, state: f.state,
      value: f.value ?? null, valueLabel: f.value ? labelOf(id, f.value) : null, confidence: +f.confidence.toFixed(2), evidence,
      ...(f.state === "filled" && !evidence.length ? { weakEvidence: true } : {}),
      ...(f.candidates ? { candidates: f.candidates.map((c) => ({ value: c.id, valueLabel: labelOf(id, c.id), p: +c.p.toFixed(2), ...(c.from ? { from: c.from } : {}) })) } : {}),
      ...(other.length ? { other } : {}),
      votes: f.votes.map((v) => ({ at: Math.round(passages[v.passage].lines[0].timeSeconds), valueLabel: labelOf(id, v.value), p: +v.p.toFixed(2) })),
      whole: ranked(global[id]).slice(0, 2).map((r) => ({ valueLabel: r.id === NOT_STATED ? "(not stated)" : labelOf(id, r.id), p: +r.p.toFixed(2) })),
    };
  }

  // free-text items: asked of a text model, then every value is checked against its line (see values.mjs).
  // Without a text model they stay open and are counted as still to do.
  // `text` hands in values that were read before, so a caller can show the closed answers first.
  const read = text ?? (generate ? await readValues({ items, transcript, generate, decide, options: { lineMin: o.valueMin, passageSize: o.passageSize, overlap: o.overlap, concurrency: o.concurrency } }) : null);
  if (read) Object.assign(tasks, structuredClone(read.tasks));
  const facts = read ? structuredClone(read.facts) : {};

  // photos, already looked at one by one (see photos.mjs): which slots they fill, and whether what is
  // printed on them agrees with what was said. Without photos handed in, slots are only counted.
  const slots = photos ? photoSlots(items, photos) : null;
  const conflicts = photos ? compareShown({ tasks, facts, photos }) : [];

  // template rules: show/hide, then which segments are ready
  const partFilled = (itemId, partId) => {
    const radio = tasks[itemId], box = tasks[partId];
    if (radio?.kind === "radio") return radio.state === "filled" && radio.value === partId;
    if (box?.kind === "checkbox") return box.state === "filled" && box.value === "yes";
    return slots?.[partId]?.state === "filled"; // an image part is filled when it has a usable photo
  };
  const { hiddenItems } = visibility(template, partFilled);
  const segments = [], blockers = [], toConfirm = [], optional = [], inferred = [], pending = { photos: 0, text: 0, signatures: 0 };
  for (const item of items) {
    let seg = segments.find((s) => s.key === item.segmentKey);
    if (!seg) segments.push((seg = { key: item.segmentKey, block: item.block, name: item.segment, ready: true, open: [] }));
    if (hiddenItems.has(item.id)) { for (const t of tasksOf(item)) { if (tasks[t.id]) tasks[t.id].hidden = true; if (slots?.[t.id]) slots[t.id].hidden = true; } continue; }
    for (const t of tasksOf(item)) {
      if (t.person) { pending.signatures++; continue; }
      if (slots?.[t.id]) { // a photo slot: an empty required one would bring the installer back
        const slot = slots[t.id];
        if (slot.state === "filled") continue;
        pending.photos++;
        if (t.required) { seg.ready = false; seg.open.push(t.label); blockers.push({ id: t.id, label: t.label, kind: "photo", state: slot.state === "rejected" ? "photo rejected" : "no photo", reason: slot.reason, candidates: null }); }
        continue;
      }
      const result = tasks[t.id];
      if (!result) { // not a closed question: a photo slot or free text, handled elsewhere
        if (item.type === "Image") pending.photos++; else if (item.type === "Freetext") pending.text++; // photo quality boxes are checked on each photo
        if (t.required) { seg.ready = false; seg.open.push(t.label); }
        continue;
      }
      if (result.other) toConfirm.push({ id: t.id, label: t.label, now: result.valueLabel, other: result.other.map((e) => ({ valueLabel: e.valueLabel, when: e.when })) });
      if (result.state === "filled" && result.weakEvidence && result.kind === "radio") inferred.push({ id: t.id, label: t.label, now: result.valueLabel });
      if (result.state === "unclear" && !t.required) optional.push({ id: t.id, label: t.label, candidates: result.candidates || null });
      if (result.state !== "filled" && t.required) { seg.ready = false; seg.open.push(t.label); blockers.push({ id: t.id, label: t.label, state: result.state, candidates: result.candidates || null }); }
    }
  }
  // signatures are only ever given by a person. Here they are just reported: signed, ready to sign (every
  // other required task of the segment is done), or waiting.
  const signed = {};
  if (signatures) for (const item of items.filter((i) => i.type === "Signature" && !hiddenItems.has(i.id))) {
    const seg = segments.find((x) => x.key === item.segmentKey), given = signatures[item.id];
    signed[item.id] = { id: item.id, segmentKey: item.segmentKey, person: item.signingPersonType, required: !!item.required,
      state: given ? "signed" : seg.ready ? "ready" : "waiting", ...(given ? { file: given.file, at: given.at, name: given.name || null } : {}) };
    if (given) pending.signatures--;
  }

  return {
    meetingName: transcript.meetingName || null, ...(signatures ? { signatures: signed } : {}), tasks, facts, ...(slots ? { slots, loosePhotos: loosePhotos(photos) } : {}), segments, hiddenItems: [...hiddenItems],
    verdict: { ready: blockers.length === 0, blockers, toConfirm, optional, inferred, pending, conflicts,
      risks: slots ? Object.values(slots).filter((x) => !x.hidden).flatMap((x) => x.photos.flatMap((ph) => ph.risks.map((r) => ({ id: x.id, label: x.label, text: r.text, file: ph.file })))).filter((r, i, all) => all.findIndex((o) => o.text === r.text && o.file === r.file) === i) : [] },
    counts: { questions: ids.length, passages: passages.length, quoteRequests: quoteJobs.length, textFields: read?.counts.fields || 0 },
  };
}
