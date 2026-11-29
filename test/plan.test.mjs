// Floor plan to 3D: the warp, the SVG reading, rooms, pins, and the page the model lives in.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { homography, warp, flatSize, cleanSvg, pathPolygons, svgPolygons, roomsOf, planFigure, placeOnPlan, simplify, area, createVectoriser } from "../twin/plan.mjs";
import { buildTwin } from "../twin/build-twin.mjs";
import { planPins, suggestCorners } from "../core/pins.mjs";
import { fakePhoto } from "./fake.mjs";
import { startApp, until } from "./helpers.mjs";

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`);
// two rooms side by side inside a frame, as a traced plan would have them, plus things that must not survive
const SVG = `<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100" onload="alert(1)">
  <script>alert(2)</script><foreignObject><div onclick="x()">hi</div></foreignObject>
  <a href="javascript:alert(3)"><path d="M0 0 H200 V100 H0 Z"/></a>
  <path d="M10 10 L90 10 L90 90 L10 90 Z M110 10 h80 v80 h-80 z"/>
  <rect x="2" y="2" width="3" height="3" onmouseover="steal()"/>
</svg>`;

test("warp: four corners map onto a rectangle, and a slanted quad is pulled flat", () => {
  const h = homography([[10, 20], [110, 30], [120, 90], [5, 80]], [[0, 0], [100, 0], [100, 50], [0, 50]]);
  for (const [from, to] of [[[10, 20], [0, 0]], [[110, 30], [100, 0]], [[120, 90], [100, 50]], [[5, 80], [0, 50]]]) { const p = h(...from); near(p[0], to[0]); near(p[1], to[1]); }
  assert.deepEqual(flatSize([[0, 0], [300, 0], [300, 100], [0, 100]]), [300, 100]);
  assert.deepEqual(flatSize([[0, 0], [3000, 0], [3000, 1000], [0, 1000]], 1500), [1500, 500]);
  // a 4x4 picture whose right half is black: the right half as the quad gives an all-black result
  const data = new Uint8ClampedArray(4 * 4 * 4).fill(255);
  for (let y = 0; y < 4; y++) for (let x = 2; x < 4; x++) data.fill(0, (y * 4 + x) * 4, (y * 4 + x) * 4 + 3);
  const out = warp({ data, width: 4, height: 4 }, [[2, 0], [4, 0], [4, 4], [2, 4]], [2, 4]);
  assert.deepEqual([out.width, out.height, [...out.data].filter((v, i) => i % 4 < 3 && v !== 0).length], [2, 4, 0]);
  assert.throws(() => homography([[0, 0], [1, 1], [2, 2], [3, 3]], [[0, 0], [1, 0], [1, 1], [0, 1]]), /usable shape/);
});

test("SVG: scripts, event attributes and foreign objects are gone before anything is read", () => {
  const clean = cleanSvg("Here you go:\n" + SVG + "\nDone.");
  for (const bad of ["script", "onload", "onclick", "onmouseover", "foreignObject", "javascript:", "<?xml", "href", "Here you go"]) assert.equal(clean.includes(bad), false, bad);
  assert.match(clean, /^<svg /);
  assert.equal(cleanSvg("no svg here <script>x</script>"), "");
});

test("paths become outlines, and the outlines that are rooms are found", () => {
  assert.deepEqual(pathPolygons("M10 10 L90 10 L90 90 L10 90 Z m100 0 h80 v80 h-80 z"), [[[10, 10], [90, 10], [90, 90], [10, 90]], [[110, 10], [190, 10], [190, 90], [110, 90]]]);
  assert.equal(pathPolygons("M0,0 C0,10 10,10 10,0 S20,-10 20,0 Z")[0].length, 21);      // curves are cut into pieces
  const ring = [[0, 0], [5, 0.01], [10, 0], [10, 5], [10, 10], [5, 10.01], [0, 10], [0, 5], [0, 0]];
  assert.deepEqual(simplify(ring, 0.1), [[0, 0], [10, 0], [10, 10], [0, 10]]);              // a closed ring keeps its corners
  const traced = svgPolygons(SVG);
  assert.deepEqual([traced.width, traced.height, traced.polygons.length], [200, 100, 4]);
  const rooms = roomsOf(traced);
  assert.deepEqual(rooms.map((r) => area(r)), [6400, 6400]);                                // not the frame, not the speck
  const figure = planFigure({ ...traced, rooms, widthMetres: 20, labels: [{ name: "Hall", x: 0.25, y: 0.5 }, { name: "Boiler <b>room</b>", x: 0.75, y: 0.5 }], title: "Test" });
  assert.deepEqual(figure.parts.map((p) => [p.id, p.name]), [["base", "Plan"], ["room-1", "Hall"], ["room-2", "Boiler broom/b"]]);
  assert.deepEqual(figure.parts[1].solids[0].points, [[1, 1], [9, 1], [9, 9], [1, 9]]);
  assert.equal(figure.parts[1].role, "64.0 m2");
  assert.deepEqual(placeOnPlan(figure, 0.75, 0.5), { x: 15, y: 5, room: "room-2" });
  assert.throws(() => planFigure({ width: 10, height: 10, rooms: [] }), /No rooms/);
});

const figure = planFigure({ ...svgPolygons(SVG), rooms: roomsOf(svgPolygons(SVG)), widthMetres: 20, labels: [{ name: "Hall", x: 0.25, y: 0.5 }, { name: "Boiler room", x: 0.75, y: 0.5 }] });

test("pins: placed by the room's name or by hand, each linked to its checklist item, with hazards", () => {
  const result = { slots: { cab: { id: "cab", label: "Photos of the meter cabinet: Open meter cabinet", state: "missing" }, indoor: { id: "indoor", label: "Location of the new heat pump's indoor unit: Location of the heat pump indoor unit", state: "filled" },
      roof: { id: "roof", label: "Photos of the roof surfaces: Roof surfaces to cover", state: "missing" } },
    tasks: { pass: { id: "pass", label: "What are the dimensions of the narrowest and lowest passage on the way?", state: "filled", value: "71 wide" } }, verdict: { risks: [{ id: "cab", text: "Old screw-in fuses or a spinning-disc meter" }] } };
  const auto = planPins({ figure, result });
  assert.deepEqual(auto.pins.map((p) => [p.id, p.label, p.room, p.kind]), [["cab", "Meter cabinet", "room-1", "hazard"], ["indoor", "Heat pump indoor unit", "room-2", "done"]]);   // no room is called stairs: no passage pin
  assert.deepEqual(auto.hazards, [{ id: "risk-cab", x: 5, y: 5, r: 1.2, text: "Old screw-in fuses or a spinning-disc meter" }]);
  const byHand = planPins({ figure, result, manual: { pass: { x: 0.8, y: 0.2 }, nope: { x: 0, y: 0 } } });
  const pin = byHand.pins.find((p) => p.id === "pass");
  assert.deepEqual([pin.x, pin.y, pin.room, pin.kind, pin.label], [16, 2, "room-2", "hazard", "Narrow passage: 71 wide"]);
  assert.equal(byHand.hazards.at(-1).text, "Narrow passage: 71 wide");
});

test("the corner suggestion is put in order, and a bad one falls back to a plain guess", async () => {
  const generate = async () => ({ corners: [{ x: 0.9, y: 0.8 }, { x: 0.1, y: 0.15 }, { x: 0.12, y: 0.85 }, { x: 0.88, y: 0.1 }], rooms: [{ name: "Hall", x: 0.5, y: 0.5 }, { name: "", x: 0.1, y: 0.1 }, { name: "Off", x: 4, y: 0 }] });
  const found = await suggestCorners({ buf: fakePhoto("plan"), mime: "image/jpeg", generate });
  assert.deepEqual(found, { corners: [[0.1, 0.15], [0.88, 0.1], [0.9, 0.8], [0.12, 0.85]], labels: [{ name: "Hall", x: 0.5, y: 0.5 }], guessed: true });
  assert.equal((await suggestCorners({ buf: fakePhoto("plan"), mime: "image/jpeg", generate: async () => ({ corners: [{ x: 2, y: 2 }] }) })).guessed, false);
  assert.equal((await suggestCorners({ buf: fakePhoto("plan"), mime: "image/jpeg", generate: null })).corners.length, 4);
});

test("the vector model client sends the picture as a data URI and keeps only a clean SVG", async () => {
  let sent;
  const fetchImpl = async (url, init) => { sent = { url: String(url), auth: init.headers.authorization, body: JSON.parse(init.body) }; return new Response(JSON.stringify({ choices: [{ message: { content: "```svg\n" + SVG + "\n```" } }] })); };
  const { vectorise } = createVectoriser({ baseUrl: "https://vector.example/v1/", apiKey: "k", model: "espresso", fetchImpl });
  const svg = await vectorise("data:image/jpeg;base64,AAAA");
  assert.equal(sent.url, "https://vector.example/v1/chat/completions");
  assert.deepEqual([sent.auth, sent.body.model, sent.body.messages[0].content[1].image_url.url], ["Bearer k", "espresso", "data:image/jpeg;base64,AAAA"]);
  assert.equal(svg.includes("script"), false);
  await assert.rejects(vectorise("https://evil.example/x.jpg"), /data URI/);
});

test("the model page only takes messages from its own origin, and reports tapped pins", async () => {
  const { html, scripts, parts } = await buildTwin(figure);
  assert.equal(parts, 3);
  assert.ok(scripts[1].indexOf("event.origin !== window.location.origin") < scripts[1].indexOf("figure.call"), "the origin check is registered before the kit listens");
  assert.match(scripts[1], /set_pins/);
  assert.match(scripts[1], /type: "figure\.pin"/);
  for (const code of scripts) assert.ok(html.includes(`<script>${code}</script>`));
  await assert.rejects(buildTwin({ title: "x", parts: [] }), /figure has errors/);
});

test("server: a flattened plan becomes a model in the page, with a pin linked to an item", async () => {
  const seen = [];
  const t = await startApp({ vectorise: async (uri, info) => { seen.push([uri.slice(0, 23), info.visit]); return cleanSvg(SVG); }, generate: async ({ parts, schema }) => (parts.some((p) => p.inlineData) && schema.properties.corners
    ? { corners: [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.1 }, { x: 0.9, y: 0.9 }, { x: 0.1, y: 0.9 }], rooms: [{ name: "Hall", x: 0.3, y: 0.5 }] } : {}) });
  try {
    const { data: { id } } = await t.call("/api/visits", { method: "POST", json: {} });
    assert.deepEqual((await t.call(`/api/visits/${id}/plan`)).data, { has: false, photo: null });
    assert.equal((await t.call(`/api/visits/${id}/twin`)).status, 404);
    const photo = await t.call(`/api/visits/${id}/plan/photo`, { method: "POST", body: fakePhoto("plan"), headers: { "content-type": "image/jpeg" } });
    assert.deepEqual([photo.status, photo.data.guessed, photo.data.corners[0], photo.data.labels], [201, true, [0.1, 0.1], [{ name: "Hall", x: 0.3, y: 0.5 }]]);
    assert.equal((await fetch(`${t.base}/api/visits/${id}/files/${photo.data.file}`)).status, 200);
    const labels = encodeURIComponent(JSON.stringify([{ name: "Hall", x: 0.25, y: 0.5 }, { name: "Meter room", x: 0.75, y: 0.5 }]));
    const made = await t.call(`/api/visits/${id}/plan?width=20&labels=${labels}`, { method: "POST", body: fakePhoto("flat plan"), headers: { "content-type": "image/jpeg" } });
    assert.deepEqual([made.status, made.data.rooms.map((r) => r.name)], [201, ["Hall", "Meter room"]]);
    assert.deepEqual(seen, [["data:image/jpeg;base64,", id]]);

    const twin = await fetch(`${t.base}/api/visits/${id}/twin`);
    const html = await twin.text(), csp = twin.headers.get("content-security-policy");
    const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    assert.equal(inline.length, 2);
    for (const code of inline) assert.ok(csp.includes(`'sha256-${createHash("sha256").update(code).digest("base64")}'`), "each inline script is allowed by its hash");
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /frame-ancestors 'self'/);
    assert.equal(/script-src[^;]*unsafe-inline/.test(csp), false);

    // a pin by hand, linked to the meter photo slot of the checklist
    const pinned = await t.call(`/api/visits/${id}/plan/pin`, { method: "POST", json: { id: "meter-slot", x: 0.75, y: 0.5 } });
    assert.deepEqual(pinned.data.pins.map((p) => [p.id, p.room, p.kind]), [["meter-slot", "room-2", "open"]]);
    assert.equal((await t.call(`/api/visits/${id}/plan/pin`, { method: "POST", json: { id: "nope", x: 0.5, y: 0.5 } })).status, 400);
    await t.call(`/api/visits/${id}/photo?slot=meter-slot`, { method: "POST", body: fakePhoto("meter"), headers: { "content-type": "image/jpeg" } });
    await until(async () => (await t.call(`/api/visits/${id}/plan`)).data.pins[0].kind === "done");
    assert.equal((await fetch(`${t.base}/lib/plan.mjs`)).status, 200);
  } finally { await t.close(); }
});

test("rooms from walls: door openings are closed, walls run on to the edge, and each shut-in space is a room", async () => {
  const { roomsFromWalls, findRooms } = await import("../twin/plan.mjs");
  // a plan cut at its outer walls: one wall down the middle with a door in it, one across the left half that stops short of the edge
  const wallsOnly = `<svg viewBox="0 0 400 200">
    <path fill="#303030" d="M196 0 H204 V70 H196 Z"/><path fill="#303030" d="M196 110 H204 V200 H196 Z"/>
    <path fill="#2f2f30" d="M6 96 H196 V104 H6 Z"/>
    <path fill="#e7e1d7" d="M204 70 H240 V110 H204 Z"/>
  </svg>`;
  const traced = svgPolygons(wallsOnly);
  assert.deepEqual(traced.dark, [true, true, true, false]);
  const rooms = roomsFromWalls(traced);
  assert.equal(rooms.length, 3);                                           // top left, bottom left, and the right half
  assert.deepEqual(rooms.map((r) => Math.round(area(r) / 800)), [24, 49, 24]);
  assert.equal(findRooms(traced).length, 3);
  assert.equal(findRooms(svgPolygons(SVG)).length, 2);                      // no light and dark walls to go by: the room shapes are used
});

test("server: rooms and doorways read off the plan by the vision model are what the model is built from", async () => {
  // two rooms side by side, read as rectangles, with a doorway in the wall between them
  const read = { rooms: [{ name: "Kitchen", x0: 0.05, y0: 0.1, x1: 0.48, y1: 0.9 }, { name: "Hall", x0: 0.5, y0: 0.1, x1: 0.95, y1: 0.9 }, { name: "Speck", x0: 0.1, y0: 0.1, x1: 0.11, y1: 0.11 }],
    doors: [{ x0: 0.47, y0: 0.45, x1: 0.51, y1: 0.55 }] };
  const t = await startApp({ vectorise: async () => cleanSvg(SVG), generate: async ({ schema }) => (schema.properties.doors ? read : {}) });
  try {
    const { data: { id } } = await t.call("/api/visits", { method: "POST", json: {} });
    const made = await t.call(`/api/visits/${id}/plan?width=10`, { method: "POST", body: fakePhoto("flat plan"), headers: { "content-type": "image/jpeg" } });
    assert.deepEqual([made.status, made.data.rooms.map((r) => r.name)], [201, ["Kitchen", "Hall"]]);   // the speck is too small to be a room
    assert.deepEqual([made.data.doorways.read, made.data.doorways.fromWalls, made.data.doorways.inWalls], [true, 1, 1]);
    // the vision model gives nothing: the traced walls are used instead
    const t2 = await startApp({ vectorise: async () => cleanSvg(SVG), generate: async () => ({}) });
    try {
      const { data: { id: other } } = await t2.call("/api/visits", { method: "POST", json: {} });
      const traced = await t2.call(`/api/visits/${other}/plan?width=10`, { method: "POST", body: fakePhoto("flat plan"), headers: { "content-type": "image/jpeg" } });
      assert.deepEqual([traced.status, traced.data.doorways.read], [201, false]);
    } finally { await t2.close(); }
  } finally { await t.close(); }
});

test("server: with a figure writer the model is built in the background, and the quick reading is used when writing fails", async () => {
  const { forTheApp, checkFigure } = await import("../twin/author.mjs");
  const written = { title: "Two rooms", units: "m", parts: [
    { id: "hall", name: "Hall", role: "Entrance.", labelAt: { x: 2, y: 1.5, z: 1 }, solids: [{ shape: "box", x: 0, y: 0, z: 0, w: 4, d: 3, h: 0.05, look: "floor" }] },
    { id: "kitchen", name: "Kitchen", role: "Cooking.", solids: [{ shape: "box", x: 4.12, y: 0, z: 0, w: 3.88, d: 3, h: 0.05, look: "floor" }] },
    { id: "walls", name: "Walls", role: "Walls.", solids: [{ shape: "box", x: 4, y: 0, z: 0.05, w: 0.12, d: 1, h: 2.5, look: "wall" }, { shape: "box", x: 4, y: 2, z: 0.05, w: 0.12, d: 1, h: 2.5, look: "wall" }] }] };
  assert.equal(checkFigure(written).ok, true);
  let fail = false;
  const t = await startApp({ vectorise: async () => cleanSvg(SVG), authorPlan: async ({ title }) => { await new Promise((r) => setTimeout(r, 50)); if (fail) throw new Error("no figure"); return forTheApp(written, { title }); } });
  try {
    const post = async () => { const { data: { id } } = await t.call("/api/visits", { method: "POST", json: { name: "Flat" } }); return [id, await t.call(`/api/visits/${id}/plan?width=8`, { method: "POST", body: fakePhoto("flat plan"), headers: { "content-type": "image/jpeg" } })]; };
    const [id, sent] = await post();
    assert.deepEqual([sent.status, sent.data], [202, { building: true }]);
    assert.equal((await t.call(`/api/visits/${id}/plan`)).data.build.state, "building");
    const plan = await until(async () => { const p = (await t.call(`/api/visits/${id}/plan`)).data; return p.has && p; });
    assert.deepEqual(plan.rooms.map((r) => [r.id, r.name]), [["room-1", "Hall"], ["room-2", "Kitchen"]]);   // walls are not a room
    assert.equal((await t.call(`/api/visits/${id}/twin`)).status, 200);
    fail = true;
    const [other] = await post();
    const fallback = await until(async () => { const p = (await t.call(`/api/visits/${other}/plan`)).data; return p.has && p; });
    assert.ok(fallback.rooms.length >= 1);
  } finally { await t.close(); }
});
