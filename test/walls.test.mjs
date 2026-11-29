// Walls, doors and windows around the rooms of a plan, at German standard sizes.
import test from "node:test";
import assert from "node:assert/strict";
import { wallsFor, cleanOutline, SIZES } from "../twin/walls.mjs";
import { tracedFigure } from "../twin/plan.mjs";

const rooms = [
  { id: "hall", name: "Hall", points: [[0, 0], [4, 0], [4, 3], [0, 3]] },
  { id: "kitchen", name: "Kitchen", points: [[4.12, 0], [8, 0], [8, 3], [4.12, 3]] },
  { id: "living", name: "Living room", points: [[0, 3.12], [8, 3.12], [8, 7], [0, 7]] },
];

test("rooms side by side share one inner wall; every room gets a door from the hall, the hall a front door, outer walls windows", () => {
  const made = wallsFor(rooms);
  assert.equal(made.doors, 3);   // hall to kitchen, hall to living room, and the front door
  assert.ok(made.windows >= 4);
  const all = Object.values(made.byRoom).flat();
  const top = Math.max(...all.map((s) => s.z + s.h));
  assert.equal(+top.toFixed(2), +(0.1 + SIZES.height).toFixed(2));   // 2.50 m above the floor
  assert.ok(all.some((s) => s.color === "#b9d7ea"));                 // glass in the windows
  // the wall between hall and kitchen stands in the 12 cm gap between them, not twice
  const between = all.filter((s) => s.points.every(([x]) => x > 3.9 && x < 4.25));
  assert.ok(between.length > 0);
  assert.ok(between.every((s) => Math.abs(Math.max(...s.points.map((p) => p[0])) - Math.min(...s.points.map((p) => p[0])) - SIZES.inner) < 0.01));
});

test("a traced outline with a door swing in it is squared off; an L-shaped room keeps its shape", () => {
  const withArc = [[4.44, 1.26], [8.53, 1.09], [8.49, 3.18], [5.91, 3.28], [4.46, 3.32], [4.47, 2.79], [4.91, 2.56], [5.12, 2.06], [4.83, 2.57], [4.44, 2.74]];
  assert.deepEqual(cleanOutline(withArc), [[4.44, 1.09], [8.53, 1.09], [8.53, 3.32], [4.44, 3.32]]);
  const ell = [[0, 0], [6, 0], [6, 2], [2, 2], [2, 5], [0, 5]];
  assert.deepEqual(cleanOutline(ell), ell);
});

test("the model of a plan has its floors first, and walls after them", () => {
  const figure = tracedFigure(rooms.map((r) => ({ name: r.name, points: r.points })));
  const hall = figure.parts.find((p) => p.name === "Hall");
  assert.equal(hall.solids[0].h, 0.04);          // the floor, which the rest of the app looks rooms up by
  assert.ok(hall.solids.length > 5);             // and its walls
  assert.deepEqual(figure.openings, { doors: 3, windows: figure.openings.windows });
});
