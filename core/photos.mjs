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
      photos: mine.map((ph) => ({ sourceId: ph.sourceId, file: ph.file, usable: ph.usable, reason: ph.reason, risks: ph.risks, read: ph.read, by: ph.slot.by, ...(ph.origin === "whatsapp" ? { origin: ph.origin } : {}), ...(ph.marked ? { marked: true } : {}) })),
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
export const loosePhotos = (photos) => photos.filter((ph) => !ph.slot).map((ph) => ({ sourceId: ph.sourceId, file: ph.file, usable: ph.usable, reason: ph.reason, ...(ph.origin === "whatsapp" ? { origin: ph.origin } : {}), ...(ph.marked ? { marked: true } : {}) }));

/**
 * Printed values against said values. Changes `tasks` and `facts` in place and returns the conflicts.
 *   said and shown agree      -> the task is marked confirmed, with the photo
 *   said and shown differ     -> the task becomes unclear; the conflict lists every photo that disagrees
 *   photos differ from each other -> a conflict of its own, whatever was said
 *   only shown, photos agree  -> the value is kept, with the photo as its evidence
 */
export function compareShown({ tasks, facts, photos }) {
  const conflicts = [];
  const textTasks = (pattern) => Object.values(tasks).filter((t) => t.kind === "text" && pattern.test(t.label));
  const sameCode = (a, b) => squash(a).includes(squash(b)) || squash(b).includes(squash(a));
  const sameReading = (a, b) => wholeReading(a) !== "" && wholeReading(a) === wholeReading(b);
  const numbers = (text) => (String(text).match(/\d+(?:[.,]\d+)?/g) || []).map((n) => n.replace(",", "."));

  // every printed value that was read, grouped by what it is compared with
  const groups = new Map();
  const add = (key, targets, noun, same, value, photo, more = {}) => {
    if (!value || !targets.length) return;
    if (!groups.has(key)) groups.set(key, { key, targets, noun, same, shown: [] });
    groups.get(key).shown.push({ value, file: photo.file, sourceId: photo.sourceId, agrees: (said) => same(said, value), ...more });
  };
  for (const photo of photos.filter((ph) => ph.usable && ph.read)) {
    const v = photo.read.values;
    if (photo.read.kind === "meter") {
      // two meters in one house are both "the meter number": agreeing with either one is a confirmation
      add("meter number", textTasks(/meter number/i).filter((t) => !/cabinet/i.test(t.label)), "meter numbers", sameCode, v.meterNumber, photo);
      add("reading", [facts.meter_reading].filter(Boolean), "readings", sameReading, v.reading180, photo, { meter: v.meterNumber });
      add("feed-in reading", [facts.feed_in_reading].filter(Boolean), "readings", sameReading, v.reading280, photo, { meter: v.meterNumber });
    } else if (photo.read.kind === "cabinet") {
      add("cabinet number", textTasks(/cabinet number/i), "cabinet numbers", sameCode, v.cabinetNumber, photo);
    } else if (photo.read.kind === "nameplate") {
      const shown = [v.maker, v.model, v.year, v.powerKw && `${String(v.powerKw).replace(/\s*kw$/i, "")} kW`].filter(Boolean).join(", ");
      // the plate agrees when the year and the power that were said are the ones printed
      add("nameplate", [facts.heating_nameplate].filter(Boolean), "nameplates", (a, b) => squash(a) === squash(b), shown, photo,
        { agrees: (said) => [v.year, v.powerKw].filter(Boolean).every((n) => numbers(said).includes(numbers(n)[0])) });
    }
  }

  const lineOf = (t) => (t.evidence[0] ? { timeSeconds: t.evidence[0].timeSeconds, speaker: t.evidence[0].speaker, text: t.evidence[0].text } : null);
  for (const g of groups.values()) {
    // the different values the photos show, each with the photos that show it
    const distinct = [];
    for (const s of g.shown) { const hit = distinct.find((d) => g.same(d.value, s.value)); if (hit) hit.photos.push(s); else distinct.push({ value: s.value, photos: [s] }); }
    const said = g.targets.filter((t) => t.state === "filled" && !t.fromPhoto);
    // photos that agree with nothing that was said
    const apart = g.shown.filter((s) => !said.some((t) => s.agrees(t.value)));
    for (const t of said) {
      const agreeing = g.shown.find((s) => s.agrees(t.value));
      if (agreeing) { t.confirmedBy = { file: agreeing.file, sourceId: agreeing.sourceId, shown: agreeing.value }; continue; }
      if (!apart.length) continue; // the photos agree with another thing that was said, such as the second meter's number
      const values = distinct.filter((d) => d.photos.some((s) => apart.includes(s))).map((d) => d.value);
      t.said = t.value;
      t.state = "unclear";
      t.candidates = [{ value: t.said, valueLabel: t.said, p: t.confidence, from: "conversation" }, ...values.map((value) => ({ value, valueLabel: value, p: 1, from: "photo" }))];
      t.shown = { value: values.join(" and "), file: apart[0].file, sourceId: apart[0].sourceId };
      conflicts.push({ id: t.id, label: t.label, said: t.said, shown: values.join(" and "), file: apart[0].file, photos: apart.map((s) => ({ shown: s.value, file: s.file })), line: lineOf(t),
        text: `said ${t.said}, the ${apart.length > 1 ? "photos show" : "photo shows"} ${values.join(" and ")}` });
    }
    if (distinct.length === 1) { // nobody said it; the photos show it, and they agree
      const first = distinct[0].photos[0];
      for (const t of g.targets) if (t.state === "missing") Object.assign(t, { state: "filled", value: first.value, valueLabel: first.value, confidence: 1, fromPhoto: true, shown: { value: first.value, file: first.file, sourceId: first.sourceId } });
    }
    // photos of the same thing that show different values. Two meter numbers are two meters, and readings
    // on photos that show different meter numbers belong to different meters: neither is a contradiction.
    const twoMeters = g.key === "meter number" || (distinct.length > 1 && distinct.every((d) => d.photos[0].meter) && new Set(distinct.map((d) => squash(d.photos[0].meter))).size === distinct.length);
    if (distinct.length > 1 && !twoMeters) {
      conflicts.push({ id: g.targets[0].id, kind: "photos", label: g.targets[0].label, said: null, shown: distinct.map((d) => d.value).join(" and "), file: distinct[0].photos[0].file,
        photos: distinct.map((d) => ({ shown: d.value, file: d.photos[0].file })), line: null, text: `two photos show different ${g.noun}: ${distinct.map((d) => d.value).join(" and ")}` });
    }
  }
  return conflicts;
}
