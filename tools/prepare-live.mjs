// Works out the live steps of every visit once, so playing them in the app is instant, and prints
// what changes at which point of the conversation.
//   node --env-file=.env tools/prepare-live.mjs [data/reonic]
import { readFileSync, readdirSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createDecider } from "../core/decide.mjs";
import { createGenerator } from "../core/generate.mjs";
import { runLive } from "../core/live.mjs";

const dir = process.argv[2] || "data/reonic";
const { decide, stats } = createDecider({ apiKey: process.env.GEMINI_API_KEY });
const { generate } = createGenerator({ apiKey: process.env.GEMINI_API_KEY });
const template = JSON.parse(readFileSync(join(dir, "checklist.example.en.json"), "utf8"));
const clock = (s) => { const t = Math.round(s); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`; };
mkdirSync("out", { recursive: true });
for (const file of readdirSync(dir).filter((f) => /^transcript-.*\.json$/.test(f)).sort()) {
  const transcript = JSON.parse(readFileSync(join(dir, file), "utf8")), t0 = Date.now();
  const steps = await runLive({ template, transcript, decide, generate });
  console.log(`\n${transcript.meetingName}  (${steps.length} steps, ${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  for (const s of steps) for (const c of s.changed) console.log(`  ${clock(s.timeSeconds).padStart(6)}  ${c.to.padEnd(8)} ${c.label}${c.valueLabel ? " -> " + c.valueLabel : ""}`);
  writeFileSync(join("out", file.replace("transcript", "live")), JSON.stringify(steps.map(({ upTo, timeSeconds, changed }) => ({ upTo, timeSeconds, changed })), null, 2));
}
console.log(`\n${stats.requests} requests sent, ${stats.cached} from cache, ${stats.inputTokens} input tokens.`);
