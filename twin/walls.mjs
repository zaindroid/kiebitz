// Walls, doors and windows for a plan whose rooms are known as outlines in metres.
// A plan photo, a scan and a walked plan all give rooms as the floor inside the walls; this file puts the
// walls around them at the usual German sizes: 2.50 m from floor to ceiling, outer walls 30 cm, inner
// walls 11.5 cm, doors 88.5 x 201 cm (DIN 18101), windows from 90 cm to 2.10 m.
// Doors and windows are not read from the plan: a door is placed between neighbouring rooms so every room
// can be reached from the entrance, a front door on an outer wall of the entrance, and windows on the
// longer stretches of outer wall.

export const SIZES = { height: 2.5, outer: 0.3, inner: 0.115, door: 0.885, doorTop: 2.01, frontDoor: 1.01, window: 1.26, sill: 0.9, windowTop: 2.1, near: 0.6, minShared: 0.3 };
const COLOURS = { outer: "#e6e1d8", inner: "#f4f2ee", glass: "#b9d7ea" };
const r2 = (v) => +v.toFixed(3);

/**
 * A room outline as a builder would draw it. A plan photo leaves door swings and text in the traced outline;
 * a room that nearly fills its rectangle (80 % or more) becomes that rectangle, any other keeps its shape
 * without the corners that turn by less than 15 degrees or sit on edges shorter than `shortEdge` (30 cm in metres).
 */
export function cleanOutline(points, shortEdge = 0.3) {
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  let twice = 0;
  for (let i = 0; i < points.length; i++) { const [a, b] = points[i], [c, d] = points[(i + 1) % points.length]; twice += a * d - c * b; }
  const box = (x1 - x0) * (y1 - y0);
  if (box > 0 && Math.abs(twice) / 2 / box >= 0.8) return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  let pts = points.slice();
  for (let changed = true; changed && pts.length > 3;) {
    changed = false;
    for (let i = 0; i < pts.length && pts.length > 3; i++) {
      const a = pts[(i + pts.length - 1) % pts.length], b = pts[i], c = pts[(i + 1) % pts.length];
      const u = [b[0] - a[0], b[1] - a[1]], v = [c[0] - b[0], c[1] - b[1]], lu = Math.hypot(...u), lv = Math.hypot(...v);
      const bend = lu && lv ? Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1]) / (lu * lv)))) : 0;
      if (lu < shortEdge || lv < shortEdge || bend < 15 * Math.PI / 180) { pts.splice(i, 1); changed = true; }
    }
  }
  return pts;
}

/** The edges of an outline, each with its direction, length and the side the room is on. */
function edgesOf(points, room) {
  let twice = 0;
  for (let i = 0; i < points.length; i++) { const [x0, y0] = points[i], [x1, y1] = points[(i + 1) % points.length]; twice += x0 * y1 - x1 * y0; }
  const turn = twice >= 0 ? 1 : -1; // which side of each edge is inside
  const out = [];
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length], dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
    if (len < 0.2) continue;
    const u = [dx / len, dy / len], inward = [-u[1] * turn, u[0] * turn];
    out.push({ room, a, b, u, len, inward, side: turn, covered: [] });
  }
  return out;
}

/** Where along edge e (0..len) a point lies, and how far off the edge's line it is. */
const along = (e, p) => (p[0] - e.a[0]) * e.u[0] + (p[1] - e.a[1]) * e.u[1];
const off = (e, p) => (p[0] - e.a[0]) * -e.u[1] + (p[1] - e.a[1]) * e.u[0];

/** The parts of [0, len] not covered by the given intervals. */
function uncovered(len, covered) {
  const sorted = covered.slice().sort((x, y) => x[0] - y[0]), out = [];
  let from = 0;
  for (const [s, t] of sorted) { if (s > from) out.push([from, s]); from = Math.max(from, t); }
  if (len > from) out.push([from, len]);
  return out.filter(([s, t]) => t - s > 0.05);
}

/**
 * One straight wall from point p (along direction u) of length len, centred on that line, thickness t,
 * with openings [{at, w, kind: "door" | "window"}] measured from p. Returns solids for figure-kit.
 */
function wallSolids(p, u, len, t, openings, colour, z0) {
  const n = [-u[1], u[0]], out = [];
  const quad = (s0, s1, thick, shift = 0) => {
    const c0 = [p[0] + u[0] * s0 + n[0] * shift, p[1] + u[1] * s0 + n[1] * shift], c1 = [p[0] + u[0] * s1 + n[0] * shift, p[1] + u[1] * s1 + n[1] * shift], h = thick / 2;
    return [[c0[0] - n[0] * h, c0[1] - n[1] * h], [c1[0] - n[0] * h, c1[1] - n[1] * h], [c1[0] + n[0] * h, c1[1] + n[1] * h], [c0[0] + n[0] * h, c0[1] + n[1] * h]].map(([x, y]) => [r2(x), r2(y)]);
  };
  const piece = (s0, s1, zA, zB, thick = t, color = colour) => { if (s1 - s0 > 0.01 && zB - zA > 0.01) out.push({ shape: "prism", points: quad(s0, s1, thick), z: r2(z0 + zA), h: r2(zB - zA), color }); };
  let from = 0;
  for (const o of openings.slice().sort((x, y) => x.at - y.at)) {
    const s0 = Math.max(from, o.at), s1 = Math.min(len, o.at + o.w);
    if (s1 - s0 < 0.3) continue;
    piece(from, s0, 0, SIZES.height);
    if (o.kind === "window") {
      piece(s0, s1, 0, SIZES.sill);
      piece(s0, s1, SIZES.windowTop, SIZES.height);
      piece(s0, s1, SIZES.sill, SIZES.windowTop, Math.min(0.03, t / 3), COLOURS.glass);
    } else piece(s0, s1, o.top, SIZES.height);
    from = s1;
  }
  piece(from, len, 0, SIZES.height);
  return out;
}

/**
 * Walls for rooms [{id, name, points}] in metres. Returns {byRoom: {roomId: [solids]}, doors, windows}.
 * Two rooms whose edges run side by side within 60 cm share one inner wall, set in the gap between them.
 */
export function wallsFor(rooms, { z0 = 0.1 } = {}) {
  const edges = rooms.flatMap((r) => edgesOf(r.points, r.id));
  const shared = []; // {e, f, s0, s1} on edge e, with f the other room's edge
  for (let i = 0; i < edges.length; i++) for (let j = i + 1; j < edges.length; j++) {
    const e = edges[i], f = edges[j];
    if (e.room === f.room || Math.abs(e.u[0] * f.u[0] + e.u[1] * f.u[1]) < 0.98) continue; // other room, and parallel
    const gap = off(e, f.a), gapB = off(e, f.b);
    if (Math.abs(gap) > SIZES.near || Math.abs(gapB) > SIZES.near || Math.sign(gap + gapB) === e.side) continue; // f must lie just outside e, not inside it
    const t0 = along(e, f.a), t1 = along(e, f.b), s0 = Math.max(0, Math.min(t0, t1)), s1 = Math.min(e.len, Math.max(t0, t1));
    if (s1 - s0 < SIZES.minShared) continue;
    const g0 = along(f, [e.a[0] + e.u[0] * s0, e.a[1] + e.u[1] * s0]), g1 = along(f, [e.a[0] + e.u[0] * s1, e.a[1] + e.u[1] * s1]);
    e.covered.push([s0, s1]); f.covered.push([Math.min(g0, g1), Math.max(g0, g1)]);
    shared.push({ e, f, s0, s1, gap: Math.abs((gap + gapB) / 2) });
  }

  // doors: from the entrance, one door into each room it is not yet joined to, on their longest shared wall
  const byPair = new Map();
  for (const w of shared) { const key = [w.e.room, w.f.room].sort().join("|"); if (!byPair.has(key) || byPair.get(key).s1 - byPair.get(key).s0 < w.s1 - w.s0) byPair.set(key, w); }
  const neighbours = (id) => [...byPair.keys()].filter((k) => k.split("|").includes(id)).length;
  const start = rooms.find((r) => /hall|corridor|entrance|flur|diele|eingang/i.test(r.name || "")) || rooms.slice().sort((a, b) => neighbours(b.id) - neighbours(a.id))[0];
  const reached = new Set([start?.id]), doorWalls = new Set();
  for (let grew = true; grew;) {
    grew = false;
    for (const [key, w] of [...byPair].sort((x, y) => (y[1].s1 - y[1].s0) - (x[1].s1 - x[1].s0))) {
      const [a, b] = key.split("|");
      if (reached.has(a) === reached.has(b) || w.s1 - w.s0 < SIZES.door + 0.2) continue;
      reached.add(a); reached.add(b); doorWalls.add(w); grew = true;
    }
  }

  const byRoom = Object.fromEntries(rooms.map((r) => [r.id, []])), counts = { doors: 0, windows: 0 };
  for (const w of shared) {
    const { e, s0, s1 } = w, t = Math.min(0.3, Math.max(SIZES.inner, w.gap)), mid = (s0 + s1) / 2;
    const p = [e.a[0] + e.u[0] * s0 + e.inward[0] * -(w.gap / 2), e.a[1] + e.u[1] * s0 + e.inward[1] * -(w.gap / 2)];
    const openings = doorWalls.has(w) ? [{ at: mid - s0 - SIZES.door / 2, w: SIZES.door, kind: "door", top: SIZES.doorTop }] : [];
    counts.doors += openings.length;
    byRoom[e.room].push(...wallSolids(p, e.u, s1 - s0, t, openings, COLOURS.inner, z0));
  }

  // outer walls: what no neighbour covers, just outside the room
  let front = false;
  const outer = edges.flatMap((e) => uncovered(e.len, e.covered).map(([s0, s1]) => ({ e, s0, s1 }))).sort((x, y) => (y.s1 - y.s0) - (x.s1 - x.s0));
  for (const { e, s0, s1 } of outer) {
    const t = SIZES.outer, reach = t, len = s1 - s0, room = rooms.find((r) => r.id === e.room), openings = [];
    const p = [e.a[0] + e.u[0] * (s0 - reach) - e.inward[0] * t / 2, e.a[1] + e.u[1] * (s0 - reach) - e.inward[1] * t / 2];
    if (!front && e.room === start?.id && len >= SIZES.frontDoor + 0.4) { openings.push({ at: reach + (len - SIZES.frontDoor) / 2, w: SIZES.frontDoor, kind: "door", top: SIZES.doorTop }); front = true; counts.doors++; }
    else if (len >= 1.8 && !/stair|treppe/i.test(room?.name || "")) {
      const n = Math.max(1, Math.floor(len / 3)), step = len / n;
      for (let k = 0; k < n; k++) openings.push({ at: reach + step * k + (step - SIZES.window) / 2, w: SIZES.window, kind: "window" });
      counts.windows += n;
    }
    byRoom[e.room].push(...wallSolids(p, e.u, len + reach * 2, t, openings, COLOURS.outer, z0));
  }
  return { byRoom, ...counts };
}
