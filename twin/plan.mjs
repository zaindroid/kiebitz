// From a photo of a floor plan to a 3D model, in plain JavaScript:
//
//   1. the four corners of the plan in the photo (suggested by a vision model, corrected by hand)
//   2. the photo is warped so the plan is a flat rectangle            warp()
//   3. a vector model turns that picture into SVG                      vectorise()
//   4. the SVG is cleaned and its paths become polygons                cleanSvg(), svgPolygons()
//   5. the polygons that are rooms become prisms of a figure           planFigure()
//
// Everything except vectorise() is plain code without Node or browser APIs, so the page imports this
// same file for the warp. The SVG is never put into a page: only numbers are read out of it.
import { wallsFor, cleanOutline, checkDoorways } from "./walls.mjs";

/** Rooms of a figure: the parts people, pins and names are placed in. Walls, furniture and the base are not. */
export const isRoom = (part) => typeof part?.id === "string" && part.id.startsWith("room-");

// ---- 2. warp ----
/** Solves the 8 unknowns of the homography that maps the four `from` points onto the four `to` points. */
export function homography(from, to) {
  const A = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = from[i], [u, v] = to[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  for (let c = 0; c < 8; c++) { // Gauss-Jordan with pivoting
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-12) throw new Error("The four corners do not make a usable shape.");
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = 0; r < 8; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let k = c; k < 9; k++) A[r][k] -= f * A[c][k]; }
  }
  const h = A.map((row, i) => row[8] / row[i]);
  return (x, y) => { const w = h[6] * x + h[7] * y + 1; return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w]; };
}

/** The size the flattened plan should have: the longer of each pair of opposite edges, capped. */
export function flatSize(corners, max = 1400) {
  const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const [tl, tr, br, bl] = corners;
  let w = Math.max(d(tl, tr), d(bl, br)), h = Math.max(d(tl, bl), d(tr, br));
  const k = Math.min(1, max / Math.max(w, h));
  return [Math.max(8, Math.round(w * k)), Math.max(8, Math.round(h * k))];
}

/**
 * Pulls the quadrilateral `corners` (top-left, top-right, bottom-right, bottom-left, in pixels of the
 * source) out of an RGBA image into a flat rectangle. Bilinear sampling. Returns {data, width, height}.
 */
export function warp(src, corners, size = flatSize(corners)) {
  const [W, H] = size, out = new Uint8ClampedArray(W * H * 4);
  const map = homography([[0, 0], [W, 0], [W, H], [0, H]], corners); // for each pixel of the result: where it comes from
  const { data, width, height } = src;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const [sx, sy] = map(x + 0.5, y + 0.5), fx = sx - 0.5, fy = sy - 0.5, o = (y * W + x) * 4;
    const x0 = Math.floor(fx), y0 = Math.floor(fy), ax = fx - x0, ay = fy - y0;
    if (x0 < -1 || y0 < -1 || x0 >= width || y0 >= height) { out[o] = out[o + 1] = out[o + 2] = 255; out[o + 3] = 255; continue; }
    const at = (px, py, c) => data[(Math.min(height - 1, Math.max(0, py)) * width + Math.min(width - 1, Math.max(0, px))) * 4 + c];
    for (let c = 0; c < 3; c++) out[o + c] = (at(x0, y0, c) * (1 - ax) + at(x0 + 1, y0, c) * ax) * (1 - ay) + (at(x0, y0 + 1, c) * (1 - ax) + at(x0 + 1, y0 + 1, c) * ax) * ay;
    out[o + 3] = 255;
  }
  return { data: out, width: W, height: H };
}

// ---- 4. SVG in, polygons out ----
/** Takes scripts, event attributes, foreign objects and anything that loads or runs something out of an SVG. */
export function cleanSvg(svg) {
  let s = String(svg ?? "");
  const start = s.search(/<svg[\s>]/i), end = s.toLowerCase().lastIndexOf("</svg>");
  s = start >= 0 && end > start ? s.slice(start, end + 6) : "";
  // these go with everything inside them
  for (const tag of ["script", "foreignObject", "iframe", "object", "embed", "style"]) s = s.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, "gi"), "");
  // of these, and of any of the above left unclosed, only the tags go: a link around a path keeps its path
  for (const tag of ["script", "foreignObject", "iframe", "object", "embed", "style", "animate", "animateTransform", "set", "use", "image", "a"]) s = s.replace(new RegExp(`<\\/?${tag}\\b[^>]*>`, "gi"), "");
  return s.replace(/<!--[\s\S]*?-->/g, "").replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "").replace(/<\?[\s\S]*?\?>/g, "").replace(/<!DOCTYPE[^>]*>/gi, "")
    .replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s+(?:xlink:)?href\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(?:java|vb)script\s*:/gi, "");
}

const attr = (tag, name) => { const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i")); return m ? m[2] ?? m[3] : null; };
const num = (tag, name, fallback = 0) => { const v = parseFloat(attr(tag, name)); return Number.isFinite(v) ? v : fallback; };

/** One path "d" -> closed outlines, each a list of [x, y]. Curves are cut into short straight pieces. */
export function pathPolygons(d) {
  const tokens = String(d).match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) || [];
  const out = [];
  let i = 0, cmd = "", x = 0, y = 0, sx = 0, sy = 0, px = 0, py = 0, cur = null, last = "";
  const n = () => parseFloat(tokens[i++]);
  const more = () => i < tokens.length && !/^[a-zA-Z]$/.test(tokens[i]);
  const close = () => { if (cur && cur.length >= 3) out.push(cur); cur = null; };
  const curve = (pts) => { // a Bezier of any degree, sampled
    const steps = 10;
    for (let s = 1; s <= steps; s++) {
      let q = pts.map((p) => [...p]);
      const t = s / steps;
      while (q.length > 1) q = q.slice(1).map((p, k) => [q[k][0] + (p[0] - q[k][0]) * t, q[k][1] + (p[1] - q[k][1]) * t]);
      cur.push(q[0]);
    }
  };
  while (i < tokens.length) {
    if (/^[a-zA-Z]$/.test(tokens[i])) cmd = tokens[i++]; else if (!cmd) { i++; continue; }
    const rel = cmd === cmd.toLowerCase(), c = cmd.toUpperCase(), ox = rel ? x : 0, oy = rel ? y : 0;
    if (c === "Z") { close(); x = sx; y = sy; last = c; cmd = ""; continue; }
    if (!more()) { cmd = ""; continue; }
    if (c === "M") { close(); x = ox + n(); y = oy + n(); sx = x; sy = y; cur = [[x, y]]; cmd = rel ? "l" : "L"; last = "M"; continue; }
    if (!cur) cur = [[x, y]];
    if (c === "L") { x = ox + n(); y = oy + n(); cur.push([x, y]); }
    else if (c === "H") { x = ox + n(); cur.push([x, y]); }
    else if (c === "V") { y = oy + n(); cur.push([x, y]); }
    else if (c === "C") { const a = [ox + n(), oy + n()], b = [ox + n(), oy + n()], e = [ox + n(), oy + n()]; curve([[x, y], a, b, e]); [px, py] = b; [x, y] = e; }
    else if (c === "S") { const a = "CS".includes(last) ? [2 * x - px, 2 * y - py] : [x, y], b = [ox + n(), oy + n()], e = [ox + n(), oy + n()]; curve([[x, y], a, b, e]); [px, py] = b; [x, y] = e; }
    else if (c === "Q") { const a = [ox + n(), oy + n()], e = [ox + n(), oy + n()]; curve([[x, y], a, e]); [px, py] = a; [x, y] = e; }
    else if (c === "T") { const a = "QT".includes(last) ? [2 * x - px, 2 * y - py] : [x, y], e = [ox + n(), oy + n()]; curve([[x, y], a, e]); [px, py] = a; [x, y] = e; }
    else if (c === "A") { n(); n(); n(); n(); n(); x = ox + n(); y = oy + n(); cur.push([x, y]); } // an arc is taken as its chord
    else { i++; continue; }
    last = c;
  }
  close();
  return out.filter((poly) => poly.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1])));
}

export const area = (poly) => Math.abs(poly.reduce((sum, p, k) => { const q = poly[(k + 1) % poly.length]; return sum + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
const centre = (poly) => [poly.reduce((s, p) => s + p[0], 0) / poly.length, poly.reduce((s, p) => s + p[1], 0) / poly.length];
export function inside(point, poly) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > point[1] !== yj > point[1] && point[0] < ((xj - xi) * (point[1] - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}
/** Drops points that barely leave the line between their neighbours (Douglas-Peucker). */
export function simplify(poly, tolerance) {
  const ring = poly.length > 1 && Math.hypot(poly[0][0] - poly.at(-1)[0], poly[0][1] - poly.at(-1)[1]) < 1e-6 ? poly.slice(0, -1) : poly;
  if (ring.length < 5) return ring;
  // an outline is a closed ring: cut it at the point farthest from its start, and thin out both halves
  let half = 1, reach = -1;
  ring.forEach((p, k) => { const d = Math.hypot(p[0] - ring[0][0], p[1] - ring[0][1]); if (d > reach) { reach = d; half = k; } });
  const line = [...ring, ring[0]], keep = new Array(line.length).fill(false);
  keep[0] = keep[half] = keep[line.length - 1] = true;
  const stack = [[0, half], [half, line.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(), [ax, ay] = line[a], [bx, by] = line[b], len = Math.hypot(bx - ax, by - ay) || 1e-9;
    let far = -1, most = tolerance;
    for (let k = a + 1; k < b; k++) { const d = Math.abs((bx - ax) * (ay - line[k][1]) - (ax - line[k][0]) * (by - ay)) / len; if (d > most) { most = d; far = k; } }
    if (far > 0) { keep[far] = true; stack.push([a, far], [far, b]); }
  }
  return line.slice(0, -1).filter((_, k) => keep[k]);
}

/** Every closed outline in an SVG, in its own coordinates, with the size of the drawing. */
export function svgPolygons(svg) {
  const s = cleanSvg(svg), polys = [], dark = [];
  // a fill is dark when it is nearer to black than to white; a shape without a fill of its own is black in SVG
  const isDark = (tag) => {
    const fill = (attr(tag, "fill") || (attr(tag, "style") || "").match(/fill\s*:\s*([^;]+)/i)?.[1] || "#000").trim().toLowerCase();
    const hex = fill.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/), rgb = fill.match(/^rgb\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/);
    const c = hex ? (hex[1].length === 3 ? [...hex[1]].map((ch) => parseInt(ch + ch, 16)) : [0, 2, 4].map((k) => parseInt(hex[1].slice(k, k + 2), 16))) : rgb ? rgb.slice(1, 4).map(Number) : fill === "white" || fill === "none" ? [255, 255, 255] : [0, 0, 0];
    return 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2] < 128;
  };
  const add = (tag, list) => { for (const poly of list) { polys.push(poly); dark.push(isDark(tag)); } };
  for (const tag of s.match(/<path\b[^>]*>/gi) || []) add(tag, pathPolygons(attr(tag, "d") || ""));
  for (const tag of s.match(/<rect\b[^>]*>/gi) || []) { const x = num(tag, "x"), y = num(tag, "y"), w = num(tag, "width"), h = num(tag, "height"); if (w > 0 && h > 0) add(tag, [[[x, y], [x + w, y], [x + w, y + h], [x, y + h]]]); }
  for (const tag of s.match(/<poly(?:gon|line)\b[^>]*>/gi) || []) {
    const v = (attr(tag, "points") || "").match(/-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g)?.map(Number) || [], poly = [];
    for (let k = 0; k + 1 < v.length; k += 2) poly.push([v[k], v[k + 1]]);
    if (poly.length >= 3) add(tag, [poly]);
  }
  const root = s.match(/<svg\b[^>]*>/i)?.[0] || "", box = (attr(root, "viewBox") || "").trim().split(/[\s,]+/).map(Number);
  const xs = polys.flat().map((p) => p[0]), ys = polys.flat().map((p) => p[1]);
  const width = box.length === 4 && box[2] > 0 ? box[2] : num(root, "width") || Math.max(1, ...xs), height = box.length === 4 && box[3] > 0 ? box[3] : num(root, "height") || Math.max(1, ...ys);
  const ox = box.length === 4 ? box[0] : 0, oy = box.length === 4 ? box[1] : 0;
  return { width, height, polygons: polys.map((poly) => poly.map(([x, y]) => [x - ox, y - oy])), dark };
}

// ---- 5. rooms ----
/**
 * Which outlines are rooms. A traced plan is mostly wall: the rooms are the holes in it. So an outline
 * counts as a room when it is large enough, is not the frame around everything, and has no other room
 * inside it. Two outlines that trace the two edges of one line are kept once (the inner one).
 */
export function roomsOf({ width, height, polygons }, { minShare = 0.012, maxShare = 0.6, maxRooms = 24 } = {}) {
  const total = width * height, tol = Math.hypot(width, height) * 0.004;
  let list = polygons.map((poly) => simplify(poly, tol)).filter((poly) => poly.length >= 3).map((poly) => ({ poly, a: area(poly), c: centre(poly) }))
    .filter((r) => r.a >= total * minShare && r.a <= total * maxShare).sort((p, q) => p.a - q.a);
  const rooms = [];
  for (const r of list) { // from the smallest up: anything that swallows an accepted room is a wall or a frame, not a room
    if (rooms.some((k) => inside(k.c, r.poly))) continue;
    rooms.push(r);
  }
  return rooms.sort((p, q) => p.c[1] - q.c[1] || p.c[0] - q.c[0]).slice(0, maxRooms).map((r) => r.poly.slice(0, 80));
}

/**
 * Rooms from the walls. Used when the tracing drew the walls (dark shapes) rather than the rooms.
 * The walls are filled in on a grid, door openings in a wall are closed, and every space that is then
 * shut in on all sides is a room. The edge of the picture counts as wall: the plan was cut at its outer walls.
 */
export function roomsFromWalls({ width, height, polygons, dark = [] }, { cells = 320, doorShare = 0.14, minShare = 0.012, maxRooms = 24 } = {}) {
  const walls = polygons.filter((_, i) => dark[i]);
  if (!walls.length) return [];
  const W = cells, H = Math.max(8, Math.round(cells * height / width)), sx = width / W, sy = height / H;
  const wall = new Uint8Array(W * H);
  for (const poly of walls) {
    const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
    const x0 = Math.max(0, Math.floor(Math.min(...xs) / sx)), x1 = Math.min(W - 1, Math.ceil(Math.max(...xs) / sx)), y0 = Math.max(0, Math.floor(Math.min(...ys) / sy)), y1 = Math.min(H - 1, Math.ceil(Math.max(...ys) / sy));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (inside([(x + 0.5) * sx, (y + 0.5) * sy], poly)) wall[y * W + x] = 1;
  }
  return roomsFromGrid({ wall, W, H, sx, sy }, { gapMax: Math.round(W * doorShare), minShare, maxRooms, edgeIsWall: true });
}

/**
 * Rooms from a grid of wall cells (1 = wall), whatever the grid was made from: a traced plan or a 3D scan.
 * The doorways that were closed to find the rooms come back on the list as `openings`: rectangles
 * [x0, y0, x1, y1] in the units of the plan.
 * `sx` and `sy` are the size of one cell. With `edgeIsWall` the edge of the grid closes rooms off (a plan cut
 * at its outer walls); without it, a space that reaches the edge is the outside and is not a room (a scan).
 */
export function roomsFromGrid({ wall, W, H, sx, sy }, { gapMax = Math.round(W * 0.14), minShare = 0.012, maxRooms = 24, edgeIsWall = true } = {}) {
  // how thick a wall is, in cells: the usual length of the short runs of wall cells
  const runs = [];
  for (let y = 0; y < H; y += 3) { let n = 0; for (let x = 0; x <= W; x++) { if (x < W && wall[y * W + x]) n++; else { if (n) runs.push(n); n = 0; } } }
  runs.sort((a, b) => a - b);
  const thick = Math.max(2, runs[Math.floor(runs.length * 0.3)] || 3), reach = thick * 3;
  // close door openings: a gap in a wall, with the same wall running on for a while on both sides of it
  const closed = wall.slice(), doorway = new Uint8Array(W * H);
  const closeLine = (len, at) => {
    // a wall that stops just short of the edge of the picture runs on to the edge: the plan was cut at its outer walls
    const edge = edgeIsWall ? Math.round(len * 0.05) : 0;
    let lo = 0; while (lo < len && !at(lo)) lo++;
    if (lo > 0 && lo <= edge) { let end = lo; while (end + 1 < len && at(end + 1)) end++; if (end - lo + 1 >= reach) for (let k = 0; k < lo; k++) at(k, true); }
    let hi = len - 1; while (hi >= 0 && !at(hi)) hi--;
    if (hi >= 0 && hi < len - 1 && len - 1 - hi <= edge) { let start = hi; while (start > 0 && at(start - 1)) start--; if (hi - start + 1 >= reach) for (let k = hi + 1; k < len; k++) at(k, true); }
    let x = 0;
    while (x < len) {
      if (!at(x)) { x++; continue; }
      let end = x; while (end + 1 < len && at(end + 1)) end++;          // a run of wall from x to end
      let next = end + 1; while (next < len && !at(next)) next++;         // the gap after it
      if (next < len && next - end - 1 <= thick) for (let k = end + 1; k < next; k++) at(k, true); // a slit where two walls meet
      else if (next < len && next - end - 1 <= gapMax && end - x + 1 >= reach) {
        let far = next; while (far + 1 < len && at(far + 1)) far++;
        if (far - next + 1 >= reach) for (let k = end + 1; k < next; k++) at(k, true, true);
      }
      x = end + 1;
    }
  };
  for (let y = 0; y < H; y++) closeLine(W, (x, set, door) => (set ? ((closed[y * W + x] = 1), door && (doorway[y * W + x] = 1)) : wall[y * W + x]));
  for (let x = 0; x < W; x++) closeLine(H, (y, set, door) => (set ? ((closed[y * W + x] = 1), door && (doorway[y * W + x] = 1)) : wall[y * W + x]));
  // the doorways, each a patch of cells: its rectangle
  const openings = [], seenDoor = new Uint8Array(W * H);
  for (let s = 0; s < W * H; s++) {
    if (!doorway[s] || seenDoor[s]) continue;
    let x0 = W, y0 = H, x1 = -1, y1 = -1;
    const stack = [s];
    seenDoor[s] = 1;
    while (stack.length) {
      const c = stack.pop(), x = c % W, y = (c - x) / W;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy, n = ny * W + nx;
        if (nx >= 0 && ny >= 0 && nx < W && ny < H && doorway[n] && !seenDoor[n]) { seenDoor[n] = 1; stack.push(n); }
      }
    }
    if (Math.max(x1 - x0, y1 - y0) + 1 >= thick * 2) openings.push([x0 * sx, y0 * sy, (x1 + 1) * sx, (y1 + 1) * sy]);
  }
  // the spaces that are left
  const label = new Int32Array(W * H), rooms = [];
  for (let start = 0; start < W * H; start++) {
    if (closed[start] || label[start]) continue;
    const id = rooms.length + 1, stack = [start], cellsOf = [];
    label[start] = id;
    while (stack.length) {
      const c = stack.pop(), x = c % W, y = (c - x) / W;
      cellsOf.push(c);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const n = ny * W + nx;
        if (!closed[n] && !label[n]) { label[n] = id; stack.push(n); }
      }
    }
    rooms.push(cellsOf);
  }
  const out = [];
  rooms.forEach((cellsOf, index) => {
    if (cellsOf.length < W * H * minShare) return;
    if (!edgeIsWall && cellsOf.some((c) => { const x = c % W, y = (c - x) / W; return x === 0 || y === 0 || x === W - 1 || y === H - 1; })) return; // the outside
    // walk round the outside of the room along the edges of its cells
    const id = index + 1, isIn = (x, y) => x >= 0 && y >= 0 && x < W && y < H && label[y * W + x] === id, edges = new Map();
    for (const c of cellsOf) {
      const x = c % W, y = (c - x) / W;
      if (!isIn(x, y - 1)) edges.set(`${x},${y}`, [x + 1, y]);
      if (!isIn(x + 1, y)) edges.set(`${x + 1},${y}`, [x + 1, y + 1]);
      if (!isIn(x, y + 1)) edges.set(`${x + 1},${y + 1}`, [x, y + 1]);
      if (!isIn(x - 1, y)) edges.set(`${x},${y + 1}`, [x, y]);
    }
    let first = null;
    for (const c of cellsOf) { const x = c % W, y = (c - x) / W; if (!first || y < first[1] || (y === first[1] && x < first[0])) first = [x, y]; }
    const ring = [];
    let at = first;
    for (let guard = 0; guard < edges.size + 2; guard++) {
      ring.push([at[0] * sx, at[1] * sy]);
      const next = edges.get(`${at[0]},${at[1]}`);
      if (!next) break;
      at = next;
      if (at[0] === first[0] && at[1] === first[1]) break;
    }
    const poly = simplify(ring, Math.max(sx, sy) * 1.6);
    if (poly.length >= 3) out.push(poly);
  });
  const found = out.sort((p, q) => centre(p)[1] - centre(q)[1] || centre(p)[0] - centre(q)[0]).slice(0, maxRooms);
  found.openings = openings;
  return found;
}

/** Rooms, whichever way the plan was traced: from its walls when it has them, else from the room shapes. */
export function findRooms(traced) {
  const fromWalls = roomsFromWalls(traced);
  return fromWalls.length >= 2 ? fromWalls : roomsOf(traced);
}

const LOOKS = ["blue", "green", "yellow", "red", "metal", "light"];
// floors in quiet colours, so the walls read as the house; one per room in turn
const FLOORS = ["#d9e4f2", "#dcebdc", "#f1e7c9", "#efd9d3", "#e1e4ea", "#e9e5da"];
/**
 * Rooms -> a figure for build-twin.mjs: one low prism per room on a base slab. `widthMetres` is how wide
 * the plan is in reality; `labels` are names read off the plan, each with a point in the flat picture
 * ({name, x, y} with x and y from 0 to 1), and a room takes the name whose point lies inside it.
 */
export function planFigure({ width, height, rooms, widthMetres = 10, labels = [], names = [], title = "Floor plan", openings = rooms.openings || [], doors = [] }) {
  // `openings` are the doorways of the plan, [x0, y0, x1, y1] in its units: read off it, or the gaps of its traced walls
  if (!rooms.length) throw Object.assign(new Error("No rooms were found in this plan."), { status: 422, plain: true });
  const k = widthMetres / width, r2 = (v) => +(v * k).toFixed(2);
  // the doorways: those in the drawn walls, checked against the doors a vision model sees ({x, y} from 0 to 1)
  const checked = checkDoorways(openings.map((o) => o.map((v) => v * k)), doors.map((d) => ({ x: d.x * width * k, y: d.y * height * k })));
  const used = new Set();
  const parts = rooms.map((poly) => cleanOutline(poly, 0.3 / k)).map((poly, i) => { // 30 cm, in the units of the plan
    const label = labels.find((l) => !used.has(l) && inside([l.x * width, l.y * height], poly));
    if (label) used.add(label);
    const name = String(names[i] || label?.name || `Room ${i + 1}`).replace(/[<>]/g, "").slice(0, 40), c = centre(poly);
    // the first solid is the floor: the rest of the app finds the room by it
    return { id: `room-${i + 1}`, name, size: `${(area(poly) * k * k).toFixed(1)} m2`, role: `${(area(poly) * k * k).toFixed(1)} m2`, labelAt: { x: r2(c[0]), y: r2(c[1]), z: 1.3 },
      solids: [{ shape: "prism", points: poly.map(([x, y]) => [r2(x), r2(y)]), z: 0.1, h: 0.04, color: FLOORS[i % FLOORS.length] }] };
  });
  // walls, doors and windows around the rooms, at German standard sizes
  const walls = wallsFor(parts.map((p) => ({ id: p.id, name: p.name, points: p.solids[0].points })), { openings: checked.openings });
  for (const p of parts) p.solids.push(...walls.byRoom[p.id]);
  parts.unshift({ id: "base", name: "Plan", role: "The outline of the plan.", ghost: true, solids: [{ shape: "box", x: 0, y: 0, z: 0, w: r2(width), d: r2(height), h: 0.1, look: "base" }] });
  return { title, units: "m", parts, view: { rotate: -35, tilt: 50 }, doorways: { ...checked.counts, inWalls: walls.openings } };
}

/**
 * Rooms whose corners were marked one by one on the floor, in metres (walking them with the camera):
 * [{name, points: [[x, y], ...]}] -> a figure. The rooms are moved so the plan starts at its own corner.
 */
export function tracedFigure(rooms, { title = "Traced plan", margin = 0.5 } = {}) {
  const fail = (message) => Object.assign(new Error(message), { status: 400, plain: true });
  const list = (Array.isArray(rooms) ? rooms : []).slice(0, 30).map((r) => ({ name: typeof r?.name === "string" ? r.name.trim() : "", points: Array.isArray(r?.points) ? r.points.slice(0, 60) : [] }))
    .filter((r) => r.points.length >= 3 && r.points.every((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])));
  if (!list.length) throw fail("A traced plan needs at least one room with three corners.");
  const xs = list.flatMap((r) => r.points.map((p) => p[0])), ys = list.flatMap((r) => r.points.map((p) => p[1]));
  const x0 = Math.min(...xs) - margin, y0 = Math.min(...ys) - margin, width = Math.max(...xs) - x0 + margin, height = Math.max(...ys) - y0 + margin;
  if (width > 200 || height > 200) throw fail("The traced rooms are further apart than a house is wide.");
  const moved = list.map((r) => r.points.map(([x, y]) => [x - x0, y - y0])).filter((poly) => area(poly) >= 0.5);
  if (!moved.length) throw fail("The traced rooms are too small.");
  return planFigure({ width, height, rooms: moved, widthMetres: width, names: list.map((r) => r.name), title });
}

/** Where a point of the flat picture (0 to 1) lies in the figure, and in which room. */
export function placeOnPlan(figure, x, y) {
  const base = figure.parts.find((p) => p.id === "base").solids[0], at = [+(x * base.w).toFixed(2), +(y * base.d).toFixed(2)];
  const room = figure.parts.find((p) => isRoom(p) && inside(at, p.solids[0].points));
  return { x: at[0], y: at[1], room: room?.id || null };
}

// ---- 3. the vector model ----
/**
 * Picture in, SVG out, through an OpenAI-style /chat/completions endpoint. With a disk cache and retries,
 * like the other model clients. `fs`, `path` and `crypto` are passed in so this file stays loadable in a browser.
 */
export function createVectoriser({ baseUrl, apiKey, model = "espresso", cacheDir = ".cache/vector", fetchImpl = fetch, retries = 2, timeoutMs = 180000, node = null, onCall = null } = {}) {
  const stats = { requests: 0, cached: 0, ms: 0 };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function vectorise(dataUri, info = {}) {
    if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(dataUri)) throw new Error("The picture must be a JPEG, PNG or WebP data URI.");
    const body = JSON.stringify({ model, temperature: 0, messages: [{ role: "user", content: [
      { type: "text", text: "Trace this floor plan as one SVG. Draw the walls as filled black paths and nothing else: no text, no furniture, no dimensions. Use the picture's pixel size as the viewBox. Answer with the SVG only." },
      { type: "image_url", image_url: { url: dataUri } }] }] });
    const file = node && cacheDir ? node.join(cacheDir, node.hash(body) + ".svg") : null;
    if (file && node.exists(file)) { stats.cached++; onCall?.({ ...info, model, ms: 0, tokens: 0, cached: true }); return node.read(file); }
    if (!baseUrl || !apiKey) throw new Error("F13_BASE_URL and F13_API_KEY are not set, and this picture is not in the cache.");
    for (let attempt = 0; ; attempt++) {
      const t0 = Date.now();
      let res;
      try { res = await fetchImpl(baseUrl.replace(/\/$/, "") + "/chat/completions", { method: "POST", headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" }, body, signal: AbortSignal.timeout(timeoutMs) }); }
      catch (error) { if (attempt < retries) { await sleep(800 * 2 ** attempt); continue; } throw new Error(`The vector model did not answer (${error.name === "TimeoutError" ? "timed out" : "no connection"}).`); }
      const ms = Date.now() - t0;
      stats.ms += ms;
      if ((res.status === 429 || res.status >= 500) && attempt < retries) { await sleep(800 * 2 ** attempt); continue; }
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`Vector model ${res.status}: ${String(json.error?.message || json.error || "").slice(0, 200)}`);
      const content = json.choices?.[0]?.message?.content, text = typeof content === "string" ? content : Array.isArray(content) ? content.map((c) => c.text || "").join("") : "";
      const svg = cleanSvg(text);
      if (!svg) throw new Error("The vector model did not return an SVG.");
      stats.requests++;
      onCall?.({ ...info, model, ms, tokens: json.usage?.prompt_tokens || 0, cached: false });
      if (file) node.write(cacheDir, file, svg);
      return svg;
    }
  }
  return { vectorise, stats };
}

