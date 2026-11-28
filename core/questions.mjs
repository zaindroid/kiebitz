// Turns a checklist template into closed questions for a decision model.
import { clean } from "./checklist.mjs";

export const NOT_STATED = "not_stated";
const LATER_WINS = " If something is corrected later in the text, the later statement counts.";

/** Radio items and Checkbox parts -> choice questions. Returns {questions, meta} keyed by task id. */
export function transcriptQuestions(items) {
  const questions = {}, meta = {};
  for (const item of items) {
    if (item.type === "Radio") {
      const options = Object.fromEntries(item.parts.map((p) => [p.id, p.text]));
      questions[item.id] = { type: "choice", instructions: `${clean(item.title)} ${clean(item.description)}`.trim() + LATER_WINS,
        criteria: { ...options, [NOT_STATED]: "The text does not settle this." } };
      meta[item.id] = { itemId: item.id, kind: "radio", label: clean(item.title), options, segmentKey: item.segmentKey };
    } else if (item.type === "Checkbox" && !isPhotoQuality(item)) {
      for (const part of item.parts) {
        questions[part.id] = { type: "choice", instructions: `${clean(item.title)} Does the text say this applies: "${part.text}"?` + LATER_WINS,
          criteria: { yes: "The text says it applies.", no: "The text says it does not apply.", [NOT_STATED]: "The text does not say." } };
        meta[part.id] = { itemId: item.id, partId: part.id, kind: "checkbox", label: `${clean(item.title)}: ${part.text}`, options: { yes: "Yes", no: "No" }, segmentKey: item.segmentKey };
      }
    }
  }
  return { questions, meta };
}

export const isPhotoQuality = (item) => item.type === "Checkbox" && /photo quality/i.test(item.title);

/**
 * One photo -> which upload slot, the four quality problems, and risk flags. Slots with the same label
 * (Reonic's template repeats "Meter 1.8.0" in two blocks) are merged into one option, so a photo that fits
 * both is not reported as undecided.
 */
export function photoQuestions(items) {
  const groups = new Map();
  for (const item of items.filter((i) => i.type === "Image")) for (const part of item.parts) {
    const label = clean(part.title) || clean(item.title);
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(part.id);
  }
  const slotOptions = {}, slotParts = {};
  [...groups].forEach(([label, partIds], i) => { slotOptions[`slot_${i}`] = label; slotParts[`slot_${i}`] = partIds; });
  const questions = {
    slot: { type: "choice", instructions: "Which upload slot does this photo belong in?", criteria: { ...slotOptions, none: "None of these, or not a site photo." } },
    glare: { type: "noul", instructions: "Is the important part of the photo hidden by glare or reflections?" },
    dark: { type: "noul", instructions: "Is the photo too dark or too bright to read?" },
    blocked: { type: "noul", instructions: "Is a finger, shadow or other object covering part of the picture?" },
    blurred: { type: "noul", instructions: "Is the photo too blurred to read its details?" },
  };
  return { questions, slotOptions, slotParts };
}

/** Risk questions are only asked about photos of the thing they concern. Keyed by words in the slot label. */
export const RISKS = [
  { id: "screw_fuses", when: /meter cabinet|service connection/i, text: "Old screw-in fuses or a spinning-disc meter", q: "Does the photo show an electrical cabinet with screw-in ceramic fuses or a spinning-disc meter?" },
  { id: "corrugated_roof", when: /roof/i, text: "Corrugated roofing that may contain asbestos", q: "Does the photo show corrugated fibre-cement roofing sheets of the kind that may contain asbestos?" },
  { id: "shading", when: /roof/i, text: "Roof shaded by a tree or building", q: "Is a roof surface in the photo clearly shaded by a large tree or a neighbouring building?" },
  { id: "heritage_style", when: /roof|scaffolding/i, text: "Possibly a protected historic building", q: "Does the photo show a half-timbered or otherwise historic building that may be heritage protected?" },
];
export function riskQuestions(slotLabel) {
  const out = {};
  for (const risk of RISKS) if (risk.when.test(slotLabel)) out[`risk_${risk.id}`] = { type: "noul", instructions: risk.q };
  return out;
}
