// Low-level solids -> triangles and edge lines. Pure functions, shared by the page and the tests.
// Input points are in figure coordinates (x right, y back-to-front, z up). Output is in view coordinates
// (x right, y up, z towards the front), which is what the camera uses.
//
// Triangle vertex: x y z  nx ny nz  r g b  part   (10 numbers)
// Line vertex:     x y z  part                    (4 numbers)

const SEGMENTS = 28;
const V = (p) => [p[0], p[2], p[1]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

// a, b, c and their normals are figure-coordinate points; the winding is fixed here so callers need not care
function tri(out, a, b, c, na, nb, nc, col, part) {
  let A = V(a), B = V(b), C = V(c), NA = V(na), NB = V(nb), NC = V(nc);
  const face = cross(sub(B, A), sub(C, A));
  if (dot(face, [NA[0] + NB[0] + NC[0], NA[1] + NB[1] + NC[1], NA[2] + NB[2] + NC[2]]) < 0) [B, C, NB, NC] = [C, B, NC, NB];
  for (const [p, n] of [[A, NA], [B, NB], [C, NC]]) out.push(p[0], p[1], p[2], n[0], n[1], n[2], col[0], col[1], col[2], part);
}
const seg = (out, a, b, part) => { const A = V(a), B = V(b); out.push(A[0], A[1], A[2], part, B[0], B[1], B[2], part); };

const area2 = (p) => p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0);
const turn = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
function inside(p, a, b, c) {
  const d1 = turn(a, b, p), d2 = turn(b, c, p), d3 = turn(c, a, p);
  return d1 >= -1e-12 && d2 >= -1e-12 && d3 >= -1e-12; // a point on the edge blocks the ear too
}
// ear clipping, so outlines may be L-shaped or otherwise concave. Points must go counter-clockwise.
export function triangulate(p) {
  const idx = p.map((_, i) => i), out = [];
  let guard = 0;
  while (idx.length > 3 && guard++ < 20000) {
    let cut = false;
    for (let i = 0; i < idx.length; i++) {
      const a = idx[(i + idx.length - 1) % idx.length], b = idx[i], c = idx[(i + 1) % idx.length];
      if (turn(p[a], p[b], p[c]) <= 1e-12) continue;
      if (idx.some((j) => j !== a && j !== b && j !== c && inside(p[j], p[a], p[b], p[c]))) continue;
      out.push([a, b, c]);
      idx.splice(i, 1);
      cut = true;
      break;
    }
    if (!cut) {
      const flat = idx.findIndex((b, i) => Math.abs(turn(p[idx[(i + idx.length - 1) % idx.length]], p[b], p[idx[(i + 1) % idx.length]])) <= 1e-12);
      idx.splice(flat < 0 ? 0 : flat, 1);
    }
  }
  if (idx.length === 3) out.push(idx.slice());
  return out;
}

function prism(prim, part, tris, lines) {
  let pts = prim.pts.slice();
  if (area2(pts) < 0) pts.reverse();
  const n = pts.length, z0 = prim.z, z1 = prim.z + prim.h, up = [0, 0, 1];
  for (const [a, b, c] of triangulate(pts)) tri(tris, [pts[a][0], pts[a][1], z1], [pts[b][0], pts[b][1], z1], [pts[c][0], pts[c][1], z1], up, up, up, prim.col, part);
  // outward normal of each edge of a counter-clockwise outline
  const en = pts.map((a, i) => { const b = pts[(i + 1) % n], l = Math.hypot(b[1] - a[1], b[0] - a[0]) || 1; return [(b[1] - a[1]) / l, -(b[0] - a[0]) / l, 0]; });
  const soft = (i) => { const p = en[(i + n - 1) % n], c = en[i]; return p[0] * c[0] + p[1] * c[1] > 0.76; }; // corner under about 40 degrees: shade it smooth
  const blend = (i) => norm([en[(i + n - 1) % n][0] + en[i][0], en[(i + n - 1) % n][1] + en[i][1], 0]);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, a = pts[i], b = pts[j];
    const na = soft(i) ? blend(i) : en[i], nb = soft(j) ? blend(j) : en[i];
    tri(tris, [a[0], a[1], z0], [b[0], b[1], z0], [b[0], b[1], z1], na, nb, nb, prim.col, part);
    tri(tris, [a[0], a[1], z0], [b[0], b[1], z1], [a[0], a[1], z1], na, nb, na, prim.col, part);
    seg(lines, [a[0], a[1], z1], [b[0], b[1], z1], part);
    seg(lines, [a[0], a[1], z0], [b[0], b[1], z0], part);
    if (!soft(i)) seg(lines, [a[0], a[1], z0], [a[0], a[1], z1], part);
  }
}

function cone(prim, part, tris, lines) {
  const axis = norm(sub(prim.b, prim.a));
  const u = norm(cross(axis, Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0])), v = cross(axis, u);
  const ring = (centre, r, i) => { const t = (i / SEGMENTS) * 2 * Math.PI, c = Math.cos(t), s = Math.sin(t); return { p: [centre[0] + r * (u[0] * c + v[0] * s), centre[1] + r * (u[1] * c + v[1] * s), centre[2] + r * (u[2] * c + v[2] * s)], n: [u[0] * c + v[0] * s, u[1] * c + v[1] * s, u[2] * c + v[2] * s] }; };
  const back = [-axis[0], -axis[1], -axis[2]];
  for (let i = 0; i < SEGMENTS; i++) {
    const a0 = ring(prim.a, prim.r0, i), a1 = ring(prim.a, prim.r0, i + 1), b0 = ring(prim.b, prim.r1, i), b1 = ring(prim.b, prim.r1, i + 1);
    if (prim.r1 > 0) tri(tris, a0.p, a1.p, b1.p, a0.n, a1.n, b1.n, prim.col, part);
    if (prim.r0 > 0) tri(tris, a0.p, b1.p, b0.p, a0.n, b1.n, b0.n, prim.col, part);
    if (prim.r0 > 0) { tri(tris, prim.a, a0.p, a1.p, back, back, back, prim.col, part); seg(lines, a0.p, a1.p, part); }
    if (prim.r1 > 0) { tri(tris, prim.b, b0.p, b1.p, axis, axis, axis, prim.col, part); seg(lines, b0.p, b1.p, part); }
  }
}

function ball(prim, part, tris) {
  const rows = 12, cols = 20, at = (i, j) => { const lat = (i / rows - 0.5) * Math.PI, lon = (j / cols) * 2 * Math.PI; const n = [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)]; return { n, p: [prim.c[0] + prim.r * n[0], prim.c[1] + prim.r * n[1], prim.c[2] + prim.r * n[2]] }; };
  for (let i = 0; i < rows; i++)
    for (let j = 0; j < cols; j++) {
      const a = at(i, j), b = at(i, j + 1), c = at(i + 1, j + 1), d = at(i + 1, j);
      if (i > 0) tri(tris, a.p, b.p, c.p, a.n, b.n, c.n, prim.col, part);
      if (i < rows - 1) tri(tris, a.p, c.p, d.p, a.n, c.n, d.n, prim.col, part);
    }
}

// parts: [{ ghost, prims: [...] }]. Ghost parts go to their own list so the page can draw them see-through.
export function meshOf(parts) {
  const solid = [], ghost = [], line = [];
  parts.forEach((part, index) => {
    const tris = part.ghost ? ghost : solid;
    for (const prim of part.prims) {
      if (prim.t === "prism") prism(prim, index, tris, line);
      else if (prim.t === "cone") cone(prim, index, tris, line);
      else if (prim.t === "ball") ball(prim, index, tris);
    }
  });
  return { solid, ghost, line };
}

// nearest triangle hit by a ray, both in view coordinates. Returns { t, part } or null.
export function rayHit(tris, eye, dir) {
  let best = Infinity, part = -1;
  for (let i = 0; i < tris.length; i += 30) {
    const ax = tris[i], ay = tris[i + 1], az = tris[i + 2];
    const e1x = tris[i + 10] - ax, e1y = tris[i + 11] - ay, e1z = tris[i + 12] - az;
    const e2x = tris[i + 20] - ax, e2y = tris[i + 21] - ay, e2z = tris[i + 22] - az;
    const px = dir[1] * e2z - dir[2] * e2y, py = dir[2] * e2x - dir[0] * e2z, pz = dir[0] * e2y - dir[1] * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (det < 1e-12) continue; // back face or edge-on
    const tx = eye[0] - ax, ty = eye[1] - ay, tz = eye[2] - az;
    const uu = (tx * px + ty * py + tz * pz) / det;
    if (uu < 0 || uu > 1) continue;
    const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
    const vv = (dir[0] * qx + dir[1] * qy + dir[2] * qz) / det;
    if (vv < 0 || uu + vv > 1) continue;
    const t = (e2x * qx + e2y * qy + e2z * qz) / det;
    if (t > 1e-6 && t < best) (best = t), (part = tris[i + 9]);
  }
  return part < 0 ? null : { t: best, part };
}
