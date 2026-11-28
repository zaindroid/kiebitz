// The arithmetic of knowing where the phone is on the plan. Plain code, no sensors in here, so it is tested.
//
// The plan: x runs left to right, y from the back to the front, in metres. A heading is in degrees,
// clockwise, with 0 pointing to the back of the plan (the top of the map).

const RAD = Math.PI / 180;
export const turn = (deg) => ((deg % 360) + 360) % 360;
/** The heading when walking from a to b. */
export const headingBetween = (a, b) => turn(Math.atan2(b.x - a.x, -(b.y - a.y)) / RAD);
/** One step of `stride` metres in the direction of `heading`. */
export const advance = (at, heading, stride) => ({ x: at.x + Math.sin(heading * RAD) * stride, y: at.y - Math.cos(heading * RAD) * stride });

/** Is the point {x, y} inside the outline [[x, y], ...]? */
export function insideOutline(point, outline) {
  let hit = false;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const [xi, yi] = outline[i], [xj, yj] = outline[j];
    if (yi > point.y !== yj > point.y && point.x < ((xj - xi) * (point.y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}
/** The room of the plan a point is in, or null. `rooms` are [{id, points}]. */
export const roomAt = (rooms, point) => rooms.find((room) => insideOutline(point, room.points)) || null;
/**
 * One step, but never through a wall: a step that would leave the room the person is in is not taken.
 * Counting steps drifts, and a dot that walks through walls is worse than one that waits at the wall
 * until a line of the conversation or a photo says which room it is now.
 */
export function stepWithin(rooms, at, heading, stride) {
  const room = roomAt(rooms, at), next = advance(at, heading, stride);
  return !room || insideOutline(next, room.points) ? next : at;
}

/** Waypoints given as fractions of the plan -> the positions of someone walking them: [{x, y, heading_deg, t}]. */
export function walkSteps(waypoints, size, { speed = 0.9, hz = 4 } = {}) {
  const pts = waypoints.map((w) => ({ x: w.u * size.width, y: w.v * size.depth, pause: w.pause || 0 }));
  const out = [];
  let t = 0, heading = pts.length > 1 ? headingBetween(pts[0], pts[1]) : 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[i + 1];
    out.push({ x: +a.x.toFixed(2), y: +a.y.toFixed(2), heading_deg: +heading.toFixed(0), t: +t.toFixed(2) });
    for (let p = 1 / hz; p < a.pause; p += 1 / hz) out.push({ x: +a.x.toFixed(2), y: +a.y.toFixed(2), heading_deg: +heading.toFixed(0), t: +(t + p).toFixed(2) });
    t += a.pause;
    if (!b) break;
    heading = headingBetween(a, b);
    const length = Math.hypot(b.x - a.x, b.y - a.y), n = Math.max(1, Math.round(length / speed * hz));
    for (let k = 1; k < n; k++) out.push({ x: +(a.x + (b.x - a.x) * k / n).toFixed(2), y: +(a.y + (b.y - a.y) * k / n).toFixed(2), heading_deg: +heading.toFixed(0), t: +(t + k / hz).toFixed(2) });
    t += n / hz;
  }
  return out;
}

/**
 * Counts steps from the phone's accelerometer. Feed it the size of the acceleration (with gravity, in
 * m/s2) and the time in ms; it answers true each time a step is taken. A step is a bump above the
 * resting level, and two steps are at least `minGapMs` apart.
 */
export function createStepDetector({ rise = 1.1, minGapMs = 280 } = {}) {
  let rest = 9.81, last = -Infinity, above = false, peak = 0;
  return (size, t) => {
    rest += (size - rest) * 0.02;            // the slow average is gravity
    const bump = size - rest;
    if (!above && bump > rise && t - last >= minGapMs) { above = true; peak = bump; return false; }
    if (above) {
      if (bump > peak) peak = bump;
      if (bump < rise * 0.35) { above = false; last = t; return true; }   // the bump is over: one step
    }
    return false;
  };
}

/** The compass heading of the phone from a deviceorientation event, or null when it has none. */
export function compassOf(event, screenAngle = 0) {
  if (typeof event.webkitCompassHeading === "number" && !Number.isNaN(event.webkitCompassHeading)) return turn(event.webkitCompassHeading + screenAngle);
  if (event.absolute && typeof event.alpha === "number") return turn(360 - event.alpha + screenAngle);
  return null;
}

/** A unit quaternion {x, y, z, w} of an AR pose -> the direction the phone looks along the floor, as a heading in AR space. */
export function xrHeading(q) {
  const fx = -2 * (q.x * q.z + q.w * q.y), fz = -(1 - 2 * (q.x * q.x + q.y * q.y));
  return turn(Math.atan2(fx, -fz) / RAD);
}

/**
 * AR tracking gives positions in its own space (x right, z towards the viewer, metres). The anchor ties
 * that space to the plan: where on the plan the phone was (`x`, `y`) and which way it faced (`heading`)
 * at the moment tracking had the pose `xr` ({x, z, heading}). Returns the plan position for a later pose.
 */
export function xrToPlan(anchor, pose) {
  const delta = (anchor.heading - anchor.xr.heading) * RAD, dx = pose.x - anchor.xr.x, dz = pose.z - anchor.xr.z;
  return { x: anchor.x + dx * Math.cos(delta) - dz * Math.sin(delta), y: anchor.y + dx * Math.sin(delta) + dz * Math.cos(delta), heading_deg: turn(pose.heading + delta / RAD) };
}
