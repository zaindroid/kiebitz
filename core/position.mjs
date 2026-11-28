// Where the person is on the plan of a visit, live.
// A position comes from the phone (its AR tracking, its step counter and compass, or a tap on the map) and
// is passed on to every open page. It is kept in memory only: it is where someone is now, not a source of
// the checklist, and nothing in the checklist is ever filled from it.
import { inside } from "../twin/plan.mjs";

// what a phone may report itself; "conversation" and "photo" are only ever set by the server (see whereabouts.mjs)
export const SOURCES = ["tap", "sensors", "xr", "sample"];
export const NEAR_METRES = 1.5;
const base = (figure) => figure.parts.find((p) => p.id === "base").solids[0];

/** A point on the plan in metres -> {x, y, room, roomName, near}, kept inside the plan's outline. `near` are the hazards within 1.5 m. */
export function locate(figure, hazards, x, y, radius = NEAR_METRES) {
  const b = base(figure), px = +Math.min(b.w, Math.max(0, x)).toFixed(2), py = +Math.min(b.d, Math.max(0, y)).toFixed(2);
  const room = figure.parts.find((p) => p.id !== "base" && inside([px, py], p.solids[0].points));
  const near = (hazards || []).map((h) => ({ id: h.id, text: h.text, distance: +Math.hypot(px - h.x, py - h.y).toFixed(2) })).filter((h) => h.distance <= radius);
  return { x: px, y: py, room: room?.id || null, roomName: room?.name || null, near };
}

/** The plan as a flat drawing: its size in metres and each room's outline. For the 2D map. */
export function outlineOf(figure) {
  const b = base(figure);
  return { width: b.w, depth: b.d, rooms: figure.parts.filter((p) => p.id !== "base").map((p) => ({ id: p.id, name: p.name, size: p.role, points: p.solids[0].points, at: [p.labelAt.x, p.labelAt.y] })) };
}

/** The last position and a short trail per visit, and who wants to hear about new ones. */
export function createPositions({ trailMax = 240, now = () => Date.now() } = {}) {
  const visits = new Map();
  const of = (id) => { if (!visits.has(id)) visits.set(id, { last: null, trail: [], listeners: new Set() }); return visits.get(id); };
  return {
    set(id, position) {
      const v = of(id), full = { ...position, at: new Date(now()).toISOString() };
      const prev = v.trail.at(-1);
      if (!prev || Math.hypot(prev[0] - full.x, prev[1] - full.y) >= 0.15) { v.trail.push([full.x, full.y]); if (v.trail.length > trailMax) v.trail.shift(); }
      v.last = full;
      for (const listener of v.listeners) { try { listener(full); } catch { /* a closed connection */ } }
      return full;
    },
    clear(id) { const v = of(id); v.last = null; v.trail = []; for (const listener of v.listeners) { try { listener(null); } catch { /* closed */ } } },
    get: (id) => { const v = visits.get(id); return { last: v?.last || null, trail: v?.trail || [] }; },
    subscribe(id, listener) { const v = of(id); v.listeners.add(listener); return () => v.listeners.delete(listener); },
  };
}
