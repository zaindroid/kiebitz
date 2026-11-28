// Photos. For each one the decision model answers closed questions: is it usable (glare, dark, blocked,
// blurred), which upload slot does it fill, and which risks does it show for that slot. For meter,
// nameplate and cabinet photos a vision model then reads the printed values, and code compares them with
// what was said: equal means confirmed, different means a conflict that shows the photo and the line.
import { clean } from "./checklist.mjs";
import { photoQuestions, riskQuestions, RISKS } from "./questions.mjs";

export const PROBLEMS = {
  glare: "Glare or reflections hide the important part.",
  dark: "Too dark or too bright to read.",
  blocked: "A finger, a shadow or an object covers part of the picture.",
  blurred: "Too blurred to read the details.",
};
export const PHOTO = { problemMin: 0.7, slotMin: 0.5, riskMin: 0.7, readModel: "gemini-4-hydrogen" };

const TEXT = { type: "STRING", nullable: true };
const obj = (keys) => ({ type: "OBJECT", required: keys, propertyOrdering: keys, properties: Object.fromEntries(keys.map((k) => [k, TEXT])) });
/** What can be read off a photo, by the slot it fills. */
export const READERS = [
  { kind: "nameplate", when: /nameplate/i, schema: obj(["maker", "model", "year", "powerKw"]),
    ask: "This is the nameplate of a heating system. Read the maker, the model name, the year of manufacture and the rated heat output in kW, exactly as printed." },
  { kind: "cabinet", when: /meter cabinet/i, schema: obj(["cabinetNumber"]),
    ask: "This is an open electricity meter cabinet. If a number that identifies the cabinet itself is printed or written on it, read it. A meter's serial number does not count." },
  { kind: "meter", when: /^meter \d\.8\.0/i, schema: obj(["meterNumber", "reading180", "reading280"]),
    ask: "This is an electricity meter. Read the meter's serial number, the reading of register 1.8.0 and, if the display shows it, the reading of register 2.8.0, exactly as shown." },
];
const readerFor = (label) => READERS.find((r) => r.when.test(label)) || null;
const READ_SYSTEM = "You read printed and displayed values off a photo. Copy each value exactly as it appears. If a value is not in the photo or cannot be read with certainty, return null for it. Never guess a character.";

/**
 * One photo -> {slot, usable, problems, reason, risks, read}. `chosenPartId` is the slot the person picked
 * when they added the photo by hand; the photo is still checked for quality.
 */
export async function analysePhoto({ buf, mime, items, decide, generate = null, chosenPartId = null, info = {} }) {
  const image = { type: "image", data: buf.toString("base64"), mime_type: mime, resolution: "medium" };
  const intro = { type: "text", text: "One photo from a home energy site visit (solar, battery, heat pump)." };
  const { questions, slotOptions, slotParts } = photoQuestions(items);
  const answers = await decide([intro, image], questions, { ...info, pass: "photo" });

  const problems = Object.keys(PROBLEMS).map((id) => ({ id, text: PROBLEMS[id], p: +(answers[id]?.noul ?? 0).toFixed(2) })).filter((x) => x.p >= PHOTO.problemMin);
  const ranked = Object.entries(answers.slot?.probabilities || {}).sort((a, b) => b[1] - a[1]);
  const chosen = chosenPartId ? Object.keys(slotParts).find((k) => slotParts[k].includes(chosenPartId)) : null;
  const [top, p = 0] = ranked[0] || [];
  const key = chosen || (top && top !== "none" && p >= PHOTO.slotMin ? top : null);
  const slot = key ? { key, label: slotOptions[key], partIds: slotParts[key], p: +(chosen ? 1 : p).toFixed(2), by: chosen ? "person" : "model" } : null;
  const usable = problems.length === 0;

  let risks = [];
  if (slot) {
    const riskQs = riskQuestions(slot.label);
    if (Object.keys(riskQs).length) {
      const found = await decide([intro, image], riskQs, { ...info, pass: "photo-risk" });
      risks = RISKS.filter((r) => (found[`risk_${r.id}`]?.noul ?? 0) >= PHOTO.riskMin).map((r) => ({ id: r.id, text: r.text, p: +found[`risk_${r.id}`].noul.toFixed(2) }));
    }
  }

  let read = null;
  const reader = slot && usable && generate ? readerFor(slot.label) : null;
  if (reader) {
    const values = await generate({ model: PHOTO.readModel, system: READ_SYSTEM, parts: [{ text: reader.ask }, { inlineData: { mimeType: mime, data: image.data } }], schema: reader.schema, info: { ...info, pass: "photo-read" } });
    const kept = Object.fromEntries(Object.keys(reader.schema.properties).map((k) => [k, clean(values?.[k]).slice(0, 80) || null]));
    if (Object.values(kept).some(Boolean)) read = { kind: reader.kind, values: kept };
  }
  return { slot, usable, problems, reason: problems.map((x) => x.text).join(" ") || null, risks, read };
}

/**
 * Upload slots as tasks: filled (a usable photo), rejected (only unusable ones, with the reason), missing.
 * A photo fills every slot with the label it was matched to, as the template repeats some slots.
 */
export function photoSlots(items, photos) {
  const slots = {};
  for (const item of items.filter((i) => i.type === "Image")) for (const part of item.parts) {
    const mine = photos.filter((ph) => ph.slot?.partIds.includes(part.id));
    const good = mine.filter((ph) => ph.usable);
    slots[part.id] = {
      id: part.id, itemId: item.id, kind: "photo", label: `${clean(item.title)}: ${clean(part.title) || clean(item.title)}`, segmentKey: item.segmentKey, required: !!part.required,
      state: good.length ? "filled" : mine.length ? "rejected" : "missing",
      reason: !good.length && mine.length ? mine.at(-1).reason : null,
      photos: mine.map((ph) => ({ sourceId: ph.sourceId, file: ph.file, usable: ph.usable, reason: ph.reason, risks: ph.risks, read: ph.read, by: ph.slot.by })),
    };
  }
  return slots;
}

const squash = (v) => String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
/** A meter reading as a whole number of kWh: "048 213,7 kWh" -> 48213. */
export const wholeReading = (v) => { const m = String(v ?? "").replace(/\s/g, "").match(/\d+/); return m ? String(parseInt(m[0], 10)) : ""; };

/** Two readings that are probably the same number, one of them misread: swapped digits, or one digit off. */
export function nearReading(a, b) {
  const x = wholeReading(a), y = wholeReading(b);
  if (x.length < 4 || x.length !== y.length || x === y) return false;
  const off = [...x].filter((c, i) => c !== y[i]).length;
  return off === 1 || [...x].sort().join("") === [...y].sort().join("");
}

/** The photos that fill no slot, so that a rejected or unplaced photo is still shown to the person who took it. */
export const loosePhotos = (photos) => photos.filter((ph) => !ph.slot).map((ph) => ({ sourceId: ph.sourceId, file: ph.file, usable: ph.usable, reason: ph.reason }));

/**
 * Printed values against said values. Changes `tasks` and `facts` in place and returns the conflicts.
 *   said and shown agree   -> the task is marked confirmed, with the photo
 *   said and shown differ  -> the task becomes unclear and lists both, the line and the photo
 *   only shown             -> the value is kept, with the photo as its evidence
 */
export function compareShown({ tasks, facts, photos }) {
  const conflicts = [];
  const textTasks = (pattern) => Object.values(tasks).filter((t) => t.kind === "text" && pattern.test(t.label));
  const apply = (targets, shown, photo, same) => {
    if (!shown) return;
    const said = targets.filter((t) => t.said ?? (t.state === "filled" && !t.fromPhoto));
    if (said.some((t) => same(t.said ?? t.value, shown))) {
      for (const t of said.filter((t) => same(t.said ?? t.value, shown))) t.confirmedBy = { file: photo.file, sourceId: photo.sourceId, shown };
      return;
    }
    for (const t of targets) {
      if (t.confirmedBy) continue; // another photo already agrees with what was said: this is a second meter
      if (t.state === "filled" && !t.fromPhoto) { // said one thing, the photo shows another
        t.said = t.value;
        t.state = "unclear";
        t.candidates = [{ value: t.said, valueLabel: t.said, p: t.confidence, from: "conversation" }, { value: shown, valueLabel: shown, p: 1, from: "photo" }];
        t.shown = { value: shown, file: photo.file, sourceId: photo.sourceId };
        conflicts.push({ id: t.id, label: t.label, said: t.said, shown, file: photo.file, line: t.evidence[0] ? { timeSeconds: t.evidence[0].timeSeconds, speaker: t.evidence[0].speaker, text: t.evidence[0].text } : null });
      } else if (t.state === "missing") { // nobody said it; the photo shows it
        Object.assign(t, { state: "filled", value: shown, valueLabel: shown, confidence: 1, fromPhoto: true, shown: { value: shown, file: photo.file, sourceId: photo.sourceId } });
      }
    }
  };
  const sameCode = (a, b) => squash(a).includes(squash(b)) || squash(b).includes(squash(a));
  const sameReading = (a, b) => wholeReading(a) !== "" && wholeReading(a) === wholeReading(b);
  for (const photo of photos.filter((ph) => ph.usable && ph.read)) {
    const v = photo.read.values;
    if (photo.read.kind === "meter") {
      // two meters in one house are both "the meter number": agreeing with either one is a confirmation
      apply(textTasks(/meter number/i).filter((t) => !/cabinet/i.test(t.label)), v.meterNumber, photo, sameCode);
      if (facts.meter_reading) apply([facts.meter_reading], v.reading180, photo, sameReading);
      if (facts.feed_in_reading) apply([facts.feed_in_reading], v.reading280, photo, sameReading);
    } else if (photo.read.kind === "cabinet") {
      apply(textTasks(/cabinet number/i), v.cabinetNumber, photo, sameCode);
    } else if (photo.read.kind === "nameplate" && facts.heating_nameplate) {
      const shown = [v.maker, v.model, v.year, v.powerKw && `${String(v.powerKw).replace(/\s*kw$/i, "")} kW`].filter(Boolean).join(", ");
      // the plate agrees when the year and the power that were said are the ones printed
      const numbers = (text) => (String(text).match(/\d+(?:[.,]\d+)?/g) || []).map((n) => n.replace(",", "."));
      const same = (said) => [v.year, v.powerKw].filter(Boolean).every((n) => numbers(said).includes(numbers(n)[0]));
      apply([facts.heating_nameplate], shown, photo, same);
    }
  }
  return conflicts;
}
