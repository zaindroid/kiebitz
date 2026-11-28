// Assigns the photos in data/reonic/photos/ to the three recorded visits.
// A photo is given to a visit only when something ties it to exactly that one: a meter number, a meter
// reading (also one that is a digit off or has two digits swapped, which is then shown as a conflict) or
// a nameplate that was said during the visit, or a visible feature (the tile type) that only that visit has. Everything else stays unassigned and can be added by hand in the app.
//   node --env-file=.env tools/load-photos.mjs            assigns and prints a table, writes out/photos.json
//   node --env-file=.env tools/load-photos.mjs --dry      looks and prints, assigns nothing
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createDecider, pool } from "../core/decide.mjs";
import { createGenerator } from "../core/generate.mjs";
import { flatten, clean } from "../core/checklist.mjs";
import { runVisit } from "../core/visit.mjs";
import { analysePhoto, wholeReading, nearReading } from "../core/photos.mjs";
import { createStore, transcriptOf } from "../core/store.mjs";
import { sniff } from "../core/uploads.mjs";

const dry = process.argv.includes("--dry");
const dir = join("data", "reonic", "photos");
const { decide, stats } = createDecider({ apiKey: process.env.GEMINI_API_KEY });
const text = createGenerator({ apiKey: process.env.GEMINI_API_KEY });
const template = JSON.parse(readFileSync(join("data", "reonic", "checklist.example.en.json"), "utf8")), items = flatten(template);
const store = createStore({ dir: join("data", "visits"), seedDir: join("data", "reonic") });
const squash = (v) => String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const numbers = (v) => (String(v ?? "").match(/\d+(?:[.,]\d+)?/g) || []).map((n) => n.replace(",", "."));

// what was said in each recorded visit
const visits = [];
for (const v of store.list().filter((v) => v.seeded)) {
  const result = await runVisit({ template, transcript: transcriptOf(store.get(v.id)), decide, generate: text.generate });
  const said = (pattern) => Object.values(result.tasks).filter((t) => t.kind === "text" && pattern.test(t.label) && t.state === "filled").map((t) => t.value);
  visits.push({ id: v.id, name: v.name, result,
    meterNumbers: said(/meter number/i).join(" "), reading: wholeReading(result.facts.meter_reading?.value), feedIn: wholeReading(result.facts.feed_in_reading?.value),
    nameplate: result.facts.heating_nameplate?.value || "" });
}

// a radio question whose answer can be seen in a photo of this slot: they share a telling word
const WORDS = (label) => new Set(clean(label).toLowerCase().match(/[a-z]{4,}/g)?.filter((w) => !["photo", "photos", "system", "current", "location", "showing", "some", "side", "every", "that", "needs", "there", "what", "type", "heat", "pump", "pumps", "with", "from", "have", "outside", "inside", "view"].includes(w)) || []);
function seenIn(slot) {
  const item = items.find((i) => i.type === "Image" && i.parts.some((p) => slot.partIds.includes(p.id)));
  const words = WORDS(slot.label);
  return items.filter((i) => i.type === "Radio" && i.segmentKey === item.segmentKey && [...WORDS(i.title)].some((w) => words.has(w)));
}

const files = readdirSync(dir).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).sort();
const rows = await pool(files.map((name) => async () => {
  const buf = readFileSync(join(dir, name)), type = sniff(buf);
  if (!type || type.kind !== "photo") return { name, error: "not a photo" };
  const seen = await analysePhoto({ buf, mime: type.mime, items, decide, generate: text.generate });
  const ties = new Map(); // visit id -> why
  const tie = (visit, why) => ties.set(visit.id, [...(ties.get(visit.id) || []), why]);
  const r = seen.read?.values;
  if (seen.read?.kind === "meter") for (const v of visits) {
    if (r.meterNumber && squash(r.meterNumber).length >= 6 && squash(v.meterNumbers).includes(squash(r.meterNumber))) tie(v, `meter number ${r.meterNumber}`);
    if (r.reading180 && v.reading && wholeReading(r.reading180) === v.reading) tie(v, `reading ${v.reading}`);
    else if (r.reading180 && v.reading && nearReading(r.reading180, v.reading)) tie(v, `reading ${wholeReading(r.reading180)} is close to the ${v.reading} that was said`);
    if (r.reading280 && v.feedIn && wholeReading(r.reading280) === v.feedIn) tie(v, `2.8.0 reading ${v.feedIn}`);
  }
  if (seen.read?.kind === "nameplate") for (const v of visits) {
    const hits = [r.year, r.powerKw].filter(Boolean).filter((n) => numbers(v.nameplate).includes(numbers(n)[0]));
    if (hits.length === 2 || (hits.length === 1 && r.maker && squash(v.nameplate).includes(squash(r.maker)))) tie(v, `nameplate ${[r.maker, r.model, r.year, r.powerKw].filter(Boolean).join(" ")}`);
  }
  if (seen.slot && seen.usable && !ties.size) for (const radio of seenIn(seen.slot)) { // a visible feature that only one visit has
    const answers = visits.map((v) => v.result.tasks[radio.id]).map((t) => (t?.state === "filled" ? t.value : null));
    if (new Set(answers.filter(Boolean)).size < 2) continue;
    const criteria = { ...Object.fromEntries(radio.parts.map((p) => [p.id, p.text])), cannot_tell: "The photo does not show this clearly." };
    const got = await decide([{ type: "text", text: "One photo from a home energy site visit." }, { type: "image", data: buf.toString("base64"), mime_type: type.mime, resolution: "medium" }],
      { feature: { type: "choice", instructions: `${clean(radio.title)} Judge only from what the photo shows.`, criteria } }, { pass: "photo-feature" });
    const [top, p] = Object.entries(got.feature?.probabilities || {}).sort((a, b) => b[1] - a[1])[0] || [];
    const same = visits.filter((v, i) => answers[i] === top);
    if (top && top !== "cannot_tell" && p >= 0.8 && same.length === 1) tie(same[0], `${clean(radio.title).toLowerCase()}: ${criteria[top]}`);
  }
  const visit = ties.size === 1 ? [...ties.keys()][0] : null;
  return { name, bytes: buf.length, hash: createHash("sha256").update(buf).digest("hex").slice(0, 16), type, buf, slot: seen.slot?.label || null, slotP: seen.slot?.p ?? null, usable: seen.usable, reason: seen.reason,
    risks: seen.risks.map((x) => x.text), read: r || null, visit, why: visit ? ties.get(visit).join(", ") : ties.size > 1 ? `fits ${ties.size} visits` : null };
}), 3);

let assigned = 0, already = 0;
for (const row of rows) {
  if (!row.visit || dry) continue;
  if (store.get(row.visit).sources.some((s) => s.hash === row.hash)) { already++; continue; }
  store.addFile(row.visit, row.buf, row.type, { origin: "reonic-photos", extra: { hash: row.hash } });
  assigned++;
}

const short = (name) => name.replace(/^Gemini_Generated_Image_/, "").replace(/\.jpe?g$/i, "").slice(0, 8);
for (const row of rows) {
  if (row.error) { console.log(`${short(row.name)}  ${row.error}`); continue; }
  const read = row.read ? "  read: " + Object.entries(row.read).filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(", ") : "";
  console.log(`${short(row.name)}  ${(row.visit || "-").padEnd(12)}  ${row.usable ? "ok      " : "REJECTED"}  ${(row.slot || "(no slot)").slice(0, 46).padEnd(46)}${read}${row.reason ? "  " + row.reason : ""}${row.risks.length ? "  risk: " + row.risks.join("; ") : ""}${row.why ? "  <- " + row.why : ""}`);
}
const perVisit = visits.map((v) => `${v.id} ${rows.filter((r) => r.visit === v.id).length}`).join(", ");
console.log(`\n${rows.length} photos: ${perVisit}, unassigned ${rows.filter((r) => !r.visit).length}, rejected ${rows.filter((r) => r.usable === false).length}.`);
console.log(dry ? "Dry run, nothing assigned." : `${assigned} added to the visits, ${already} were there already.`);
console.log(`${stats.requests + text.stats.requests} requests sent, ${stats.cached + text.stats.cached} from cache.`);
mkdirSync("out", { recursive: true });
writeFileSync(join("out", "photos.json"), JSON.stringify(rows.map(({ buf, type, ...rest }) => rest), null, 1));
