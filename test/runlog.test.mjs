// The run log: rows per model call and per result change, to a file or to ClickHouse, and the stats made from them.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRunLog } from "../core/runlog.mjs";
import { fakeDecide } from "./fake.mjs";
import { startApp, tempDirs } from "./helpers.mjs";

test("without ClickHouse the rows go to a file, and the totals survive a restart", async () => {
  const dirs = tempDirs();
  try {
    const file = join(dirs.root, "out", "log.jsonl");
    const log = createRunLog({ file, now: () => Date.parse("2026-11-28T10:00:00.123Z") });
    assert.equal(log.store, "file");
    log.call({ visit: "v1", pass: "whole", model: "gemini-decision-1", ms: 812.4, tokens: 9000, cached: false });
    log.call({ visit: "v1", pass: "passage", model: "gemini-decision-1", ms: 0, tokens: 0, cached: true });
    log.call({ pass: "photo", model: "gemini-decision-1", ms: 300, tokens: 50 });
    log.change({ visit: "v1", version: 2, changed: [{ label: "Tile type", to: "filled" }], blockers: 3, ready: false });
    const rows = readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(rows[0], { kind: "call", at: "2026-11-28 10:00:00.123", visit: "v1", pass: "whole", model: "gemini-decision-1", ms: 812, tokens: 9000, cached: 0 });
    assert.deepEqual(rows[3], { kind: "change", at: "2026-11-28 10:00:00.123", visit: "v1", version: 2, changed: 1, blockers: 3, ready: 0, items: "Tile type: filled" });
    const expected = { v1: { requests: 1, cached: 1, ms: 812, tokens: 9000, changes: 1 }, "": { requests: 1, cached: 0, ms: 300, tokens: 50, changes: 0 } };
    assert.deepEqual(await log.totals(), expected);
    assert.deepEqual(await createRunLog({ file }).totals(), expected);          // read back from the file
  } finally { dirs.cleanup(); }
});

test("with ClickHouse the rows are inserted over HTTP, and a failure falls back to the file", async () => {
  const dirs = tempDirs();
  try {
    const file = join(dirs.root, "log.jsonl"), calls = [];
    let down = false;
    const fetchImpl = async (url, init) => {
      if (down) return new Response("no", { status: 503 });
      const sql = new URL(url).searchParams.get("query");
      calls.push({ sql, body: init.body, user: init.headers["x-clickhouse-user"], key: init.headers["x-clickhouse-key"] });
      if (sql.startsWith("SELECT visit, countIf")) return Response.json({ data: [{ visit: "v1", requests: "2", cached: "5", ms: "1500", tokens: "12000" }] });
      if (sql.startsWith("SELECT visit, count()")) return Response.json({ data: [{ visit: "v1", changes: "3" }] });
      return new Response("");
    };
    const log = createRunLog({ clickhouseUrl: "https://ch.example:8443/", user: "kiebitz", password: "pw", file, fetchImpl, flushMs: 5 });
    assert.equal(log.store, "clickhouse");
    log.call({ visit: "v1", pass: "whole", model: "m", ms: 10, tokens: 5 });
    log.change({ visit: "v1", version: 1, changed: [], blockers: 0, ready: true });
    assert.deepEqual(await log.totals(), { v1: { requests: 2, cached: 5, ms: 1500, tokens: 12000, changes: 3 } });
    assert.equal(calls.filter((c) => c.sql.startsWith("CREATE TABLE IF NOT EXISTS")).length, 2);
    const insert = calls.find((c) => c.sql === "INSERT INTO kiebitz_calls FORMAT JSONEachRow");
    assert.deepEqual([insert.user, insert.key, Object.keys(JSON.parse(insert.body)).sort()], ["kiebitz", "pw", ["at", "cached", "model", "ms", "pass", "tokens", "visit"]]);
    assert.ok(calls.some((c) => c.sql === "INSERT INTO kiebitz_changes FORMAT JSONEachRow"));
    // ClickHouse goes away: nothing is lost, and the totals come from memory
    down = true;
    const quiet = console.error; console.error = () => {};
    try {
      log.call({ visit: "v1", pass: "line", model: "m", ms: 20, tokens: 1 });
      await log.flush();
      assert.equal(JSON.parse(readFileSync(file, "utf8").trim()).pass, "line");
      assert.deepEqual(await log.totals(), { v1: { requests: 2, cached: 0, ms: 30, tokens: 6, changes: 1 } });
    } finally { console.error = quiet; }
  } finally { dirs.cleanup(); }
});

test("server: after a visit has run, the stats give the request count, the time and the score", async () => {
  const dirs = tempDirs(), answersDir = join(dirs.root, "answers");
  mkdirSync(answersDir, { recursive: true });
  writeFileSync(join(answersDir, "visit-1.json"), JSON.stringify({ visit: "transcript-1", items: { tile: { label: "Tile type", type: "radio", expected: null, timeSeconds: null }, pitch: { label: "Roof pitch", type: "text", expected: null, timeSeconds: null } } }));
  const runlog = createRunLog({ file: join(dirs.root, "log.jsonl") });
  const decide = (input, questions, info = {}) => { runlog.call({ ...info, model: "stand-in", ms: 40, tokens: 100, cached: false }); return fakeDecide(input, questions); };
  const t = await startApp({ runlog, decide, answersDir });
  try {
    const before = (await t.call("/api/stats")).data;
    assert.deepEqual([before.store, before.visits.map((v) => [v.visit, v.requests, v.score])], ["file", [["transcript-1", 0, null]]]);
    await t.call("/api/visits/transcript-1");
    await t.call("/api/visits/transcript-1/text", { method: "POST", json: { text: "The roof is pantile.", speaker: "Installer" } });
    const stats = await (async () => { for (;;) { const s = (await t.call("/api/stats")).data; if (s.visits[0].changes >= 2) return s; await new Promise((r) => setTimeout(r, 20)); } })();
    const mine = stats.visits[0];
    assert.ok(mine.requests >= 2 && mine.seconds > 0 && mine.tokens >= 200, "requests, time and tokens are counted");
    assert.deepEqual(mine.score, { items: 2, correct: 1, wrong: 0, leftOpen: 0, filledNotStated: 1, quoteOnLine: 0, quoteOf: 0 });   // the tile is now filled although the key says it was not said
    assert.equal(stats.total.requests, mine.requests);
  } finally { await t.close(); dirs.cleanup(); }
});
