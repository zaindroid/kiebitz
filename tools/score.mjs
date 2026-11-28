// Runs the three Reonic visits and scores them against the answer keys in data/answers/.
//   node --env-file=.env tools/score.mjs            prints a table, writes out/score.json
//   node --env-file=.env tools/score.mjs --rows     also lists every item that is not correct
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createDecider } from "../core/decide.mjs";
import { createGenerator } from "../core/generate.mjs";
import { runVisit } from "../core/visit.mjs";
import { scoreVisit, scoreTable } from "../core/score.mjs";

const showRows = process.argv.includes("--rows");
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const template = read("data/reonic/checklist.example.en.json");
const { decide, stats } = createDecider({ apiKey: process.env.GEMINI_API_KEY });
const text = createGenerator({ apiKey: process.env.GEMINI_API_KEY });

const scores = [];
for (const n of [1, 2, 3]) {
  const key = read(`data/answers/visit-${n}.json`);
  const result = await runVisit({ template, transcript: read(`data/reonic/${key.visit}.json`), decide, generate: text.generate });
  scores.push({ visit: `visit-${n}`, ...scoreVisit(result, key) });
}
console.log(scoreTable(scores));
if (showRows) for (const s of scores) for (const r of s.rows.filter((r) => r.outcome !== "correct")) {
  console.log(`${s.visit}  ${r.outcome.padEnd(7)} ${r.label}: expected ${r.expected ?? "(not stated)"}, got ${r.got}`);
}
console.log(`${stats.requests + text.stats.requests} requests sent, ${stats.cached + text.stats.cached} from cache.`);
mkdirSync("out", { recursive: true });
writeFileSync("out/score.json", JSON.stringify({ at: new Date().toISOString(), scores }, null, 1));
console.log("Saved out/score.json");
