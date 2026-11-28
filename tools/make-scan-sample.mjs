// Writes data/samples/scan.obj: a small house as a 3D mesh, the way a scanner app would export it
// (metres, y pointing up), for showing the scan import without a scanner. Five rooms, doors with heads
// at 2 m, a floor and some low furniture, and a little unevenness so no wall is perfectly flat.
//   node tools/make-scan-sample.mjs
import { mkdirSync, writeFileSync } from "node:fs";

const T = 0.24, HEIGHT = 2.5, DOOR = 0.9, HEAD = 2.0;
const verts = [], faces = [];
let seed = 11;
const jitter = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.012;
// a box from (x0, y0, z0) to (x1, y1, z1); y is up
function box(x0, y0, z0, x1, y1, z1) {
  const at = verts.length;
  for (const [x, y, z] of [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]]) verts.push([x + jitter(), y + jitter(), z + jitter()]);
  for (const [a, b, c, d] of [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]]) faces.push([at + a, at + b, at + c], [at + a, at + c, at + d]);
}
// a wall along x or z, with door openings given as distances along it
function wall(x0, z0, x1, z1, doors = []) {
  const alongX = Math.abs(x1 - x0) > Math.abs(z1 - z0), from = alongX ? x0 : z0, to = alongX ? x1 : z1;
  const piece = (a, b, y0, y1) => (alongX ? box(a, y0, z0 - T / 2, b, y1, z0 + T / 2) : box(x0 - T / 2, y0, a, x0 + T / 2, y1, b));
  let at = from;
  for (const d of [...doors].sort((p, q) => p - q)) { piece(at, d, 0, HEIGHT); piece(d, d + DOOR, HEAD, HEIGHT); at = d + DOOR; }
  piece(at, to, 0, HEIGHT);
}
const W = 10, D = 6.7;
box(-0.3, -0.12, -0.3, W + 0.3, 0, D + 0.3);                  // the floor slab
wall(0, 0, W, 0); wall(0, D, W, D, [5.2]); wall(0, 0, 0, D); wall(W, 0, W, D);   // outer walls, front door into the hall
wall(4.0, 0, 4.0, D, [1.1, 4.7]);                              // kitchen and boiler room on the left
wall(0, 3.6, 4.0, 3.6, [1.2]);                                 // between kitchen and boiler room
wall(4.0, 2.9, W, 2.9, [5.3]);                                 // living room above, hall and stairs below
wall(7.4, 2.9, 7.4, D, [4.2]);                                 // hall | stairs
box(1.0, 0, 0.4, 2.6, 0.9, 1.0);                               // kitchen worktop
box(5.5, 0, 0.5, 7.5, 0.45, 1.4);                              // sofa
box(0.5, 0, 5.6, 1.3, 0.85, 6.3);                              // the old boiler, cut low so it is not taken for a wall

mkdirSync("data/samples", { recursive: true });
const text = ["# Kiebitz sample scan: a five room house, metres, y up", ...verts.map((v) => `v ${v.map((n) => n.toFixed(3)).join(" ")}`), ...faces.map((f) => `f ${f.map((i) => i + 1).join(" ")}`)].join("\n") + "\n";
writeFileSync("data/samples/scan.obj", text);
console.log(`data/samples/scan.obj: ${verts.length} points, ${faces.length} triangles, ${(text.length / 1024).toFixed(0)} KB`);
