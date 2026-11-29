// Walls around the rooms of a plan at German standard sizes, with the doorways the plan has left open.
import test from "node:test";
import assert from "node:assert/strict";
import { wallsFor, cleanOutline, checkDoorways, SIZES } from "../twin/walls.mjs";
import { tracedFigure, roomsFromGrid } from "../twin/plan.mjs";

const rooms = [
  { id: "hall", name: "Hall", points: [[0, 0], [4, 0], [4, 3], [0, 3]] },
  { id: "kitchen", name: "Kitchen", points: [[4.12, 0], [8, 0], [8, 3], [4.12, 3]] },
  { id: "living", name: "Living room", points: [[0, 3.12], [8, 3.12], [8, 7], [0, 7]] },
];
const all = (made) => Object.values(made.byRoom).flat();
const xsOf = (s) => s.points.map((p) => p[0]);

test("walls rise 2.50 m; rooms side by side share one inner wall; nothing is opened that the plan does not open", () => {
  const made = wallsFor(rooms);
  assert.equal(made.openings, 0);
  assert.equal(+Math.max(...all(made).map((s) => s.z + s.h)).toFixed(2), +(0.1 + SIZES.height).toFixed(2));
  assert.ok(all(made).every((s) => s.z === 0.1 && s.h === SIZES.height));   // full walls only: no sills, lintels or glass
  const between = all(made).filter((s) => xsOf(s).every((x) => x > 3.9 && x < 4.25));
  assert.ok(between.length > 0 && between.every((s) => Math.abs(Math.max(...xsOf(s)) - Math.min(...xsOf(s)) - SIZES.inner) < 0.01));
});

test("a doorway from the plan leaves that stretch of wall open from floor to ceiling", () => {
  const door = [4.0, 1.0, 4.12, 1.9];               // in the wall between hall and kitchen, 90 cm wide
  const made = wallsFor(rooms, { openings: [door] });
  assert.equal(made.openings, 1);
  const between = all(made).filter((s) => xsOf(s).every((x) => x > 3.9 && x < 4.25));
  const ys = between.flatMap((s) => s.points.map((p) => p[1]));
  assert.equal(between.length, 2);                   // the wall either side of the doorway
  assert.ok(!between.some((s) => { const y = s.points.map((p) => p[1]); return Math.min(...y) < 1.45 && Math.max(...y) > 1.45; })); // nothing in the middle of it
  assert.ok(Math.min(...ys) < 0.1 && Math.max(...ys) > 2.9);
});

test("the room finder hands back the doorways it closed", () => {
  // a 40 x 20 grid: walls all round, one wall down the middle with a gap in it
  const W = 40, H = 20, wall = new Uint8Array(W * H);
  for (let x = 0; x < W; x++) { wall[x] = wall[(H - 1) * W + x] = 1; wall[W + x] = wall[(H - 2) * W + x] = 1; }
  for (let y = 0; y < H; y++) { wall[y * W] = wall[y * W + W - 1] = 1; wall[y * W + 1] = wall[y * W + W - 2] = 1; if (y < 8 || y > 12) { wall[y * W + 20] = wall[y * W + 21] = 1; } }
  const found = roomsFromGrid({ wall, W, H, sx: 0.1, sy: 0.1 }, { gapMax: 8, minShare: 0.05 });
  assert.equal(found.length, 2);
  assert.equal(found.openings.length, 1);
  const [x0, y0, x1, y1] = found.openings[0];
  assert.deepEqual([+x0.toFixed(1), +y0.toFixed(1), +x1.toFixed(1), +y1.toFixed(1)], [2.0, 0.8, 2.2, 1.3]);
});

test("the vision check confirms a doorway, adds a door it sees where the walls showed none, and keeps open passages", () => {
  const found = [[4.0, 1.0, 4.12, 1.9], [1.5, 2.95, 2.4, 3.15]];
  const seen = [{ x: 4.05, y: 1.4 }, { x: 6.0, y: 3.06 }];       // the first at a gap, the second where no gap was found
  const out = checkDoorways(found, seen);
  assert.deepEqual(out.counts, { fromWalls: 2, seen: 2, confirmed: 1, onlyInWalls: 1, onlySeen: 1 });
  assert.equal(out.openings.length, 3);
  assert.deepEqual(out.openings[2].map((v) => +v.toFixed(2)), [5.56, 2.62, 6.44, 3.5]);
  assert.deepEqual(checkDoorways(found, []).counts, { fromWalls: 2, seen: 0, confirmed: 0, onlyInWalls: 2, onlySeen: 0 });
});

test("a traced outline with a door swing in it is squared off; an L-shaped room keeps its shape", () => {
  const withArc = [[4.44, 1.26], [8.53, 1.09], [8.49, 3.18], [5.91, 3.28], [4.46, 3.32], [4.47, 2.79], [4.91, 2.56], [5.12, 2.06], [4.83, 2.57], [4.44, 2.74]];
  assert.deepEqual(cleanOutline(withArc), [[4.44, 1.09], [8.53, 1.09], [8.53, 3.32], [4.44, 3.32]]);
  const ell = [[0, 0], [6, 0], [6, 2], [2, 2], [2, 5], [0, 5]];
  assert.deepEqual(cleanOutline(ell), ell);
});

test("the model of a plan has its floors first and its walls after them", () => {
  const figure = tracedFigure(rooms.map((r) => ({ name: r.name, points: r.points })));
  const hall = figure.parts.find((p) => p.name === "Hall");
  assert.equal(hall.solids[0].h, 0.04);          // the floor, which the rest of the app looks rooms up by
  assert.ok(hall.solids.length > 3);
  assert.deepEqual(figure.doorways, { fromWalls: 0, seen: 0, confirmed: 0, onlyInWalls: 0, onlySeen: 0, inWalls: 0 });
});
