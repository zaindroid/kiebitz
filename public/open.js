// Which things of a checklist are still open, worked out from the template and a result.
// Plain code with no network, so the installer view can run it offline too.
import { clean } from "./dom.js";

/**
 * [{id, kind, label, segment, required, item, part, task, slot, signature, why}] in checklist order.
 * kind: "choice" (pick an option), "text" (a value to say or type), "photo", "sign".
 */
export function openThings(template, result) {
  const hidden = new Set(result.hiddenItems || []), out = [];
  const confirm = new Set((result.verdict?.toConfirm || []).map((c) => c.id));
  template.blocks.forEach((block, b) => block.segments.forEach((segment, s) => {
    const where = { segment: segment.name, block: block.name, segmentKey: `${b}.${s}` };
    for (const item of segment.items) {
      if (hidden.has(item.id)) continue;
      const title = clean(item.title);
      if (item.type === "Radio" || item.type === "Freetext") {
        const task = result.tasks?.[item.id];
        if (task && task.state === "filled" && !confirm.has(item.id)) continue;
        const why = !task || task.state === "missing" ? "Not said yet." : task.state === "unclear"
          ? (task.shown ? `Said: ${task.said}. The photo shows: ${task.shown.value}.` : `Unclear: ${(task.candidates || []).map((c) => c.valueLabel).join(" or ")}.`)
          : `Said two ways: ${task.valueLabel}, but ${(task.other || []).map((o) => `${o.when} ${o.valueLabel}`).join(", ")}.`;
        out.push({ id: item.id, kind: item.type === "Radio" ? "choice" : "text", label: title, required: !!item.required, item, task, why, ...where });
      } else if (item.type === "Checkbox" && !/photo quality/i.test(item.title)) {
        for (const part of item.parts) {
          const task = result.tasks?.[part.id];
          if (task?.state === "filled") continue;
          out.push({ id: part.id, kind: "choice", label: `${title}: ${part.text}`, required: !!part.required, item, part, task, yesNo: true, why: task?.state === "unclear" ? "Unclear." : "Not said yet.", ...where });
        }
      } else if (item.type === "Image") {
        for (const part of item.parts) {
          const slot = result.slots?.[part.id];
          if (slot?.state === "filled") continue;
          out.push({ id: part.id, kind: "photo", label: clean(part.title) || title, required: !!part.required, item, part, slot, why: slot?.state === "rejected" ? slot.reason : "No photo yet.", ...where });
        }
      } else if (item.type === "Signature") {
        const signature = result.signatures?.[item.id];
        if (signature?.state === "signed") continue;
        out.push({ id: item.id, kind: "sign", label: title, required: !!item.required, item, signature, why: signature?.state === "ready" ? "Ready to sign." : "Can be signed once everything else in this part is done.", ...where });
      }
    }
  }));
  return out;
}

/** The line that is added to the conversation when the installer picks or types an answer. */
export const answerLine = (thing, answer) => `${thing.label.replace(/[?:.\s]+$/, "")}: ${answer}${/[.!?]$/.test(answer) ? "" : "."}`;

/** The verdict as a few spoken sentences. Plain code, so it can also be said by the browser's own voice. */
export function verdictSpeech(result, max = 1400) {
  const v = result.verdict, said = v.blockers.filter((b) => b.kind !== "photo"), shots = v.blockers.filter((b) => b.kind === "photo");
  const list = (items, max) => items.slice(0, max).map((b) => b.label.split(": ").pop().replace(/[?.]+$/, "")).join(", ") + (items.length > max ? `, and ${items.length - max} more` : "");
  const out = [v.ready ? "Nothing would bring you back." : `${v.blockers.length} ${v.blockers.length === 1 ? "thing" : "things"} would bring you back.`];
  if (said.length) out.push(`Still to ask: ${list(said, 5)}.`);
  if (shots.length) out.push(`Photos still needed: ${list(shots, 5)}.`);
  for (const c of (v.conflicts || []).slice(0, 2)) out.push(`${c.label.replace(/\s*\(.*\)$/, "")}: ${(c.text || `said ${c.said}, the photo shows ${c.shown}`).replace(/^said /, "you said ")}.`);
  if (v.toConfirm?.length) out.push(`Please confirm: ${list(v.toConfirm, 3)}.`);
  return out.join(" ").slice(0, max);
}

/**
 * The result as the phone knows it while entries are still waiting to be sent: an option the installer
 * tapped or a value they typed counts as answered, and the template's show/hide rules are applied to it.
 * Plain code, so it works with the network off. `visibility` is the function from the checklist rules.
 */
export function withLocal(template, result, entries, visibility) {
  const mine = entries.filter((e) => e.kind === "text" && e.thing && e.pick);
  if (!mine.length) return result;
  const tasks = { ...result.tasks }, answered = new Set();
  for (const e of mine) {
    answered.add(e.thing);
    tasks[e.thing] = { ...(tasks[e.thing] || { id: e.thing, label: e.label, evidence: [] }), state: "filled", value: e.pick.value ?? e.pick.label, valueLabel: e.pick.label, local: true, other: undefined };
  }
  const filled = (itemId, partId) => {
    const radio = tasks[itemId], box = tasks[partId];
    if (radio && radio.state === "filled" && radio.value === partId) return true;
    if (box && box.state === "filled" && box.value === "yes") return true;
    return result.slots?.[partId]?.state === "filled";
  };
  const hiddenItems = [...visibility(template, filled).hiddenItems];
  const blockers = result.verdict.blockers.filter((b) => !answered.has(b.id));
  return { ...result, tasks, hiddenItems, verdict: { ...result.verdict, blockers, ready: blockers.length === 0, toConfirm: (result.verdict.toConfirm || []).filter((c) => !answered.has(c.id)) } };
}
