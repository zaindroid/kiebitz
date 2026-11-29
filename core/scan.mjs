// A 3D scan of the house (from a LiDAR phone or a photogrammetry app) -> a floor plan -> rooms.
//
// Scanner apps export a mesh or a point cloud as OBJ or PLY. The points at wall height are dropped onto
// a grid; cells with enough points are wall; and the rooms are found on that grid by the same code that
// reads a traced paper plan (roomsFromGrid in twin/plan.mjs). A scan is in metres, so the model is too.
import { roomsFromGrid, planFigure, area } from "../twin/plan.mjs";

const fail = (message, status = 400) => Object.assign(new Error(message), { status, plain: true });
export const SCAN_MAX = 80 * 1024 * 1024;
const MAX_POINTS = 4_000_000;

/** OBJ text -> {points: Float32Array of x,y,z, faces: Uint32Array of triangles}. */
function readObj(buf) {
  const points = [], faces = [];
  let start = 0;
  while (start < buf.length) {
    let end = buf.indexOf(10, start);
    if (end < 0) end = buf.length;
    const c0 = buf[start], c1 = buf[start + 1];
    if (c0 === 118 && (c1 === 32 || c1 === 9)) { // "v "
      const p = buf.toString("latin1", start + 2, end).trim().split(/\s+/);
      const x = +p[0], y = +p[1], z = +p[2];
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) { points.push(x, y, z); if (points.length / 3 > MAX_POINTS) throw fail("This scan has too many points."); }
    } else if (c0 === 102 && (c1 === 32 || c1 === 9) && faces.length < 3 * MAX_POINTS) { // "f a b c ..." with a/b/c forms
      const idx = buf.toString("latin1", start + 2, end).trim().split(/\s+/).map((t) => parseInt(t, 10));
      for (let k = 1; k + 1 < idx.length; k++) faces.push(idx[0], idx[k], idx[k + 1]); // a fan over the polygon
    }
    start = end + 1;
  }
  const n = points.length / 3;
  const fixed = faces.map((i) => (i < 0 ? n + i : i - 1));
  return { points: Float32Array.from(points), faces: Uint32Array.from(fixed.every((i) => i >= 0 && i < n) ? fixed : []) };
}

const PLY_SIZE = { char: 1, uchar: 1, int8: 1, uint8: 1, short: 2, ushort: 2, int16: 2, uint16: 2, int: 4, uint: 4, int32: 4, uint32: 4, float: 4, float32: 4, double: 8, float64: 8 };
/** PLY (ascii or binary little endian) -> {points, faces}. Only x, y, z and triangle faces are read. */
function readPly(buf) {
  const headEnd = buf.indexOf("end_header");
  if (headEnd < 0 || headEnd > 20000) throw fail("This PLY file has no header.");
  const bodyAt = buf.indexOf(10, headEnd) + 1, lines = buf.toString("latin1", 0, headEnd).split(/\r?\n/).map((l) => l.trim().split(/\s+/));
  const format = lines.find((l) => l[0] === "format")?.[1];
  const elements = [];
  for (const l of lines) {
    if (l[0] === "element") elements.push({ name: l[1], count: +l[2], props: [] });
    else if (l[0] === "property" && elements.length) elements.at(-1).props.push(l[1] === "list" ? { list: true, countType: l[2], type: l[3], name: l[4] } : { type: l[1], name: l[2] });
  }
  const vertex = elements.find((e) => e.name === "vertex"), face = elements.find((e) => e.name === "face");
  if (!vertex || !["x", "y", "z"].every((k) => vertex.props.some((p) => p.name === k))) throw fail("This PLY file has no points with x, y and z.");
  if (vertex.count > MAX_POINTS) throw fail("This scan has too many points.");
  const points = new Float32Array(vertex.count * 3), faces = [];
  if (format === "ascii") {
    const rows = buf.toString("latin1", bodyAt).split(/\r?\n/);
    let row = 0;
    for (const element of elements) {
      for (let i = 0; i < element.count; i++, row++) {
        const v = (rows[row] || "").trim().split(/\s+/).map(Number);
        if (element === vertex) element.props.forEach((p, k) => { const at = ["x", "y", "z"].indexOf(p.name); if (at >= 0) points[i * 3 + at] = v[k]; });
        else if (element === face && v[0] >= 3) for (let k = 2; k < v[0]; k++) faces.push(v[1], v[k], v[k + 1]);
      }
    }
  } else if (format === "binary_little_endian") {
    const read = (type, at) => (type === "float" || type === "float32" ? buf.readFloatLE(at) : type === "double" || type === "float64" ? buf.readDoubleLE(at)
      : type === "uchar" || type === "uint8" ? buf.readUInt8(at) : type === "char" || type === "int8" ? buf.readInt8(at) : type === "ushort" || type === "uint16" ? buf.readUInt16LE(at)
      : type === "short" || type === "int16" ? buf.readInt16LE(at) : type === "uint" || type === "uint32" ? buf.readUInt32LE(at) : buf.readInt32LE(at));
    let at = bodyAt;
    for (const element of elements) {
      for (let i = 0; i < element.count; i++) {
        for (const p of element.props) {
          if (p.list) {
            if (at + PLY_SIZE[p.countType] > buf.length) throw fail("This PLY file is cut short.");
            const n = read(p.countType, at); at += PLY_SIZE[p.countType];
            if (n > 64 || at + n * PLY_SIZE[p.type] > buf.length) throw fail("This PLY file is cut short.");
            const idx = []; for (let k = 0; k < n; k++) { idx.push(read(p.type, at)); at += PLY_SIZE[p.type]; }
            if (element === face) for (let k = 1; k + 1 < n; k++) faces.push(idx[0], idx[k], idx[k + 1]);
          } else {
            const size = PLY_SIZE[p.type];
            if (!size || at + size > buf.length) throw fail("This PLY file is cut short.");
            if (element === vertex) { const k = ["x", "y", "z"].indexOf(p.name); if (k >= 0) points[i * 3 + k] = read(p.type, at); }
            at += size;
          }
        }
      }
    }
  } else throw fail("Only ascii and binary little endian PLY files are read.");
  const ok = faces.every((i) => i >= 0 && i < vertex.count);
  return { points, faces: Uint32Array.from(ok ? faces : []) };
}

/** The bytes of a scan file -> {points, faces, kind}. The kind is read from the bytes, not from a file name. */
export function readScan(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) throw fail("The scan file is empty.");
  if (buf.length > SCAN_MAX) throw fail("The scan file is too large. The limit is 80 MB.", 413);
  const head = buf.toString("latin1", 0, 400);
  const scan = /^ply\r?\n/.test(head) ? { ...readPly(buf), kind: "ply" } : /(^|\n)\s*v\s+-?[\d.]/.test(buf.toString("latin1", 0, Math.min(buf.length, 20000))) ? { ...readObj(buf), kind: "obj" } : null;
  if (!scan) throw fail("Only OBJ and PLY scans are read.", 415);
  if (scan.points.length < 30) throw fail("This scan has too few points to find rooms in.");
  for (let i = 0; i < scan.points.length; i++) if (!Number.isFinite(scan.points[i])) throw fail("This scan has points that are not numbers.");
  return scan;
}

/**
 * Points and triangles -> a wall grid seen from above. `up` is the axis that points to the ceiling
 * ("y" or "z"); left out, it is taken to be the axis the house is smallest along. Points between
 * `band[0]` and `band[1]` metres above the floor count: above the furniture, below the door heads.
 */
export function wallGrid({ points, faces }, { up = null, cell = 0.05, band = [1.0, 1.9], maxCells = 420 } = {}) {
  const n = points.length / 3, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) { const v = points[i * 3 + k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
  const span = [0, 1, 2].map((k) => hi[k] - lo[k]);
  // a house is lower than it is wide, so the short axis is "up". z is never the short one for a y-up scan and the other way round.
  const U = up === "y" ? 1 : up === "z" ? 2 : up === "x" ? 0 : span[1] <= span[2] && span[1] <= span[0] ? 1 : span[2] <= span[0] ? 2 : 0;
  const [A, B] = U === 1 ? [0, 2] : U === 2 ? [0, 1] : [1, 2]; // the two axes of the floor
  // the floor is where most of the lowest points are: the 2nd percentile of heights
  const heights = Float32Array.from({ length: Math.min(n, 200000) }, (_, i) => points[Math.floor(i * n / Math.min(n, 200000)) * 3 + U]).sort();
  const floor = heights[Math.floor(heights.length * 0.02)];
  const width = span[A], depth = span[B];
  if (!(width > 0.5) || !(depth > 0.5)) throw fail("This scan is too small to be a house.");
  const size = Math.max(cell, Math.max(width, depth) / maxCells), W = Math.max(8, Math.ceil(width / size) + 2), H = Math.max(8, Math.ceil(depth / size) + 2);
  const hits = new Uint16Array(W * H);
  const drop = (a, b, h) => {
    if (h < floor + band[0] || h > floor + band[1]) return;
    const x = Math.floor((a - lo[A]) / size) + 1, y = Math.floor((b - lo[B]) / size) + 1;
    if (x >= 0 && y >= 0 && x < W && y < H && hits[y * W + x] < 65535) hits[y * W + x]++;
  };
  for (let i = 0; i < n; i++) drop(points[i * 3 + A], points[i * 3 + B], points[i * 3 + U]);
  // a mesh has few corners and large triangles: points are also taken across each triangle, one per cell or so
  for (let f = 0; f + 2 < faces.length; f += 3) {
    const p = [faces[f], faces[f + 1], faces[f + 2]].map((i) => [points[i * 3 + A], points[i * 3 + B], points[i * 3 + U]]);
    const edge = Math.max(Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]), Math.hypot(p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]));
    const steps = Math.min(400, Math.ceil(edge / (size * 0.7)));
    if (steps < 2) continue;
    for (let i = 0; i <= steps; i++) for (let j = 0; i + j <= steps; j++) {
      const u = i / steps, v = j / steps, w = 1 - u - v;
      drop(p[0][0] * w + p[1][0] * u + p[2][0] * v, p[0][1] * w + p[1][1] * u + p[2][1] * v, p[0][2] * w + p[1][2] * u + p[2][2] * v);
    }
  }
  // wall: a cell hit clearly more often than a stray point would
  let most = 0; for (const v of hits) if (v > most) most = v;
  const need = Math.max(1, Math.round(most * 0.04));
  const wall = new Uint8Array(W * H);
  for (let i = 0; i < hits.length; i++) if (hits[i] >= need) wall[i] = 1;
  return { wall, W, H, cell: size, width: W * size, depth: H * size, floor, upAxis: "xyz"[U], height: span[U] };
}

/** The bytes of a scan -> a figure for the 3D model, in metres, with what was found on the way. */
export function scanFigure(buf, { up = null, title = "Scan" } = {}) {
  const scan = readScan(buf), grid = wallGrid(scan, { up });
  // A wall is scanned from both of its sides, so the hollow between its two faces is shut in as well.
  // Such a strip is not a room: a room is at least 0.7 m across and 1.5 m2.
  const wide = (poly) => { const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]), w = Math.max(...xs) - Math.min(...xs), d = Math.max(...ys) - Math.min(...ys); return area(poly) / Math.max(w, d); };
  const all = roomsFromGrid({ wall: grid.wall, W: grid.W, H: grid.H, sx: grid.cell, sy: grid.cell }, { gapMax: Math.round(1.3 / grid.cell), minShare: 0.002, maxRooms: 60, edgeIsWall: false });
  const rooms = all.filter((poly) => area(poly) >= 1.5 && wide(poly) >= 0.7).slice(0, 24);
  if (!rooms.length) throw fail("No closed rooms were found in this scan. It needs the walls of at least one room all the way round.", 422);
  const figure = planFigure({ width: grid.width, height: grid.depth, rooms, openings: all.openings, widthMetres: grid.width, title });
  return { figure, info: { kind: scan.kind, points: scan.points.length / 3, triangles: scan.faces.length / 3, up: grid.upAxis, width: +grid.width.toFixed(2), depth: +grid.depth.toFixed(2), height: +grid.height.toFixed(2), cell: +grid.cell.toFixed(3), rooms: rooms.length } };
}
