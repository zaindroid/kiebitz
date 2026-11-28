#!/usr/bin/env node
// Kiebitz command line.
//   node --env-file=.env kiebitz.mjs visit <checklist.json> <transcript.json> [--out out/visit.json] [--dry] [--debug]
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createDecider } from "./core/decide.mjs";
import { createGenerator } from "./core/generate.mjs";
import { runVisit, DEFAULTS } from "./core/visit.mjs";
import { flatten } from "./core/checklist.mjs";
import { makePassages } from "./core/passages.mjs";
import { transcriptQuestions } from "./core/questions.mjs";

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : null; };
const has = (name) => { const i = args.indexOf(name); if (i >= 0) args.splice(i, 1); return i >= 0; };
const out = opt("--out"), dry = has("--dry"), debug = has("--debug");
const [command, templatePath, transcriptPath] = args;
if (command !== "visit" || !templatePath || !transcriptPath) {
  console.error("Usage: node --env-file=.env kiebitz.mjs visit <checklist.json> <transcript.json> [--out file] [--dry]");
  process.exit(1);
}
const template = JSON.parse(readFileSync(templatePath, "utf8"));
const transcript = JSON.parse(readFileSync(transcriptPath, "utf8"));

if (dry) {
  const n = Object.keys(transcriptQuestions(flatten(template)).questions).length;
  const p = makePassages(transcript.segments, DEFAULTS.passageSize, DEFAULTS.overlap).length;
  console.log(`${n} closed questions, ${p} passages. Requests: 1 + ${p} + up to ${p} for quotes = at most ${1 + 2 * p}. Cached after the first run.`);
  process.exit(0);
}

const { decide, stats } = createDecider({ apiKey: process.env.GEMINI_API_KEY });
const t0 = Date.now();
const text = createGenerator({ apiKey: process.env.GEMINI_API_KEY });
const result = await runVisit({ template, transcript, decide, generate: text.generate });
const secs = ((Date.now() - t0) / 1000).toFixed(1);

const v = result.verdict;
console.log(`\n${result.meetingName || transcriptPath}`);
console.log(v.ready ? "VERDICT: no closed item is blocking." : `VERDICT: ${v.blockers.length} thing${v.blockers.length === 1 ? "" : "s"} would bring you back.`);
for (const b of v.blockers) console.log(`  - ${b.label} (${b.state}${b.candidates ? ": " + b.candidates.map((c) => `${c.valueLabel} ${c.p}${c.from ? ` in the ${c.from}` : ""}`).join(" or ") : ""})`);
if (v.toConfirm.length) { console.log("Said two ways during the visit, please confirm:"); for (const c of v.toConfirm) console.log(`  - ${c.label}: "${c.now}", but ${c.other.map((x) => `${x.when} "${x.valueLabel}"`).join(", ")}`); }
if (v.optional.length) { console.log("Unclear, not required:"); for (const c of v.optional) console.log(`  - ${c.label}${c.candidates ? ` (${c.candidates.map((x) => `${x.valueLabel} ${x.p}${x.from ? ` in the ${x.from}` : ""}`).join(" or ")})` : ""}`); }
console.log(`Still to do elsewhere: ${v.pending.photos} photo slots, ${v.pending.text} text fields, ${v.pending.signatures} signatures.\n`);

const mark = { filled: "FILLED ", missing: "MISSING", unclear: "UNCLEAR" };
for (const seg of result.segments) {
  const rows = Object.values(result.tasks).filter((t) => t.segmentKey === seg.key && !t.hidden);
  if (!rows.length) continue;
  console.log(`${seg.block} / ${seg.name}`);
  for (const t of rows) {
    console.log(`  ${mark[t.state]} ${t.label}${t.valueLabel ? " -> " + t.valueLabel : ""} (${t.confidence})${t.weakEvidence ? "  [no single line states this]" : ""}`);
    for (const e of t.evidence) console.log(`            [${Math.round(e.timeSeconds)}s] ${e.speaker}: ${e.text}  (line ${e.score.toFixed(2)})`);
    for (const x of t.other || []) for (const e of x.evidence) console.log(`            ${x.when} "${x.valueLabel}": [${Math.round(e.timeSeconds)}s] ${e.speaker}: ${e.text}  (line ${e.score.toFixed(2)})`);
    if (debug && t.whole) console.log(`            whole: ${t.whole.map((w) => `${w.valueLabel} ${w.p}`).join(", ")} | passages: ${t.votes.map((x) => `${x.at}s ${x.valueLabel} ${x.p}`).join("; ") || "none"}`);
  }
}
const facts = Object.values(result.facts);
if (facts.length) {
  console.log("Also said, to compare with the photos");
  for (const t of facts) {
    console.log(`  ${mark[t.state]} ${t.label}${t.valueLabel ? " -> " + t.valueLabel : ""}`);
    for (const e of t.evidence) console.log(`            [${Math.round(e.timeSeconds)}s] ${e.speaker}: ${e.text}  (line ${e.score.toFixed(2)})`);
  }
}
console.log(`\n${secs}s. ${stats.requests + text.stats.requests} requests sent, ${stats.cached + text.stats.cached} from cache, ${stats.inputTokens + text.stats.inputTokens} input tokens.`);
if (out) { mkdirSync(dirname(out), { recursive: true }); writeFileSync(out, JSON.stringify(result, null, 1)); console.log(`Saved ${out}`); }
