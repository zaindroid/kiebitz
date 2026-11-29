// Pins on the 3D model: where a photo or a finding of the checklist belongs in the house.
// A pin is placed by rule (the meter cabinet goes where the plan says "Hall", the indoor unit where it
// says "Boiler room") or by hand, and it carries the id of its checklist item so a tap can open it.
import { placeOnPlan } from "../twin/plan.mjs";

export const PIN_RULES = [
  { key: "meter", item: /open meter cabinet|meter cabinet number|service connection box/i, room: /hall|corridor|entrance|utility|cellar|basement|flur|keller/i, label: "Meter cabinet" },
  { key: "indoor", item: /location of the heat pump indoor unit|current heating system$|wall penetration, inside/i, room: /boiler|heating|plant|utility|technik|heizung/i, label: "Heat pump indoor unit" },
  { key: "passage", item: /narrowest and lowest passage/i, room: /stairs|staircase|treppe/i, label: "Narrow passage" },
];

/**
 * -> {pins: [{id, label, x, y, z, kind, room}], hazards: [{id, x, y, r, text}]}
 * `manual` is {taskOrSlotId: {x, y}} with x and y from 0 to 1 across the plan, set by hand.
 */
export function planPins({ figure, result, manual = {} }) {
  const things = [...Object.values(result.slots || {}), ...Object.values(result.tasks || {})].filter((t) => !t.hidden);
  const rooms = figure.parts.filter((p) => p.id !== "base");
  const done = (t) => t.state === "filled";
  const pins = [], perRoom = new Map();
  const add = (thing, at, roomId, label) => {
    if (pins.some((p) => p.id === thing.id)) return;
    const n = perRoom.get(roomId) || 0;
    perRoom.set(roomId, n + 1);
    pins.push({ id: thing.id, label, x: +(at.x + n * 0.45).toFixed(2), y: +(at.y + n * 0.3).toFixed(2), z: 0.5, kind: done(thing) ? "done" : "open", room: roomId });
  };
  for (const [id, spot] of Object.entries(manual)) { // by hand first: it wins over the rules
    const thing = things.find((t) => t.id === id);
    if (!thing || !Number.isFinite(spot?.x) || !Number.isFinite(spot?.y)) continue;
    const at = placeOnPlan(figure, Math.min(1, Math.max(0, spot.x)), Math.min(1, Math.max(0, spot.y)));
    add(thing, at, at.room || "plan", thing.label.split(": ").pop().slice(0, 40));
  }
  for (const rule of PIN_RULES) {
    const room = rooms.find((r) => rule.room.test(r.name)), mine = things.filter((t) => rule.item.test(t.label));
    const thing = mine.find((t) => !done(t)) || mine[0];
    if (!room || !thing || manual[thing.id]) continue;
    add(thing, { x: room.labelAt.x, y: room.labelAt.y }, room.id, rule.label);
  }
  // hazards: what a photo at a pin showed, and a passage that was measured
  const hazards = [];
  for (const risk of result.verdict?.risks || []) {
    const pin = pins.find((p) => p.id === risk.id);
    if (pin) { pin.kind = "hazard"; hazards.push({ id: `risk-${risk.id}`, x: pin.x, y: pin.y, r: 1.2, text: risk.text }); }
  }
  const passage = things.find((t) => /narrowest and lowest passage/i.test(t.label) && done(t)), passagePin = passage && pins.find((p) => p.id === passage.id);
  if (passagePin) { passagePin.kind = "hazard"; passagePin.label = `Narrow passage: ${String(passage.value).slice(0, 40)}`; hazards.push({ id: "passage", x: passagePin.x, y: passagePin.y, r: 1.2, text: `Narrow passage: ${passage.value}` }); }
  return { pins, hazards };
}

const SCHEMA = { type: "OBJECT", required: ["corners", "rooms"], propertyOrdering: ["corners", "rooms"], properties: {
  corners: { type: "ARRAY", items: { type: "OBJECT", required: ["x", "y"], properties: { x: { type: "NUMBER" }, y: { type: "NUMBER" } } } },
  rooms: { type: "ARRAY", items: { type: "OBJECT", required: ["name", "x", "y"], properties: { name: { type: "STRING" }, x: { type: "NUMBER" }, y: { type: "NUMBER" } } } } } };
const ASK = "This is a photo of a floor plan drawn on a sheet. Give the four corners of the drawing's outer walls (not of the paper), as fractions of the picture from 0 to 1: x across from the left, y down from the top. "
  + "Then list every room name that is printed on the plan, with the point where its text sits, in the same fractions. Do not invent names.";
const DEFAULT = [[0.08, 0.08], [0.92, 0.08], [0.92, 0.92], [0.08, 0.92]];

/**
 * A photo of a plan -> {corners: [[x, y] x4] (top-left, top-right, bottom-right, bottom-left), labels, guessed}.
 * The vision model only suggests; the person drags the corners before anything is built from them.
 */
export async function suggestCorners({ buf, mime, generate, info = {} }) {
  if (!generate) return { corners: DEFAULT, labels: [], guessed: false };
  let answer;
  try { answer = await generate({ model: "gemini-4-hydrogen", parts: [{ text: ASK }, { inlineData: { mimeType: mime, data: buf.toString("base64") } }], schema: SCHEMA, info: { ...info, pass: "plan-corners" } }); }
  catch { return { corners: DEFAULT, labels: [], guessed: false }; }
  const ok = (v) => typeof v === "number" && v >= 0 && v <= 1;
  const labels = (Array.isArray(answer?.rooms) ? answer.rooms : []).filter((r) => typeof r?.name === "string" && ok(r.x) && ok(r.y)).slice(0, 30).map((r) => ({ name: r.name.replace(/[<>]/g, "").trim().slice(0, 40), x: r.x, y: r.y })).filter((r) => r.name);
  const pts = (Array.isArray(answer?.corners) ? answer.corners : []).filter((c) => ok(c?.x) && ok(c?.y)).map((c) => [c.x, c.y]);
  if (pts.length !== 4) return { corners: DEFAULT, labels, guessed: false };
  // whatever order they came in: top-left first, then clockwise
  const cx = pts.reduce((s, p) => s + p[0], 0) / 4, cy = pts.reduce((s, p) => s + p[1], 0) / 4;
  const round = pts.sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  const first = round.reduce((best, p, i) => (p[0] + p[1] < round[best][0] + round[best][1] ? i : best), 0);
  return { corners: [...round.slice(first), ...round.slice(0, first)], labels, guessed: true };
}

const NUM = { type: "NUMBER" }, BOX = ["x0", "y0", "x1", "y1"];
const PLAN_SCHEMA = { type: "OBJECT", required: ["rooms", "doors"], properties: {
  rooms: { type: "ARRAY", items: { type: "OBJECT", required: ["name", ...BOX], properties: { name: { type: "STRING" }, x0: NUM, y0: NUM, x1: NUM, y1: NUM } } },
  doors: { type: "ARRAY", items: { type: "OBJECT", required: BOX, properties: { x0: NUM, y0: NUM, x1: NUM, y1: NUM } } } } };
const PLAN_ASK = "This is an architectural floor plan, flattened so that it fills the picture. For every enclosed room or clearly bounded area "
  + "(including passages, bathrooms, stairs and the reception), give its name as printed on the plan (or a short description if it has none) "
  + "and the rectangle of its floor inside the walls, as fractions of the picture from 0 to 1: x0 and x1 across from the left, y0 and y1 down from the top. "
  + "Follow the wall lines exactly; neighbouring rooms meet at the wall between them. "
  + "Then list every doorway or opening in a wall: the small rectangle of the gap in the wall itself, in the same fractions. "
  + "Also list as openings the places where two of those areas meet with no wall drawn between them (for example where a passage opens into a hall or a waiting area): the whole length of that boundary, as a thin rectangle. "
  + "Ignore furniture, chairs, desks, text and dimension lines. Do not list windows.";

/**
 * The flattened plan -> what a vision model reads on it: {rooms: [{name, box}], doors: [box]}, each box
 * [x0, y0, x1, y1] as fractions of the picture. Rooms come out in the shape the plan draws them, named as
 * printed, and the doorways where the plan has gaps in its walls. Empty lists when the model cannot be reached.
 */
export async function readPlan({ buf, mime, generate, info = {} }) {
  const none = { rooms: [], doors: [] };
  if (!generate) return none;
  let answer;
  try { answer = await generate({ model: "gemini-4-hydrogen", parts: [{ text: PLAN_ASK }, { inlineData: { mimeType: mime, data: buf.toString("base64") } }], schema: PLAN_SCHEMA, info: { ...info, pass: "plan-read" } }); }
  catch { return none; }
  const box = (b) => { const v = BOX.map((k) => b?.[k]); if (!v.every((n) => typeof n === "number" && n >= -0.01 && n <= 1.01)) return null; const [x0, y0, x1, y1] = v.map((n) => Math.min(1, Math.max(0, n))); return x1 > x0 && y1 > y0 ? [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)] : null; };
  const rooms = (Array.isArray(answer?.rooms) ? answer.rooms : []).map((r) => ({ name: String(r?.name ?? "").replace(/[<>]/g, "").trim().slice(0, 40), box: box(r) }))
    .filter((r) => r.box && (r.box[2] - r.box[0]) * (r.box[3] - r.box[1]) >= 0.0008).slice(0, 40);
  const doors = (Array.isArray(answer?.doors) ? answer.doors : []).map(box).filter(Boolean).slice(0, 80);
  return { rooms, doors };
}
