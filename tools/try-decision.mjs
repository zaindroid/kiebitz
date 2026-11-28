// Gemini Decision 1 test for Kiebitz. Zero dependencies. Node 20.6+.
//
// 1) Whole checklist against one transcript, in ONE request. The questions are built from Reonic's
//    checklist template, so any template works:
//      node --env-file=.env tools/try-decision.mjs checklist data/reonic/checklist.example.en.json data/reonic/transcript-3.json
//
// 2) One photo: which slot it belongs to, Reonic's four photo-quality checks, and risk flags:
//      node --env-file=.env tools/try-decision.mjs photo data/reonic/checklist.example.en.json data/reonic/photos/<file>.jpeg
//
// Add --dry to print the questions without calling the API. The key is never printed.

import { readFileSync } from "node:fs";
import { extname } from "node:path";

const args = process.argv.slice(2);
const dry = args.includes("--dry");
const [mode, checklistPath, target] = args.filter((a) => a !== "--dry");
const KEY = process.env.GEMINI_API_KEY;
if (!["checklist", "photo"].includes(mode) || !checklistPath || !target) {
  console.error("Usage: tools/try-decision.mjs checklist <checklist.json> <transcript.json> [--dry]\n       tools/try-decision.mjs photo <checklist.json> <photo> [--dry]");
  process.exit(1);
}
if (!dry && !KEY) { console.error("Set GEMINI_API_KEY in .env"); process.exit(1); }

const checklist = JSON.parse(readFileSync(checklistPath, "utf8"));
const items = checklist.blocks.flatMap((b) => b.segments.flatMap((s) => s.items.map((item) => ({ ...item, block: b.name, segment: s.name }))));
const NOT_STATED = "not_stated";
const clean = (s) => String(s || "").replace(/<[^>]+>|\*\*/g, "").trim();

let input, questions = {}, labels = {};

if (mode === "checklist") {
  const t = JSON.parse(readFileSync(target, "utf8"));
  const text = t.segments.map((s) => `[${Math.round(s.timeSeconds)}s] ${s.speaker}: ${s.text}`).join("\n");
  input = [{ type: "text", text: `Transcript of a site visit: ${t.meetingName}\n\n${text}` }];
  for (const item of items) {
    const where = `${item.segment} > ${clean(item.title)}`;
    if (item.type === "Radio") {
      const criteria = Object.fromEntries(item.parts.map((p) => [p.id, p.text]));
      criteria[NOT_STATED] = "The conversation does not settle this.";
      questions[item.id] = { type: "choice", instructions: `${clean(item.title)} ${clean(item.description)}`.trim() + " Answer from what is said by the end of the conversation; a later correction replaces an earlier statement.", criteria };
      labels[item.id] = { where, options: { ...criteria, [NOT_STATED]: "(not stated)" } };
    } else if (item.type === "Checkbox" && !/photo quality/i.test(item.title)) {
      for (const p of item.parts) {
        questions[p.id] = { type: "noul", instructions: `${clean(item.title)} Is this true for the house: "${p.text}"?` };
        labels[p.id] = { where: `${where} > ${p.text}` };
      }
    }
  }
} else {
  const mime = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" }[extname(target).toLowerCase()];
  input = [
    { type: "text", text: "One photo from a home energy site visit (solar, battery, heat pump)." },
    { type: "image", data: readFileSync(target).toString("base64"), mime_type: mime, resolution: "medium" },
  ];
  // every upload slot in the template becomes one option
  const slots = {};
  for (const item of items.filter((i) => i.type === "Image")) for (const p of item.parts) slots[p.id] = `${clean(item.title)}: ${clean(p.title)}`;
  slots.none = "None of these, or not a site photo.";
  questions.slot = { type: "choice", instructions: "Which upload slot does this photo belong in?", criteria: slots };
  labels.slot = { where: "Upload slot", options: slots };
  // Reonic's own four-part "Photo quality check" item, asked as defects so a high value means a problem
  const quality = { glare: "Is the important part of the photo hidden by glare or reflections?", dark: "Is the photo too dark or too bright to read?", blocked: "Is a finger, shadow or other object covering part of the picture?", blurred: "Is the photo too blurred to read its details?" };
  for (const [id, q] of Object.entries(quality)) { questions["quality_" + id] = { type: "noul", instructions: q }; labels["quality_" + id] = { where: "Photo problem: " + id }; }
  const risks = {
    screw_fuses: "Does the photo show an old electrical cabinet with screw-in ceramic fuses or a spinning-disc meter?",
    corrugated_roof: "Does the photo show corrugated fibre-cement roofing sheets of the kind that may contain asbestos?",
    heritage_style: "Does the photo show a half-timbered or otherwise historic building that may be heritage protected?",
    shading: "Is a roof surface in the photo clearly shaded by a large tree or neighbouring building?",
    existing_solar: "Is there an existing solar thermal collector or PV panel on the roof?",
  };
  for (const [id, q] of Object.entries(risks)) { questions["risk_" + id] = { type: "noul", instructions: q }; labels["risk_" + id] = { where: "Risk: " + id.replace(/_/g, " ") }; }
}

console.log(`${Object.keys(questions).length} questions built from the template (${mode}).`);
if (dry) { for (const [id, q] of Object.entries(questions)) console.log(` ${q.type.padEnd(6)} ${labels[id].where}`); process.exit(0); }

const t0 = Date.now();
const res = await fetch("https://generativelanguage.googleapis.com/v1beta/decisions", {
  method: "POST", headers: { "x-goog-api-key": KEY, "content-type": "application/json" },
  body: JSON.stringify({ model: "gemini-decision-1", input, questions }),
});
const secs = ((Date.now() - t0) / 1000).toFixed(2);
const json = await res.json();
if (!res.ok) { console.log(`HTTP ${res.status} in ${secs}s: ${(json.error?.message || JSON.stringify(json)).slice(0, 400)}`); process.exit(1); }
console.log(`One request, ${secs}s, ${json.usage?.total_input_tokens ?? "?"} input tokens, ${json.usage?.total_output_tokens ?? "?"} output tokens.\n`);

// three states from the confidence: answer, conflict (two options close), or not stated
for (const [id, a] of Object.entries(json.answers || {})) {
  const label = labels[id] || { where: id };
  if (a.type === "choice") {
    const ranked = Object.entries(a.probabilities).sort((x, y) => y[1] - x[1]);
    const [top, second] = ranked;
    const name = (k) => (label.options?.[k] ?? k);
    let state = "FILLED  ";
    if (top[0] === NOT_STATED || top[0] === "none") state = "MISSING ";
    else if (second && second[0] !== NOT_STATED && second[1] >= 0.25) state = "CONFLICT";
    else if (top[1] < 0.6) state = "UNSURE  ";
    console.log(`${state} ${label.where}\n          -> ${name(top[0])} (${top[1].toFixed(2)})${second ? `, then ${name(second[0])} (${second[1].toFixed(2)})` : ""}`);
  } else if (a.type === "noul") {
    const state = a.noul >= 0.7 ? "YES     " : a.noul <= 0.3 ? "no      " : "UNSURE  ";
    console.log(`${state} ${label.where} (${a.noul.toFixed(2)})`);
  }
}
