// A floor plan photo -> a figure.json for figure-kit, written by a vision model the way the kit's own skill
// tells a model to write one, and checked by the kit's own check. Whatever the check finds goes back to the
// model to fix, for two rounds at most. The finished figure is then made ready for the rest of the app:
// each room is a part whose id starts with "room-" and whose first solid is its floor outline, and a faint
// base part covers the whole plan.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { normalize } from "../vendor/figure-kit/src/spec.mjs";
import { inspect } from "../vendor/figure-kit/src/check.mjs";

const KIT = fileURLToPath(new URL("../vendor/figure-kit/", import.meta.url));
const read = (file) => readFileSync(KIT + file, "utf8");
export const WALL_HEIGHT = 2.5;

/** What the model is told: the plan rules, then the kit's skill, spec and floor-plan example, unchanged. */
export function authorBrief(widthMetres) {
  return [
    "You turn a photo of an architectural floor plan into a figure.json for figure-kit. Follow the skill and the spec below exactly.",
    "Rules for a floor plan:",
    `- Units are metres ("units": "m"). The building is about ${widthMetres} m wide from outer wall to outer wall; take every room size printed on the plan (convert feet and inches) and keep the layout exactly as drawn. The front of the building (its entrance) is at large y.`,
    "- One part per room or area, named as printed on the plan, with its floor as a box (z 0, h 0.05, look floor or a soft colour) as the part's first solid. Put a labelAt in the middle of each room.",
    `- One part with id "walls" holding every wall as a box: outer walls 0.3 m thick, inner walls 0.12 m, ${WALL_HEIGHT} m high, standing on z 0. Leave a gap in the wall wherever the plan shows a door or an opening; build no door leaves and no windows.`,
    "- Stairs as a stairs shape where the plan has them. Fixed furniture drawn on the plan (counters, desks) may be added as simple boxes in their own part; leave out chairs and loose items.",
    "- Walls touch the floors and each other but must not overlap other parts: the check reports overlaps.",
    "- No steps or flows are needed.",
    "Answer with the figure.json only.",
    "", "=== SKILL.md ===", read("SKILL.md"), "", "=== docs/spec.md ===", read("docs/spec.md"), "", "=== example: examples/rooms/figure.json ===", read("examples/rooms/figure.json"),
  ].join("\n");
}

/** The kit's check, as the lines it would print: errors first, then warnings. */
export function checkFigure(fig) {
  const res = normalize(fig);
  const warnings = [...res.warnings, ...(res.figure ? inspect(res.figure).warnings : [])];
  return { ok: res.ok, lines: [...res.errors.map((e) => `ERROR ${e}`), ...warnings.map((w) => `WARN ${w}`)] };
}

/**
 * Writes and checks the figure. `generate` is the vision model call (as in core/generate.mjs).
 * Returns {figure, rounds, problems} with the kit's last remaining problem lines; throws when no figure passes.
 */
export async function authorFigure({ buf, mime, generate, widthMetres = 10, info = {}, rounds = 3 }) {
  const system = authorBrief(widthMetres);
  let parts = [{ text: "Here is the floor plan. Write its figure.json." }, { inlineData: { mimeType: mime, data: buf.toString("base64") } }];
  let best = null;
  for (let round = 1; round <= rounds; round++) {
    const fig = await generate({ system, parts, model: "gemini-4-hydrogen", info: { ...info, pass: `plan-figure-${round}` } });
    const { ok, lines } = checkFigure(fig);
    if (ok) best = { figure: fig, rounds: round, problems: lines };
    if (ok && lines.length <= 3) break;
    parts = [...parts, { text: `Your figure.json:\n${JSON.stringify(fig)}\n\nThe check found these problems. Fix every one and answer with the whole corrected figure.json:\n${lines.join("\n")}` }];
  }
  if (!best) throw Object.assign(new Error("The floor plan could not be turned into a model that passes the check."), { status: 422, plain: true });
  return best;
}

const SCALE = { m: 1, cm: 0.01, mm: 0.001, ft: 0.3048, in: 0.0254 };
const scaleSolid = (s, k) => {
  const out = { ...s };
  for (const key of ["x", "y", "z", "w", "d", "h", "r", "r2", "at", "wall", "floor"]) if (typeof out[key] === "number") out[key] = +(out[key] * k).toFixed(3);
  if (Array.isArray(out.points)) out.points = out.points.map((p) => p.map((v) => +(v * k).toFixed(3)));
  if (Array.isArray(out.doors)) out.doors = out.doors.map((d) => ({ ...d, ...(typeof d.at === "number" ? { at: d.at * k } : {}), ...(typeof d.w === "number" ? { w: d.w * k } : {}) }));
  return out;
};
const isFloor = (s) => (s.shape === "box" || s.shape === "prism") && (s.z ?? 0) <= 0.2 && s.h > 0 && s.h <= 0.3;
const footprint = (s) => (s.shape === "prism" ? s.points : [[s.x, s.y], [s.x + s.w, s.y], [s.x + s.w, s.y + s.d], [s.x, s.y + s.d]]);
const areaOf = (pts) => Math.abs(pts.reduce((a, [x, y], i) => { const [u, v] = pts[(i + 1) % pts.length]; return a + x * v - u * y; }, 0)) / 2;

/**
 * The checked figure, made ready for the app: metres, rooms as "room-N" parts whose first solid is the floor
 * as an outline, other parts (walls, furniture, stairs) kept as they are, and a faint base under everything.
 */
export function forTheApp(fig, { title } = {}) {
  const k = SCALE[String(fig.units || "m").toLowerCase()] || 1;
  const parts = (fig.parts || []).map((p) => ({ ...p, solids: (p.solids || []).map((s) => scaleSolid(s, k)), ...(p.labelAt ? { labelAt: { x: p.labelAt.x * k, y: p.labelAt.y * k, z: Math.max(p.labelAt.z * k, 1.3) } } : {}) }));
  const solids = parts.flatMap((p) => p.solids);
  const xs = solids.flatMap((s) => (s.points ? s.points.map((p) => p[0]) : [s.x, (s.x ?? 0) + (s.w ?? 0)])).filter(Number.isFinite);
  const ys = solids.flatMap((s) => (s.points ? s.points.map((p) => p[1]) : [s.y, (s.y ?? 0) + (s.d ?? 0)])).filter(Number.isFinite);
  const x0 = Math.min(0, ...xs), y0 = Math.min(0, ...ys), x1 = Math.max(...xs), y1 = Math.max(...ys);
  const shift = (s) => ({ ...s, ...(typeof s.x === "number" ? { x: +(s.x - x0).toFixed(3) } : {}), ...(typeof s.y === "number" ? { y: +(s.y - y0).toFixed(3) } : {}), ...(s.points ? { points: s.points.map(([x, y, ...z]) => [+(x - x0).toFixed(3), +(y - y0).toFixed(3), ...z]) } : {}) });
  let n = 0;
  const out = parts.map((p) => {
    const moved = p.solids.map(shift), floors = moved.filter(isFloor);
    const room = p.id !== "walls" && floors.length && floors.some((s) => areaOf(footprint(s)) >= 0.8);
    if (!room) return { ...p, id: /^room-|^base$/.test(p.id) ? `part-${p.id}` : p.id, solids: moved };
    // the largest floor is the room's outline; the others stay as solids of the room
    const main = floors.reduce((a, b) => (areaOf(footprint(b)) > areaOf(footprint(a)) ? b : a));
    const outline = footprint(main).map(([x, y]) => [+x.toFixed(2), +y.toFixed(2)]);
    const mid = (i) => +(outline.reduce((t, p) => t + p[i], 0) / outline.length).toFixed(2);
    const at = p.labelAt ? { ...p.labelAt, x: +(p.labelAt.x - x0).toFixed(2), y: +(p.labelAt.y - y0).toFixed(2) } : { x: mid(0), y: mid(1), z: 1.3 }; // every room needs a label point: the map uses it
    return { ...p, id: `room-${++n}`, size: `${areaOf(outline).toFixed(1)} m2`, role: `${areaOf(outline).toFixed(1)} m2`, ...(at ? { labelAt: at } : {}),
      solids: [{ shape: "prism", points: outline, z: main.z ?? 0, h: main.h, ...(main.color ? { color: main.color } : { look: main.look || "floor" }) }, ...moved.filter((s) => s !== main)] };
  });
  if (!n) throw Object.assign(new Error("The model of the plan has no rooms in it."), { status: 422, plain: true });
  const w = +(x1 - x0).toFixed(2), d = +(y1 - y0).toFixed(2);
  return { title: title || fig.title || "Floor plan", units: "m", view: { rotate: -35, tilt: 58 },
    parts: [{ id: "base", name: "Plan", role: "The outline of the plan.", ghost: true, solids: [{ shape: "box", x: 0, y: 0, z: -0.02, w, d, h: 0.02, look: "base" }] }, ...out],
    source: String(fig.source || "Drawn from the floor plan photo with figure-kit.").slice(0, 400) };
}
