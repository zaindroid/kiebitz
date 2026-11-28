// Where the person is: the arithmetic, the position API, and positions reaching the open pages live.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { turn, headingBetween, advance, walkSteps, createStepDetector, compassOf, xrHeading, xrToPlan } from "../public/pose.js";
import { locate, outlineOf, createPositions } from "../core/position.mjs";
import { planFigure, svgPolygons, roomsOf, cleanSvg } from "../twin/plan.mjs";
import { whereText } from "../public/map.js";
import { fakePhoto } from "./fake.mjs";
import { startApp, until } from "./helpers.mjs";

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`);
const SVG = `<svg viewBox="0 0 200 100"><path d="M0 0 H200 V100 H0 Z"/><path d="M10 10 L90 10 L90 90 L10 90 Z M110 10 h80 v80 h-80 z"/></svg>`;
const traced = svgPolygons(SVG);
const figure = planFigure({ ...traced, rooms: roomsOf(traced), widthMetres: 20, labels: [{ name: "Hall", x: 0.25, y: 0.5 }, { name: "Stairs", x: 0.75, y: 0.5 }] });

test("headings, steps and a walk along waypoints", () => {
  assert.deepEqual([headingBetween({ x: 0, y: 0 }, { x: 0, y: -1 }), headingBetween({ x: 0, y: 0 }, { x: 1, y: 0 }), headingBetween({ x: 0, y: 0 }, { x: 0, y: 1 }), headingBetween({ x: 0, y: 0 }, { x: -1, y: 0 })], [0, 90, 180, 270]);
  const east = advance({ x: 1, y: 1 }, 90, 0.7);
  near(east.x, 1.7); near(east.y, 1);
  assert.equal(turn(-90), 270);
  const steps = walkSteps([{ u: 0.1, v: 0.5 }, { u: 0.3, v: 0.5, pause: 1 }, { u: 0.3, v: 0.9 }], { width: 20, depth: 10 }, { speed: 1, hz: 2 });
  assert.deepEqual([steps[0], steps.at(-1)].map((p) => [p.x, p.y, p.heading_deg]), [[2, 5, 90], [6, 9, 180]]);
  assert.ok(steps.every((p, i) => !i || p.t >= steps[i - 1].t), "time runs forward");
  assert.equal(steps.filter((p) => p.x === 6 && p.y === 5).length, 2);     // it stands still during the pause
});

test("the step counter counts bumps, not noise, and not two for one", () => {
  const step = createStepDetector();
  let count = 0;
  for (let t = 0; t < 10000; t += 20) {                                        // ten seconds at 50 Hz, two steps a second
    const walking = t >= 2000 && t < 7000, phase = (t % 500) / 500;
    const size = 9.81 + (walking ? 3 * Math.exp(-((phase - 0.3) ** 2) / 0.004) : 0) + 0.15 * Math.sin(t / 37);
    if (step(size, t)) count++;
  }
  assert.equal(count, 10);
});

test("compass and AR tracking are turned into plan positions", () => {
  assert.equal(compassOf({ webkitCompassHeading: 350 }, 20), 10);
  assert.equal(compassOf({ absolute: true, alpha: 90 }), 270);
  assert.equal(compassOf({ absolute: false, alpha: 90 }), null);
  near(xrHeading({ x: 0, y: 0, z: 0, w: 1 }), 0);                              // looking along -z
  near(xrHeading({ x: 0, y: -Math.SQRT1_2, z: 0, w: Math.SQRT1_2 }), 90);       // turned to the right
  // tracking started at (5, 5) on the plan facing east, while AR space said "at the origin, heading 0"
  const anchor = { x: 5, y: 5, heading: 90, xr: { x: 0, z: 0, heading: 0 } };
  const ahead = xrToPlan(anchor, { x: 0, z: -2, heading: 0 });                  // two metres forward in AR space
  near(ahead.x, 7); near(ahead.y, 5); near(ahead.heading_deg, 90);
  const right = xrToPlan(anchor, { x: 1, z: 0, heading: 90 });                  // one metre to the right, turned right
  near(right.x, 5); near(right.y, 6); near(right.heading_deg, 180);
});

test("a point on the plan is given its room and the hazards it is close to", () => {
  const hazards = [{ id: "passage", x: 15, y: 5, r: 1.2, text: "Narrow passage: 71 wide" }];
  assert.deepEqual(locate(figure, hazards, 5, 5), { x: 5, y: 5, room: "room-1", roomName: "Hall", near: [] });
  assert.deepEqual(locate(figure, hazards, 15.5, 5.5), { x: 15.5, y: 5.5, room: "room-2", roomName: "Stairs", near: [{ id: "passage", text: "Narrow passage: 71 wide", distance: 0.71 }] });
  assert.deepEqual(locate(figure, [], -3, 99), { x: 0, y: 10, room: null, roomName: null, near: [] });   // kept inside the plan
  assert.deepEqual(outlineOf(figure).rooms.map((r) => [r.id, r.name, r.points.length]), [["room-1", "Hall", 4], ["room-2", "Stairs", 4]]);
  assert.equal(whereText({ roomName: "Stairs", near: [{ text: "Narrow passage: 71 wide" }] }), "In: Stairs. Close by: Narrow passage: 71 wide.");
  assert.equal(whereText(null), "");
  const positions = createPositions({ trailMax: 3 }), heard = [];
  positions.subscribe("v", (p) => heard.push(p?.x ?? null));
  for (const x of [1, 1.05, 2, 3, 4]) positions.set("v", { x, y: 0 });
  positions.clear("v");
  assert.deepEqual(heard, [1, 1.05, 2, 3, 4, null]);
  assert.deepEqual(positions.get("v"), { last: null, trail: [] });
});

test("server: a posted position is located and reaches a listening page at once", async () => {
  const t = await startApp({ vectorise: async () => cleanSvg(SVG) });
  try {
    const { data: { id } } = await t.call("/api/visits", { method: "POST", json: {} });
    assert.equal((await t.call(`/api/visits/${id}/position`, { method: "POST", json: { x: 1, y: 1 } })).status, 404);   // no plan yet
    const labels = encodeURIComponent(JSON.stringify([{ name: "Hall", x: 0.25, y: 0.5 }, { name: "Stairs", x: 0.75, y: 0.5 }]));
    await t.call(`/api/visits/${id}/plan?width=20&labels=${labels}`, { method: "POST", body: fakePhoto("flat plan"), headers: { "content-type": "image/jpeg" } });
    await t.call(`/api/visits/${id}`);
    const plan = (await t.call(`/api/visits/${id}/plan`)).data;
    assert.deepEqual([plan.outline.width, plan.outline.depth, plan.outline.rooms.length, plan.position], [20, 10, 2, { last: null, trail: [] }]);

    const events = [];
    const stream = await fetch(`${t.base}/api/visits/${id}/events`), reader = stream.body.getReader();
    (async () => { for (;;) { const { done, value } = await reader.read().catch(() => ({ done: true })); if (done) break; events.push(...Buffer.from(value).toString().split("\n\n").filter((e) => e.startsWith("event: position")).map((e) => JSON.parse(e.split("data: ")[1]))); } })();

    const here = await t.call(`/api/visits/${id}/position`, { method: "POST", json: { u: 0.25, v: 0.5, heading_deg: -90, source: "sensors", accuracy: 0.8 } });
    assert.deepEqual([here.status, here.data.x, here.data.y, here.data.roomName, here.data.heading_deg, here.data.source, here.data.accuracy], [200, 5, 5, "Hall", 270, "sensors", 0.8]);
    await t.call(`/api/visits/${id}/position`, { method: "POST", json: { x: 15, y: 5, source: "made up" } });
    await until(() => events.length === 2);
    assert.deepEqual(events.map((e) => [e.roomName, e.source]), [["Hall", "sensors"], ["Stairs", "tap"]]);
    assert.deepEqual((await t.call(`/api/visits/${id}/position`)).data.trail, [[5, 5], [15, 5]]);
    assert.equal((await t.call(`/api/visits/${id}/position`, { method: "POST", json: { x: "5" } })).status, 400);
    await t.call(`/api/visits/${id}/position`, { method: "POST", json: { clear: true } });
    await until(() => events.length === 3);
    assert.deepEqual(events[2], { cleared: true });
    await reader.cancel();
  } finally { await t.close(); }
});

test("the sample walk stays inside the sample plan and visits its rooms", () => {
  const walk = JSON.parse(readFileSync(new URL("../data/samples/walk.json", import.meta.url), "utf8"));
  assert.ok(walk.waypoints.length >= 10 && walk.waypoints.every((w) => w.u > 0 && w.u < 1 && w.v > 0 && w.v < 1));
  assert.ok(walkSteps(walk.waypoints, { width: 10, depth: 6.7 }, { speed: walk.speed, hz: 4 }).length > 60);
});

test("rooms traced corner by corner become a plan in metres, wherever tracking happened to start", async () => {
  const { tracedFigure } = await import("../twin/plan.mjs");
  const figure = tracedFigure([{ name: "Hall", points: [[-3, -2], [1, -2], [1, 1], [-3, 1]] }, { name: "", points: [[1, -2], [4, -2], [4, 1], [1, 1]] }, { name: "bad", points: [[0, 0], [1, 1]] }]);
  assert.deepEqual(figure.parts.map((p) => [p.id, p.name, p.role]), [["base", "Plan", "The outline of the plan."], ["room-1", "Hall", "12.0 m2"], ["room-2", "Room 2", "9.0 m2"]]);
  assert.deepEqual(figure.parts[1].solids[0].points, [[0.5, 0.5], [4.5, 0.5], [4.5, 3.5], [0.5, 3.5]]);
  assert.throws(() => tracedFigure([{ points: [[0, 0], [1, 0]] }]), /at least one room/);
  assert.throws(() => tracedFigure([{ points: [[0, 0], [900, 0], [900, 5]] }]), /further apart/);
  const t = await startApp();
  try {
    const { data: { id } } = await t.call("/api/visits", { method: "POST", json: {} });
    const made = await t.call(`/api/visits/${id}/plan/trace`, { method: "POST", json: { rooms: [{ name: "Stairs", points: [[0, 0], [2, 0], [2, 3], [0, 3]] }] } });
    assert.deepEqual([made.status, made.data.rooms], [201, [{ id: "room-1", name: "Stairs", size: "6.0 m2" }]]);
    await t.call(`/api/visits/${id}`);
    const plan = (await t.call(`/api/visits/${id}/plan`)).data;
    assert.deepEqual([plan.source, plan.outline.width, plan.outline.rooms[0].name], ["trace", 3, "Stairs"]);
    assert.equal((await t.call(`/api/visits/${id}/plan/trace`, { method: "POST", json: { rooms: "no" } })).status, 400);
  } finally { await t.close(); }
});
