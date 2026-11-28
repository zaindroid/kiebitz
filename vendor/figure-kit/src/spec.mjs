// Reads a figure.json, reports every problem in plain words, and expands the friendly shapes
// (box, room, stairs, pipe ...) into three low-level solids the mesher understands.
//
// Coordinates: x runs left to right, y runs from the back to the front, z is height. One unit is whatever
// the figure says in "units" (ft, mm, cm ...). Nothing here needs a browser.

export const LOOKS = {
  body: [0.965, 0.96, 0.945],
  white: [1, 1, 1],
  floor: [1, 1, 1],
  wall: [0.9, 0.9, 0.885],
  light: [0.9, 0.9, 0.885],
  base: [0.8, 0.8, 0.78],
  grey: [0.8, 0.8, 0.78],
  dark: [0.27, 0.27, 0.3],
  metal: [0.78, 0.81, 0.85],
  blue: [0.72, 0.82, 0.94],
  green: [0.74, 0.88, 0.76],
  yellow: [0.97, 0.9, 0.62],
  red: [0.95, 0.72, 0.68],
};
export const SHAPES = ["box", "cylinder", "sphere", "prism", "room", "stairs", "pipe"];
const SIDES = ["north", "south", "east", "west"];
const PRESETS = ["3d", "top", "front", "side"];

const KEY_ALIAS = { type: "shape", kind: "shape", width: "w", depth: "d", height: "h", radius: "r", length: "h", colour: "color", material: "look" };
const PART_ALIAS = { label: "name", title: "name", description: "role", desc: "role", purpose: "role", function: "role", shapes: "solids", geometry: "solids" };
const PART_KEYS = ["id", "name", "size", "role", "aliases", "ghost", "solids", "labelAt"];
const SHAPE_ALIAS = { cube: "box", cuboid: "box", rect: "box", rectangle: "box", block: "box", slab: "box", cyl: "cylinder", tube: "cylinder", disc: "cylinder", disk: "cylinder", cone: "cylinder", ball: "sphere", dome: "sphere", polygon: "prism", extrude: "prism", stair: "stairs", steps: "stairs", hose: "pipe", cable: "pipe", wire: "pipe" };

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);

function distance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const keep = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = keep;
    }
  }
  return row[b.length];
}
export function nearest(word, options) {
  let best = "", score = Infinity;
  for (const option of options) {
    const d = distance(String(word).toLowerCase(), option);
    if (d < score) (score = d), (best = option);
  }
  return score <= Math.max(2, Math.floor(String(word).length / 3)) ? best : "";
}

function colourOf(solid, where, problems) {
  if (typeof solid.color === "string") {
    const hex = solid.color.trim().match(/^#?([0-9a-f]{6}|[0-9a-f]{3})$/i);
    if (hex) {
      const h = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join("") : hex[1];
      return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
    }
    if (LOOKS[solid.color.toLowerCase()]) return LOOKS[solid.color.toLowerCase()];
    problems.warn(`${where}.color "${solid.color}" is not a colour. Use a hex colour like "#c8d6e5" or one of the looks: ${Object.keys(LOOKS).join(", ")}.`);
  }
  if (solid.look === undefined) return null;
  const look = String(solid.look).toLowerCase();
  if (LOOKS[look]) return LOOKS[look];
  const guess = nearest(look, Object.keys(LOOKS));
  problems.warn(`${where}.look "${solid.look}" is not known${guess ? `, did you mean "${guess}"?` : "."} Looks: ${Object.keys(LOOKS).join(", ")}. Using "body".`);
  return null;
}

const roundRect = (x, y, w, d, r) => {
  const q = Math.min(r, w / 2, d / 2);
  if (!(q > 0)) return [[x, y], [x + w, y], [x + w, y + d], [x, y + d]];
  const out = [];
  for (const [cx, cy, a0] of [[x + w - q, y + q, -90], [x + w - q, y + d - q, 0], [x + q, y + d - q, 90], [x + q, y + q, 180]])
    for (let i = 0; i <= 6; i++) {
      const a = ((a0 + i * 15) * Math.PI) / 180;
      out.push([cx + q * Math.cos(a), cy + q * Math.sin(a)]);
    }
  return out;
};
const boxPrim = (x, y, z, w, d, h, col, exact = true) => ({ t: "prism", pts: [[x, y], [x + w, y], [x + w, y + d], [x, y + d]], z, h, col, exact, bb: [[x, y, z], [x + w, y + d, z + h]] });

// ---- one friendly shape -> low-level solids ----
function expand(solid, where, problems, defaults) {
  const s = {};
  for (const [key, value] of Object.entries(solid)) s[KEY_ALIAS[key] && solid[KEY_ALIAS[key]] === undefined ? KEY_ALIAS[key] : key] = value;
  let shape = String(s.shape ?? "").toLowerCase();
  if (SHAPE_ALIAS[shape]) shape = SHAPE_ALIAS[shape];
  if (!shape) {
    problems.error(`${where} has no "shape". Add one of: ${SHAPES.join(", ")}. Example: {"shape":"box","x":0,"y":0,"z":0,"w":4,"d":3,"h":2}`);
    return [];
  }
  if (!SHAPES.includes(shape)) {
    const guess = nearest(shape, SHAPES);
    problems.error(`${where}.shape "${s.shape}" is not a shape${guess ? `, did you mean "${guess}"?` : "."} Shapes: ${SHAPES.join(", ")}.`);
    return [];
  }
  const need = (keys, positive = []) => {
    let ok = true;
    for (const key of keys)
      if (!isNum(s[key])) {
        problems.error(`${where} (${shape}) needs a number for "${key}"${s[key] === undefined ? ", it is missing" : `, got ${JSON.stringify(s[key])}`}.`);
        ok = false;
      }
    for (const key of positive)
      if (isNum(s[key]) && !(s[key] > 0)) {
        problems.error(`${where} (${shape}) needs "${key}" above 0, got ${s[key]}.`);
        ok = false;
      }
    return ok;
  };
  const z = isNum(s.z) ? s.z : 0;
  if (s.z !== undefined && !isNum(s.z)) problems.error(`${where}.z must be a number, got ${JSON.stringify(s.z)}.`);
  const col = colourOf(s, where, problems);

  if (shape === "box") {
    if (!need(["x", "y", "w", "d", "h"], ["w", "d", "h"])) return [];
    const round = isNum(s.round) && s.round > 0 ? s.round : 0;
    if (!round) return [boxPrim(s.x, s.y, z, s.w, s.d, s.h, col ?? LOOKS.body)];
    return [{ t: "prism", pts: roundRect(s.x, s.y, s.w, s.d, round), z, h: s.h, col: col ?? LOOKS.body, bb: [[s.x, s.y, z], [s.x + s.w, s.y + s.d, z + s.h]] }];
  }
  if (shape === "cylinder") {
    if (!need(["x", "y", "r", "h"], ["r", "h"])) return [];
    const axis = String(s.axis ?? "z").toLowerCase();
    if (!["x", "y", "z"].includes(axis)) {
      problems.error(`${where}.axis must be "x", "y" or "z", got ${JSON.stringify(s.axis)}.`);
      return [];
    }
    const r1 = isNum(s.r2) && s.r2 >= 0 ? s.r2 : s.r;
    const a = [s.x, s.y, z], b = a.slice();
    b[{ x: 0, y: 1, z: 2 }[axis]] += s.h;
    const R = Math.max(s.r, r1), lo = a.map((v, i) => Math.min(v, b[i]) - (i === { x: 0, y: 1, z: 2 }[axis] ? 0 : R)), hi = a.map((v, i) => Math.max(v, b[i]) + (i === { x: 0, y: 1, z: 2 }[axis] ? 0 : R));
    return [{ t: "cone", a, b, r0: s.r, r1, col: col ?? LOOKS.body, bb: [lo, hi] }];
  }
  if (shape === "sphere") {
    if (!need(["x", "y", "r"], ["r"])) return [];
    return [{ t: "ball", c: [s.x, s.y, z], r: s.r, col: col ?? LOOKS.body, bb: [[s.x - s.r, s.y - s.r, z - s.r], [s.x + s.r, s.y + s.r, z + s.r]] }];
  }
  if (shape === "prism") {
    if (!need(["h"], ["h"])) return [];
    const pts = s.points;
    if (!Array.isArray(pts) || pts.length < 3 || !pts.every((p) => Array.isArray(p) && p.length >= 2 && isNum(p[0]) && isNum(p[1]))) {
      problems.error(`${where} (prism) needs "points": at least three [x, y] pairs going round the outline, e.g. [[0,0],[4,0],[4,3],[0,3]].`);
      return [];
    }
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    return [{ t: "prism", pts: pts.map((p) => [p[0], p[1]]), z, h: s.h, col: col ?? LOOKS.body, bb: [[Math.min(...xs), Math.min(...ys), z], [Math.max(...xs), Math.max(...ys), z + s.h]] }];
  }
  if (shape === "pipe") {
    const pts = s.points;
    if (!isNum(s.r) || !(s.r > 0)) problems.error(`${where} (pipe) needs "r" (radius) above 0.`);
    if (!Array.isArray(pts) || pts.length < 2 || !pts.every((p) => Array.isArray(p) && p.length === 3 && p.every(isNum))) {
      problems.error(`${where} (pipe) needs "points": at least two [x, y, z] points the pipe passes through, e.g. [[0,0,1],[5,0,1],[5,0,4]].`);
      return [];
    }
    if (!isNum(s.r) || !(s.r > 0)) return [];
    const out = [], c = col ?? LOOKS.metal, r = s.r;
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i], b = pts[i + 1];
      if (Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-9) continue;
      out.push({ t: "cone", a, b, r0: r, r1: r, col: c, bb: [a.map((v, k) => Math.min(v, b[k]) - r), a.map((v, k) => Math.max(v, b[k]) + r)] });
      if (i > 0) out.push({ t: "ball", c: a, r, col: c, joint: true, bb: [a.map((v) => v - r), a.map((v) => v + r)] });
    }
    return out;
  }
  if (shape === "stairs") {
    if (!need(["x", "y", "w", "d", "h"], ["w", "d", "h"])) return [];
    const n = Number.isInteger(s.steps) && s.steps > 0 ? Math.min(s.steps, 60) : 5;
    const up = String(s.up ?? "north").toLowerCase();
    if (!SIDES.includes(up)) {
      problems.error(`${where}.up must be the side the stairs climb towards: ${SIDES.join(", ")}. North is the back (small y), south is the front (large y), west is left, east is right.`);
      return [];
    }
    const out = [], c = col ?? LOOKS.body;
    for (let i = 0; i < n; i++) {
      const rise = (s.h * (i + 1)) / n;
      if (up === "north") out.push(boxPrim(s.x, s.y + s.d - (s.d * (i + 1)) / n, z, s.w, s.d / n, rise, c));
      else if (up === "south") out.push(boxPrim(s.x, s.y + (s.d * i) / n, z, s.w, s.d / n, rise, c));
      else if (up === "east") out.push(boxPrim(s.x + (s.w * i) / n, s.y, z, s.w / n, s.d, rise, c));
      else out.push(boxPrim(s.x + s.w - (s.w * (i + 1)) / n, s.y, z, s.w / n, s.d, rise, c));
    }
    return out;
  }
  // room: a floor plus low walls just inside its rectangle, with gaps for doors
  if (!need(["x", "y", "w", "d"], ["w", "d"])) return [];
  const t = isNum(s.wall) && s.wall >= 0 ? s.wall : defaults.wall;
  const h = isNum(s.h) && s.h > 0 ? s.h : defaults.wallHeight;
  const ft = isNum(s.floor) && s.floor > 0 ? s.floor : defaults.floor;
  const out = [boxPrim(s.x, s.y, z, s.w, s.d, ft, col ?? LOOKS.floor)];
  if (!(t > 0)) return out;
  if (t * 2 >= Math.min(s.w, s.d)) {
    problems.error(`${where} (room) is ${s.w} by ${s.d} but its walls are ${t} thick, so there is no room left inside. Make the room larger or set "wall" smaller.`);
    return out;
  }
  const open = new Set((Array.isArray(s.open) ? s.open : s.open ? [s.open] : []).map((v) => String(v).toLowerCase()));
  for (const side of open) if (!SIDES.includes(side)) problems.error(`${where}.open has "${side}". Sides are: ${SIDES.join(", ")}.`);
  const doors = Array.isArray(s.doors) ? s.doors : s.doors ? [s.doors] : [];
  for (const side of SIDES) {
    if (open.has(side)) continue;
    const along = side === "north" || side === "south" ? s.w : s.d;
    const gaps = [];
    doors.forEach((door, index) => {
      if (!isObj(door) || String(door.side).toLowerCase() !== side) {
        if (side === "north" && (!isObj(door) || !SIDES.includes(String(door.side).toLowerCase()))) problems.error(`${where}.doors[${index}] needs "side" (${SIDES.join(", ")}), "at" (distance along that wall) and "w" (door width). Example: {"side":"south","at":2,"w":3}`);
        return;
      }
      const at = isNum(door.at) ? door.at : (along - (isNum(door.w) ? door.w : 3)) / 2, w = isNum(door.w) && door.w > 0 ? door.w : 3;
      if (at < 0 || at + w > along) problems.warn(`${where}.doors[${index}] runs from ${at} to ${at + w} but the ${side} wall is only ${along} long. It was clipped.`);
      gaps.push([Math.max(t, at), Math.min(along - t, at + w)]);
    });
    gaps.sort((a, b) => a[0] - b[0]);
    // north and south walls run the full width; east and west fit between them
    let from = side === "north" || side === "south" ? 0 : t;
    const end = side === "north" || side === "south" ? along : along - t;
    const runs = [];
    for (const [g0, g1] of gaps) {
      if (g1 <= g0) continue;
      if (g0 > from) runs.push([from, g0]);
      from = Math.max(from, g1);
    }
    if (end > from) runs.push([from, end]);
    const wc = LOOKS.wall;
    for (const [r0, r1] of runs) {
      if (r1 - r0 < 1e-9) continue;
      if (side === "north") out.push(boxPrim(s.x + r0, s.y, z + ft, r1 - r0, t, h, wc));
      else if (side === "south") out.push(boxPrim(s.x + r0, s.y + s.d - t, z + ft, r1 - r0, t, h, wc));
      else if (side === "west") out.push(boxPrim(s.x, s.y + r0, z + ft, t, r1 - r0, h, wc));
      else out.push(boxPrim(s.x + s.w - t, s.y + r0, z + ft, t, r1 - r0, h, wc));
    }
  }
  return out;
}

const slug = (text) => String(text).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
const round2 = (n) => +n.toFixed(2);

export function normalize(input) {
  const errors = [], warnings = [];
  const problems = { error: (m) => errors.push(m), warn: (m) => warnings.push(m) };
  const done = (figure = null) => ({ ok: errors.length === 0, errors, warnings, figure: errors.length ? null : figure });
  if (!isObj(input)) {
    problems.error(`The file must be one JSON object: {"title": "...", "units": "...", "parts": [ ... ]}.`);
    return done();
  }
  const known = ["title", "subtitle", "units", "source", "parts", "steps", "flows", "view", "defaults", "$schema", "notes"];
  for (const key of Object.keys(input)) if (!known.includes(key)) problems.warn(`Top-level key "${key}" is not used${nearest(key, known) ? `, did you mean "${nearest(key, known)}"?` : "."}`);
  if (typeof input.title !== "string" || !input.title.trim()) problems.error(`"title" is missing. Add a short title, e.g. "title": "Espresso machine".`);
  if (!Array.isArray(input.parts) || !input.parts.length) {
    problems.error(`"parts" is missing or empty. Add a list of parts; each part has "id", "name", "role" and "solids".`);
    return done();
  }
  const units = typeof input.units === "string" ? input.units.trim() : "";
  if (!units) problems.warn(`"units" is missing. Say what one unit is, e.g. "units": "mm" or "units": "ft".`);

  // a first pass over the raw numbers gives the scene size, which sets sensible wall and floor defaults
  let span = 0;
  for (const part of input.parts) for (const solid of (isObj(part) && Array.isArray(part.solids) ? part.solids : [])) if (isObj(solid)) for (const key of ["w", "d", "h", "width", "depth", "height", "r", "radius"]) if (isNum(solid[key])) span = Math.max(span, solid[key]);
  const d = isObj(input.defaults) ? input.defaults : {};
  const defaults = { wall: isNum(d.wall) ? d.wall : round2(span * 0.014) || 0.3, wallHeight: isNum(d.wallHeight) ? d.wallHeight : round2(span * 0.1) || 2.5, floor: isNum(d.floor) ? d.floor : round2(span * 0.01) || 0.2 };

  const ids = new Set(), parts = [];
  input.parts.forEach((raw, index) => {
    const where = `parts[${index}]`;
    if (!isObj(raw)) return problems.error(`${where} must be an object like {"id":"pump","name":"Pump","role":"...","solids":[...]}.`);
    const p = {};
    for (const [key, value] of Object.entries(raw)) p[PART_ALIAS[key] && raw[PART_ALIAS[key]] === undefined ? PART_ALIAS[key] : key] = value;
    for (const key of Object.keys(p)) if (!PART_KEYS.includes(key)) problems.warn(`${where} has a key "${key}" that is not used${nearest(key, PART_KEYS) ? `, did you mean "${nearest(key, PART_KEYS)}"?` : "."} Part keys: ${PART_KEYS.join(", ")}.`);
    const name = typeof p.name === "string" && p.name.trim() ? p.name.trim() : "";
    if (!name) problems.error(`${where} has no "name". Give the part the name people call it, e.g. "name": "Water tank".`);
    let id = typeof p.id === "string" && p.id.trim() ? p.id.trim() : slug(name);
    if (id !== slug(id)) {
      problems.warn(`${where}.id "${id}" was changed to "${slug(id)}" (ids use lowercase letters, digits and dashes).`);
      id = slug(id);
    }
    if (!id) id = `part-${index + 1}`;
    if (ids.has(id)) problems.error(`${where}.id "${id}" is used twice. Every part needs its own id.`);
    ids.add(id);
    if (typeof p.role !== "string" || !p.role.trim()) problems.warn(`${where} ("${name || id}") has no "role". Add one sentence saying what the part does.`);
    if (!Array.isArray(p.solids) || !p.solids.length) {
      problems.error(`${where} ("${name || id}") has no "solids". Add at least one, e.g. "solids": [{"shape":"box","x":0,"y":0,"z":0,"w":4,"d":3,"h":2}].`);
      return;
    }
    const prims = [];
    p.solids.forEach((solid, k) => {
      if (!isObj(solid)) return problems.error(`${where}.solids[${k}] must be an object like {"shape":"box","x":0,"y":0,"z":0,"w":4,"d":3,"h":2}.`);
      prims.push(...expand(solid, `${where}.solids[${k}]`, problems, defaults));
    });
    if (!prims.length) return;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const prim of prims) for (let i = 0; i < 3; i++) (lo[i] = Math.min(lo[i], prim.bb[0][i])), (hi[i] = Math.max(hi[i], prim.bb[1][i]));
    let anchor = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, hi[2]];
    if (isObj(p.labelAt) && ["x", "y", "z"].every((key) => isNum(p.labelAt[key]))) anchor = [p.labelAt.x, p.labelAt.y, p.labelAt.z];
    else if (p.labelAt !== undefined) problems.warn(`${where}.labelAt must be {"x":..,"y":..,"z":..}. Using the top centre of the part instead.`);
    let size = typeof p.size === "string" ? p.size.trim() : "";
    if (size.toLowerCase() === "auto") size = `${round2(hi[0] - lo[0])} × ${round2(hi[1] - lo[1])} × ${round2(hi[2] - lo[2])}${units ? " " + units : ""}`;
    parts.push({ id, name: name || id, size, role: typeof p.role === "string" ? p.role.trim() : "", aliases: (Array.isArray(p.aliases) ? p.aliases : []).filter((a) => typeof a === "string"), ghost: p.ghost === true, prims, bb: [lo, hi], anchor });
  });
  if (errors.length) return done();
  if (parts.length < 2) problems.warn(`There is only one part. A figure is easier to read with every real part listed separately.`);
  if (parts.length > 60) problems.warn(`There are ${parts.length} parts. Labels get crowded above about 40; group small parts together.`);

  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const part of parts) for (let i = 0; i < 3; i++) (lo[i] = Math.min(lo[i], part.bb[0][i])), (hi[i] = Math.max(hi[i], part.bb[1][i]));

  const pointOf = (ref, where) => {
    if (typeof ref === "string") {
      const part = parts.find((q) => q.id === ref || q.id === slug(ref));
      if (!part) problems.error(`${where} names "${ref}", which is not a part id. Ids: ${parts.map((q) => q.id).join(", ")}.`);
      return part ? { part: part.id } : null;
    }
    if (Array.isArray(ref) && ref.length === 3 && ref.every(isNum)) return { at: ref };
    problems.error(`${where} must be a part id or an [x, y, z] point.`);
    return null;
  };
  const flows = [];
  (Array.isArray(input.flows) ? input.flows : []).forEach((raw, index) => {
    const where = `flows[${index}]`;
    if (!isObj(raw)) return problems.error(`${where} must be an object like {"id":"water","name":"Water","path":["tank","pump","boiler"]}.`);
    const id = slug(raw.id ?? raw.name ?? `flow-${index + 1}`);
    if (!Array.isArray(raw.path) || raw.path.length < 2) return problems.error(`${where} ("${id}") needs "path": at least two part ids or [x, y, z] points, in the order things move.`);
    const path = raw.path.map((ref, k) => pointOf(ref, `${where}.path[${k}]`)).filter(Boolean);
    const col = colourOf({ color: raw.color }, where, problems);
    flows.push({ id, name: typeof raw.name === "string" ? raw.name : id, path, always: raw.always === true, color: col ? "#" + col.map((c) => Math.round(c * 255).toString(16).padStart(2, "0")).join("") : "" });
  });
  const steps = [];
  (Array.isArray(input.steps) ? input.steps : []).forEach((raw, index) => {
    const where = `steps[${index}]`;
    if (!isObj(raw)) return problems.error(`${where} must be an object like {"title":"Fill","text":"Water enters the tank.","parts":["tank"]}.`);
    if (typeof raw.title !== "string" || !raw.title.trim()) problems.error(`${where} has no "title".`);
    const list = (value) => (Array.isArray(value) ? value : value === undefined ? [] : [value]);
    const stepParts = [...list(raw.parts), ...list(raw.part)].map((ref) => {
      const part = parts.find((q) => q.id === ref || q.id === slug(String(ref)));
      if (!part) problems.error(`${where}.parts names "${ref}", which is not a part id. Ids: ${parts.map((q) => q.id).join(", ")}.`);
      return part?.id;
    }).filter(Boolean);
    const stepFlows = [...list(raw.flows), ...list(raw.flow)].map((ref) => {
      const flow = flows.find((f) => f.id === slug(String(ref)));
      if (!flow) problems.error(`${where}.flows names "${ref}", which is not a flow id. Flow ids: ${flows.map((f) => f.id).join(", ") || "(none defined)"}.`);
      return flow?.id;
    }).filter(Boolean);
    let view = null;
    if (typeof raw.view === "string") {
      if (PRESETS.includes(raw.view.toLowerCase())) view = raw.view.toLowerCase();
      else problems.error(`${where}.view "${raw.view}" is not a view. Use one of ${PRESETS.join(", ")} or {"rotate":30,"tilt":40,"zoom":1.5}.`);
    } else if (isObj(raw.view)) view = { rotate: isNum(raw.view.rotate) ? raw.view.rotate : null, tilt: isNum(raw.view.tilt) ? raw.view.tilt : null, zoom: isNum(raw.view.zoom) && raw.view.zoom > 0 ? raw.view.zoom : null };
    steps.push({ title: String(raw.title ?? `Step ${index + 1}`).trim(), text: typeof raw.text === "string" ? raw.text.trim() : "", time: typeof raw.time === "string" || isNum(raw.time) ? String(raw.time) : "", parts: stepParts, flows: stepFlows, view });
  });
  let view = null;
  if (isObj(input.view)) view = { rotate: isNum(input.view.rotate) ? input.view.rotate : null, tilt: isNum(input.view.tilt) ? input.view.tilt : null };

  return done({
    title: input.title.trim(),
    subtitle: typeof input.subtitle === "string" ? input.subtitle.trim() : "",
    units,
    source: typeof input.source === "string" ? input.source.trim() : "",
    parts, steps, flows, view,
    bb: [lo, hi],
  });
}
