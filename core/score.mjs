// Compares a visit result with a hand-written answer key (data/answers/visit-N.json).
// Plain code, no model: the same result and key always give the same score.

const squash = (text) => String(text ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** Does the value the pipeline kept agree with the key? */
export function agrees(task, answer) {
  if (answer.type !== "text") return task.valueLabel === answer.expected;
  const lines = new Set([answer.timeSeconds, ...(answer.also || [])]);
  if (answer.mustContain?.length) return answer.mustContain.every((part) => squash(task.value).includes(squash(part)));
  return (task.evidence || []).some((e) => lines.has(e.timeSeconds)); // a note: right when it rests on a line the key lists
}

/**
 * One row per item of the key that the result has a task for.
 * outcome: correct | wrong | open (left open although stated) | extra (filled although not stated)
 */
export function scoreVisit(result, key) {
  const rows = [];
  const all = { ...key.items, ...(key.facts || {}) };
  for (const [id, answer] of Object.entries(all)) {
    const task = result.tasks[id] || result.facts?.[id];
    if (!task) continue;
    const filled = task.state === "filled", stated = answer.expected != null;
    const outcome = !stated ? (filled ? "extra" : "correct") : !filled ? "open" : agrees(task, answer) ? "correct" : "wrong";
    const lines = new Set([answer.timeSeconds, ...(answer.also || [])]);
    const quoteOnLine = stated && outcome === "correct" ? (task.evidence || []).some((e) => lines.has(e.timeSeconds)) : null;
    rows.push({ id, label: answer.label, outcome, expected: answer.expected, got: filled ? task.valueLabel ?? task.value : task.state, quoteOnLine });
  }
  const count = (o) => rows.filter((r) => r.outcome === o).length;
  const quoted = rows.filter((r) => r.quoteOnLine != null);
  return {
    items: rows.length, correct: count("correct"), wrong: count("wrong"), leftOpen: count("open"), filledNotStated: count("extra"),
    quoteOnLine: quoted.filter((r) => r.quoteOnLine).length, quoteOf: quoted.length, rows,
  };
}

export function scoreTable(scores) {
  const head = ["visit", "items", "correct", "wrong", "left open", "filled, not stated", "quote on line"];
  const body = scores.map((s) => [s.visit, s.items, s.correct, s.wrong, s.leftOpen, s.filledNotStated, `${s.quoteOnLine}/${s.quoteOf}`].map(String));
  const width = head.map((h, i) => Math.max(h.length, ...body.map((r) => r[i].length)));
  const line = (cells) => cells.map((c, i) => c.padEnd(width[i])).join("  ").trimEnd();
  return [line(head), line(width.map((w) => "-".repeat(w))), ...body.map(line)].join("\n");
}
