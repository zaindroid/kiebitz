// Records the sample conversation in data/samples/ with Gradium voices, so the voice feature can be
// shown without a microphone. Each line becomes one small Ogg Opus file; conversation.json lists them.
//   node --env-file=.env tools/make-sample.mjs            writes the files
//   node --env-file=.env tools/make-sample.mjs --check    also sends them back through speech to text
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createSpeaker, VOICES } from "../core/speak.mjs";
import { createListener } from "../core/listen.mjs";

const LINES = [
  ["Installer", "Good morning. Before we look at the heating, two quick questions. Is the house a listed building?"],
  ["Customer", "No, it is not listed. There is no heritage protection on it."],
  ["Installer", "Good. And the roof, what kind of tiles are on it?"],
  ["Customer", "Flat tiles. The roofer said the pitch is thirty five degrees."],
  ["Installer", "Thanks. Can scaffolding be put up at the front and at the back?"],
  ["Customer", "Yes, scaffolding is no problem on both sides."],
];
const dir = join("data", "samples", "conversation");
mkdirSync(dir, { recursive: true });
const { speak, stats } = createSpeaker({ apiKey: process.env.GRADIUM_API_KEY });
const listener = createListener({ apiKey: process.env.GRADIUM_API_KEY });
const list = [];
for (const [i, [speaker, text]] of LINES.entries()) {
  const file = `${String(i + 1).padStart(2, "0")}-${speaker.toLowerCase()}.ogg`;
  const { audio } = await speak(text, { voice: VOICES[speaker.toLowerCase()], format: "opus" });
  writeFileSync(join(dir, file), audio);
  list.push({ file, speaker, text });
  let heard = "";
  if (process.argv.includes("--check")) heard = "  heard: " + (await listener.listen(readFileSync(join(dir, file)), "audio/ogg")).text;
  console.log(`${file}  ${audio.length} bytes${heard}`);
}
writeFileSync(join(dir, "conversation.json"), JSON.stringify({ name: "Sample conversation", lines: list }, null, 1) + "\n");
console.log(`${stats.requests} spoken, ${stats.cached} from cache.`);
