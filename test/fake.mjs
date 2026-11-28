// Stand-ins for the models: no network, same answer shapes. Used by the tests and by tools/dev-fake.mjs.
import { NOT_STATED } from "../core/questions.mjs";

// A test photo is a JPEG header followed by a note that says what the stand-ins should "see", for example
//   fakePhoto("slot=Meter 1.8.0; dark; read:reading180=48312.7")
export const fakePhoto = (note) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]), Buffer.from("JFIF\0"), Buffer.from(` ${note} `.padEnd(40, " "))]);
const noteOf = (base64) => Buffer.from(base64, "base64").toString("latin1");

function seePhoto(note, questions) {
  const answers = {};
  for (const [id, q] of Object.entries(questions)) {
    if (q.type === "choice") {
      const wanted = (note.match(/slot=([^;]+)/) || [])[1]?.trim(), wantedOption = (note.match(/shows=([^;]+)/) || [])[1]?.trim();
      const pick = Object.keys(q.criteria).find((k) => q.criteria[k] === (id === "slot" ? wanted : wantedOption)) || (id === "slot" ? "none" : "cannot_tell");
      const keys = Object.keys(q.criteria);
      answers[id] = { type: "choice", choice: pick, probabilities: Object.fromEntries(keys.map((k) => [k, k === pick ? 0.9 : 0.1 / (keys.length - 1)])), confidence: 0.9 };
    } else answers[id] = { type: "noul", noul: new RegExp(`\\b${id.replace(/^risk_/, "")}\\b`).test(note) ? 0.95 : 0.03, confidence: 0.95 };
  }
  return answers;
}

// Picks the option whose label appears last in the text; line questions check that one line.
export async function fakeDecide(input, questions) {
  const image = input.find((b) => b.type === "image");
  if (image) return seePhoto(noteOf(image.data), questions);
  const text = input.map((b) => b.text || "").join("\n"), body = text.slice(text.indexOf("\n\n") + 2), lower = body.toLowerCase();
  const answers = {};
  for (const [id, q] of Object.entries(questions)) {
    if (q.type === "choice") {
      let pick = NOT_STATED;
      if ("yes" in q.criteria) { if (lower.includes(q.instructions.match(/"([^"]+)"/)[1].toLowerCase())) pick = "yes"; }
      else { let at = -1; for (const [k, label] of Object.entries(q.criteria)) { if (k === NOT_STATED) continue; const i = lower.lastIndexOf(label.toLowerCase()); if (i > at) { at = i; pick = k; } } }
      const keys = Object.keys(q.criteria), probabilities = Object.fromEntries(keys.map((k) => [k, k === pick ? 0.9 : 0.1 / (keys.length - 1)]));
      answers[id] = { type: "choice", choice: pick, probabilities, confidence: 0.9 };
    } else {
      const t = q.instructions.match(/\[(\d+)s\]/)[1], said = q.instructions.match(/Field: (.+?)\. Value: (.+)\.$/);
      const label = said ? said[1] : q.instructions.match(/Question: (.+?)\. Answer:/)[1], answer = said ? said[2] : q.instructions.match(/Answer: (.+)\.$/)[1];
      const needle = (/^(yes|no)$/i.test(answer) ? label.split(": ").pop() : answer).toLowerCase();
      const line = body.split("\n").find((l) => l.startsWith(`[${t}s]`)) || "";
      answers[id] = { type: "noul", noul: line.toLowerCase().includes(needle) ? 0.95 : 0.05, confidence: 0.95 };
    }
  }
  return answers;
}

// The text model. With a photo it "reads" the values in the photo's note. With a transcript it reads
// free-text values: for each field it takes the lines that contain the last word of the field's name and
// a number; the last one is the value, the others are listed as earlier.
export async function fakeGenerate({ parts, schema }) {
  const photo = parts.find((p) => p.inlineData);
  if (photo) {
    const read = Object.fromEntries(((noteOf(photo.inlineData.data).match(/read:([^;]+)/) || [])[1] || "").split(",").map((pair) => pair.trim().split("=")).filter((p) => p.length === 2));
    return Object.fromEntries(Object.keys(schema.properties).map((k) => [k, read[k] ?? null]));
  }
  const text = parts.map((p) => p.text || "").join("\n");
  const [head, ...rest] = text.split("\n\n");
  const lines = rest.join("\n\n").split("\n").map((l) => l.match(/^\[([\d.]+)\] [^:]+: (.*)$/)).filter(Boolean).map((m) => ({ lineSeconds: Number(m[1]), text: m[2] }));
  const out = {};
  for (const row of head.split("\n").slice(1)) {
    const [, key, label] = row.match(/^(f\d+): ([^(]+)/) || [];
    if (!key) continue;
    const word = label.trim().split(" ").pop().toLowerCase();
    const hits = lines.filter((l) => l.text.toLowerCase().includes(word) && /\d+/.test(l.text)).map((l) => ({ value: l.text.match(/\d+/)[0], lineSeconds: l.lineSeconds }));
    out[key] = hits.length ? { ...hits.at(-1), earlier: hits.slice(0, -1) } : { value: null, lineSeconds: null };
  }
  return out;
}
