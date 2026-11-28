// Stand-ins for the models: no network, same answer shapes. Used by the tests and by tools/dev-fake.mjs.
import { NOT_STATED } from "../core/questions.mjs";

// Picks the option whose label appears last in the text; line questions check that one line.
export async function fakeDecide(input, questions) {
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

// The text model that reads free-text values. For each field it takes the lines that contain the last
// word of the field's name and a number; the last one is the value, the others are listed as earlier.
export async function fakeGenerate({ parts }) {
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
