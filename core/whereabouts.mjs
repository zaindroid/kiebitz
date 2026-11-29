// Where the installer is, worked out from what the visit itself tells us, without any tracking:
//   - what is being said: "let's go down to the boiler room" puts them in the boiler room
//   - a photo that was just taken: a photo that fills the meter cabinet slot was taken at the meter cabinet
// The decision model answers one closed question (which room of this plan, or not clear); code moves the
// position only when it is sure enough, and the position keeps its reason: the line or the photo.
import { isRoom } from "../twin/plan.mjs";
import { lineOf } from "./passages.mjs";

export const WHEREABOUTS = { lines: 6, sureFrom: 0.75 };
const NOT_CLEAR = "not_clear";

/** The rooms of a plan as options of a choice question, keyed by room id. */
export function roomQuestion(figure) {
  const rooms = figure.parts.filter(isRoom);
  return { type: "choice", instructions: "Which room of the house are the people in at the end of this part of the conversation? Go only by what is said about where they are or where they are going right now.",
    criteria: { ...Object.fromEntries(rooms.map((r) => [r.id, r.name])), [NOT_CLEAR]: "It is not clear from this which room they are in." } };
}

/**
 * The last lines of the conversation -> {room, p, line} or null. `line` is the newest of those lines,
 * kept as the reason. Rooms that all carry made-up names ("Room 1") cannot be told apart by talk, so
 * nothing is asked then.
 */
export async function roomFromTalk({ figure, segments, decide, info = {} }) {
  const rooms = figure.parts.filter(isRoom);
  if (!segments.length || !rooms.some((r) => !/^Room \d+$/.test(r.name))) return null;
  const last = segments.slice(-WHEREABOUTS.lines);
  const answers = await decide([{ type: "text", text: `Part of a site visit conversation.\n\n${last.map(lineOf).join("\n")}` }], { room: roomQuestion(figure) }, { ...info, pass: "whereabouts" });
  const [id, p = 0] = Object.entries(answers.room?.probabilities || {}).sort((a, b) => b[1] - a[1])[0] || [];
  const room = rooms.find((r) => r.id === id);
  if (!room || p < WHEREABOUTS.sureFrom) return null;
  const line = last.at(-1);
  return { room, p: +p.toFixed(2), line: { timeSeconds: line.timeSeconds, speaker: line.speaker, text: line.text } };
}

/** The pin of the slot a photo filled, or null: the place the photo was taken. */
export function pinOfPhoto(pins, slots, file) {
  const slot = Object.values(slots || {}).find((s) => s.photos.some((p) => p.file === file && p.usable));
  if (!slot) return null;
  const mine = Object.values(slots).filter((s) => s.photos.some((p) => p.file === file)).map((s) => s.id); // same-label slots share the photo
  const pin = pins.find((p) => mine.includes(p.id));
  return pin ? { pin, slot } : null;
}
