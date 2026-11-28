// The plan of the house as a flat map on a canvas: rooms, pins, and where the person is.
// Tapping the map gives the place that was tapped, in metres on the plan.
import { el } from "./dom.js";

const FILL = ["#dfe8f7", "#dff0e2", "#f7efcf", "#f6dcd8", "#e3e7ee", "#ecebe4"];
const PIN = { open: "#b3261e", done: "#17794a", hazard: "#8a5a00" };

export function mountMap(box, outline, { onTap = null, height = 300 } = {}) {
  const canvas = el("canvas", { class: "map", role: "img", "aria-label": "Map of the house with the rooms and where you are" });
  box.replaceChildren(canvas);
  const pen = canvas.getContext("2d");
  let pins = [], position = null, trail = [], scale = 1, ox = 0, oy = 0;

  function fit() {
    const wide = Math.max(200, box.clientWidth || 320), ratio = window.devicePixelRatio || 1;
    const high = Math.min(height, Math.max(140, wide * outline.depth / outline.width));
    canvas.width = Math.round(wide * ratio); canvas.height = Math.round(high * ratio);
    canvas.style.width = `${wide}px`; canvas.style.height = `${high}px`;
    const pad = 10;
    scale = Math.min((wide - pad * 2) / outline.width, (high - pad * 2) / outline.depth);
    ox = (wide - outline.width * scale) / 2; oy = (high - outline.depth * scale) / 2;
    pen.setTransform(ratio, 0, 0, ratio, 0, 0);
    return [wide, high];
  }
  const X = (x) => ox + x * scale, Y = (y) => oy + y * scale;

  function draw() {
    const [wide, high] = fit();
    pen.clearRect(0, 0, wide, high);
    pen.fillStyle = "#f3f3ef"; pen.fillRect(0, 0, wide, high);
    pen.fillStyle = "#fff"; pen.strokeStyle = "#c9ced8"; pen.lineWidth = 1;
    pen.fillRect(X(0), Y(0), outline.width * scale, outline.depth * scale); pen.strokeRect(X(0), Y(0), outline.width * scale, outline.depth * scale);
    outline.rooms.forEach((room, i) => {
      pen.beginPath();
      room.points.forEach(([x, y], k) => (k ? pen.lineTo(X(x), Y(y)) : pen.moveTo(X(x), Y(y))));
      pen.closePath();
      pen.fillStyle = position && position.room === room.id ? "#cfdcf7" : FILL[i % FILL.length]; pen.fill();
      pen.strokeStyle = "#3d4350"; pen.lineWidth = 2; pen.stroke();
      pen.fillStyle = "#3d4350"; pen.font = "600 12px system-ui, sans-serif"; pen.textAlign = "center"; pen.textBaseline = "middle";
      pen.fillText(room.name, X(room.at[0]), Y(room.at[1]) - 13); // above the middle, where a pin may sit
    });
    for (const pin of pins) {
      pen.beginPath(); pen.arc(X(pin.x), Y(pin.y), 6, 0, Math.PI * 2);
      pen.fillStyle = PIN[pin.kind] || PIN.open; pen.fill(); pen.strokeStyle = "#fff"; pen.lineWidth = 2; pen.stroke();
    }
    if (trail.length > 1) {
      pen.beginPath(); trail.forEach(([x, y], k) => (k ? pen.lineTo(X(x), Y(y)) : pen.moveTo(X(x), Y(y))));
      pen.strokeStyle = "rgba(28,109,208,.45)"; pen.lineWidth = 3; pen.lineJoin = "round"; pen.stroke();
    }
    if (position) {
      const px = X(position.x), py = Y(position.y);
      if (position.heading_deg != null) { // north is the back of the plan, the top of the map
        const h = position.heading_deg * Math.PI / 180;
        pen.beginPath(); pen.moveTo(px, py); pen.arc(px, py, 26, h - Math.PI / 2 - 0.45, h - Math.PI / 2 + 0.45); pen.closePath();
        pen.fillStyle = "rgba(28,109,208,.3)"; pen.fill();
      }
      pen.beginPath(); pen.arc(px, py, 13, 0, Math.PI * 2); pen.fillStyle = "rgba(28,109,208,.18)"; pen.fill();
      pen.beginPath(); pen.arc(px, py, 7, 0, Math.PI * 2); pen.fillStyle = "#1c6dd0"; pen.fill(); pen.strokeStyle = "#fff"; pen.lineWidth = 3; pen.stroke();
    }
  }

  /** The place on the plan under a pointer event, in metres, or null when it is outside the plan. */
  const placeOf = (event) => {
    const r = canvas.getBoundingClientRect(), x = (event.clientX - r.left - ox) / scale, y = (event.clientY - r.top - oy) / scale;
    return x >= 0 && y >= 0 && x <= outline.width && y <= outline.depth ? { x: +x.toFixed(2), y: +y.toFixed(2) } : null;
  };
  canvas.addEventListener("click", (event) => { const place = placeOf(event); if (place && onTap) onTap(place); });
  const watch = new ResizeObserver(() => draw());
  watch.observe(box);
  draw();
  return {
    setPins(list) { pins = list || []; draw(); },
    setPosition(next, nextTrail) { position = next && !next.cleared ? next : null; if (nextTrail) trail = nextTrail; else if (position) { const last = trail.at(-1); if (!last || Math.hypot(last[0] - position.x, last[1] - position.y) >= 0.15) trail = [...trail.slice(-239), [position.x, position.y]]; } else trail = []; draw(); },
    placeOf, redraw: draw, stop: () => watch.disconnect(),
  };
}

/** Why the dot is where it is: the line that was heard or the photo that was taken. Empty for a tap or the sensors. */
export function reasonText(position) {
  const r = position?.reason;
  if (!r) return "";
  return r.kind === "line" ? `Heard: "${r.text}"` : r.kind === "photo" ? `From the photo for "${r.slot}".` : "";
}
/** A hazard that has just come within reach. It is reported once. */
export const alertText = (position) => (position?.alert?.length ? `Careful here: ${position.alert.map((h) => h.text).join("; ")}.` : "");

/** One line saying where the person is and what is near them. */
export function whereText(position) {
  if (!position || position.cleared) return "";
  const room = position.roomName ? `In: ${position.roomName}.` : "Outside the rooms on the plan.";
  return position.near?.length ? `${room} Close by: ${position.near.map((n) => n.text).join("; ")}.` : room;
}
