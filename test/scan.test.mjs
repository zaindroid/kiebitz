// A 3D scan of the house: reading OBJ and PLY, finding the rooms at wall height, and the routes around it.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readScan, wallGrid, scanFigure } from "../core/scan.mjs";
import { startApp } from "./helpers.mjs";

const sample = readFileSync(new URL("../data/samples/scan.obj", import.meta.url));

/** The sample house as a point cloud with z up, the way a LiDAR export often is: binary PLY with colours. */
function asPointCloud(obj, { ascii = false } = {}) {
  const { points, faces } = readScan(obj), pts = [];
  for (let f = 0; f + 2 < faces.length; f += 3) { // points across every triangle, 4 cm apart
    const p = [0, 1, 2].map((k) => [points[faces[f + k] * 3], points[faces[f + k] * 3 + 1], points[faces[f + k] * 3 + 2]]);
    const n = Math.ceil(Math.max(Math.hypot(...p[1].map((v, i) => v - p[0][i])), Math.hypot(...p[2].map((v, i) => v - p[0][i]))) / 0.04);
    for (let i = 0; i <= n; i++) for (let j = 0; i + j <= n; j++) { const u = i / n, v = j / n, w = 1 - u - v; pts.push([p[0][0] * w + p[1][0] * u + p[2][0] * v, -(p[0][2] * w + p[1][2] * u + p[2][2] * v), p[0][1] * w + p[1][1] * u + p[2][1] * v]); } // y up -> z up
  }
  const head = `ply\nformat ${ascii ? "ascii 1.0" : "binary_little_endian 1.0"}\ncomment a test cloud\nelement vertex ${pts.length}\nproperty float x\nproperty float y\nproperty float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n`;
  if (ascii) return Buffer.from(head + pts.map((p) => `${p.map((v) => v.toFixed(3)).join(" ")} 200 200 200`).join("\n") + "\n");
  const body = Buffer.alloc(pts.length * 15);
  pts.forEach((p, i) => { body.writeFloatLE(p[0], i * 15); body.writeFloatLE(p[1], i * 15 + 4); body.writeFloatLE(p[2], i * 15 + 8); body.fill(200, i * 15 + 12, i * 15 + 15); });
  return Buffer.concat([Buffer.from(head), body]);
}

test("the sample scan: five rooms in real metres, doors closed, wall hollows and low furniture left out", () => {
  const scan = readScan(sample);
  assert.deepEqual([scan.kind, scan.points.length / 3, scan.faces.length / 3], ["obj", 192, 288]);
  const grid = wallGrid(scan);
  assert.equal(grid.upAxis, "y");
  const { figure, info } = scanFigure(sample, { title: "House" });
  assert.deepEqual([info.rooms, info.up, Math.round(info.width), Math.round(info.depth)], [5, "y", 11, 7]);
  assert.equal(figure.units, "m");
  const sizes = figure.parts.slice(1).map((p) => parseFloat(p.role)).sort((a, b) => a - b);
  for (const [got, want] of sizes.map((s, i) => [s, [8.0, 10.4, 10.8, 12.2, 14.8][i]])) assert.ok(Math.abs(got - want) < 0.8, `${got} m2 is not about ${want} m2`);
  assert.ok(figure.parts.slice(1).every((p) => p.solids[0].points.length <= 8), "rooms are simple outlines");
});

test("a point cloud with z up gives the same rooms, as binary and as ascii PLY", () => {
  const cloud = asPointCloud(sample);
  const { info } = scanFigure(cloud);
  assert.deepEqual([info.kind, info.up, info.rooms, info.triangles], ["ply", "z", 5, 0]);
  assert.ok(info.points > 50000);
  assert.equal(scanFigure(asPointCloud(sample, { ascii: true })).info.rooms, 5);
});

test("what is not a scan is refused with a plain message", () => {
  assert.throws(() => readScan(Buffer.from("<html><script>alert(1)</script></html>" + " ".repeat(40))), /Only OBJ and PLY/);
  assert.throws(() => readScan(Buffer.from("ply\nformat binary_big_endian 1.0\nelement vertex 20\nproperty float x\nproperty float y\nproperty float z\nend_header\n" + "x".repeat(300))), /ascii and binary little endian/);
  assert.throws(() => readScan(Buffer.from("ply\nformat binary_little_endian 1.0\nelement vertex 9999\nproperty float x\nproperty float y\nproperty float z\nend_header\nshort")), /cut short/);
  assert.throws(() => readScan(Buffer.from("v 0 0 0\nv 1 0 0\nv 0 1 0\n")), /too few points/);
  // an open shed: walls on three sides only, so nothing is shut in
  const open = ["v 0 0 0", "v 4 0 0", "v 4 2.5 0", "v 0 2.5 0", "v 0 0 3", "v 0 2.5 3", "v 4 0 3", "v 4 2.5 3", "f 1 2 3", "f 1 3 4", "f 1 5 6", "f 1 6 4", "f 2 7 8", "f 2 8 3"];
  assert.throws(() => scanFigure(Buffer.from(open.join("\n") + "\n" + "v 1 0 1\n".repeat(30))), /No closed rooms/);
});

test("server: a scan becomes the visit's model, rooms can be named, and a named room gets its pin", async () => {
  const t = await startApp();
  try {
    const { data: { id } } = await t.call("/api/visits", { method: "POST", json: {} });
    const made = await t.call(`/api/visits/${id}/scan`, { method: "POST", body: sample, headers: { "content-type": "application/octet-stream" } });
    assert.deepEqual([made.status, made.data.rooms.length, made.data.kind, made.data.rooms[0].name], [201, 5, "obj", "Room 1"]);
    let plan = (await t.call(`/api/visits/${id}/plan`)).data;
    assert.deepEqual([plan.has, plan.source, plan.pins.length, Math.round(plan.outline.width)], [true, "scan", 0, 11]);
    assert.equal((await t.call(`/api/visits/${id}/twin`)).status, 200);
    const named = await t.call(`/api/visits/${id}/plan/room`, { method: "POST", json: { id: "room-3", name: "Hall <b>" } });
    assert.deepEqual(named.data, { id: "room-3", name: "Hall b" });
    plan = (await t.call(`/api/visits/${id}/plan`)).data;
    assert.equal(plan.rooms[2].name, "Hall b");
    assert.equal((await t.call(`/api/visits/${id}/plan/room`, { method: "POST", json: { id: "base", name: "x" } })).status, 400);
    // a position in metres lands in the named room
    const here = await t.call(`/api/visits/${id}/position`, { method: "POST", json: { x: 6, y: 5, source: "xr" } });
    assert.deepEqual([here.data.roomName, here.data.source], ["Hall b", "xr"]);
    const bad = await t.call(`/api/visits/${id}/scan`, { method: "POST", body: "not a scan at all, just some words in a file", headers: { "content-type": "application/octet-stream" } });
    assert.deepEqual([bad.status, bad.data.error], [415, "Only OBJ and PLY scans are read."]);
  } finally { await t.close(); }
});
