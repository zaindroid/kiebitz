// Hardening: rate limits on POST routes, body limits, plain errors, and no secrets in the repository.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createLimiter } from "../server.mjs";
import { startApp } from "./helpers.mjs";

test("rate limit: so many requests a minute per address and group, then a wait", () => {
  let clock = 0;
  const limit = createLimiter({ windowMs: 60000, now: () => clock });
  assert.deepEqual([1, 2, 3, 4].map(() => limit("1.2.3.4", "post", 3)), [0, 0, 0, 60]);
  assert.equal(limit("5.6.7.8", "post", 3), 0);              // another address has its own count
  assert.equal(limit("1.2.3.4", "code", 3), 0);              // and so has another group of routes
  clock = 59000;
  assert.equal(limit("1.2.3.4", "post", 3), 1);
  clock = 60001;
  assert.equal(limit("1.2.3.4", "post", 3), 0);              // a new minute
});

test("server: POST routes are limited per address, GET is not", async () => {
  const t = await startApp({ perMinute: { post: 3, code: 1 } });
  try {
    const post = () => t.call("/api/visits", { method: "POST", json: { name: "x" } });
    assert.deepEqual([(await post()).status, (await post()).status, (await post()).status], [201, 201, 201]);
    const fourth = await post();
    assert.deepEqual([fourth.status, fourth.data.error], [429, "Too many requests. Please wait a moment and try again."]);
    assert.ok(Number(fourth.headers.get("retry-after")) >= 1);
    assert.equal((await t.call("/api/visits")).status, 200);
    // the routes that send or check a code have their own, tighter count
    assert.equal((await t.call("/api/h/" + "a".repeat(32) + "/code", { method: "POST" })).status, 404);
    assert.equal((await t.call("/api/h/" + "a".repeat(32) + "/code", { method: "POST" })).status, 429);
  } finally { await t.close(); }
});

test("server: an unexpected failure is answered with a plain sentence, never a stack", async () => {
  const quiet = console.error; console.error = () => {};
  const t = await startApp({ decide: async () => { throw new Error("secret detail at /srv/app/core/decide.mjs:12"); } });
  try {
    const { data: { id } } = await t.call("/api/visits", { method: "POST", json: {} });
    await t.call(`/api/visits/${id}/text`, { method: "POST", json: { text: "The roof is pantile." } });
    await new Promise((r) => setTimeout(r, 100));
    t.app.engine.forget(id);
    const res = await t.call(`/api/visits/${id}`);
    assert.equal(res.status, 500);
    assert.deepEqual(res.data, { error: "Something went wrong while working on this request." });
    const huge = await t.call("/api/visits", { method: "POST", body: "{" + " ".repeat(300 * 1024) + "}", headers: { "content-type": "application/json" } });
    assert.equal(huge.status, 413);
    for (const header of ["x-content-type-options", "content-security-policy", "referrer-policy", "x-frame-options"]) assert.ok(res.headers.get(header), header);
    assert.equal(/unsafe-inline|unsafe-eval/.test(res.headers.get("content-security-policy")), false);
  } finally { console.error = quiet; await t.close(); }
});

test("repository: no key value from .env is in any tracked file, and the pages have no inline scripts or styles", () => {
  for (const page of ["index.html", "visit.html", "home.html", "plan.html", "start.html"]) {
    const html = readFileSync(new URL(`../public/${page}`, import.meta.url), "utf8");
    assert.equal(/<script(?![^>]*\bsrc=)[^>]*>/.test(html), false, `${page} has an inline script`);
    assert.equal(/\sstyle=|<style\b|\son[a-z]+=/.test(html), false, `${page} has inline style or an event attribute`);
  }
  for (const file of ["app.js", "visit.js", "home.js", "plan.js", "start.js", "icons.js", "twin.js", "dom.js", "open.js", "providers.js", "queue.js", "audio.js", "map.js", "where.js", "pose.js", "locate.js"]) {
    assert.equal(/\.innerHTML|\.outerHTML|insertAdjacentHTML|document\.write/.test(readFileSync(new URL(`../public/${file}`, import.meta.url), "utf8")), false, `${file} builds markup from text`);
  }
  const env = new URL("../.env", import.meta.url);
  if (!existsSync(env)) return; // nothing to compare with on a machine without keys
  const secrets = readFileSync(env, "utf8").split(/\r?\n/).map((line) => line.match(/^\s*([A-Z0-9_]*(?:KEY|SECRET|PASSWORD|TOKEN)[A-Z0-9_]*)\s*=\s*"?([^"#\s]+)"?/)).filter((m) => m && m[2].length >= 8 && !/PATH$/.test(m[1]));
  const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: new URL("..", import.meta.url), encoding: "utf8" }).split("\0").filter(Boolean);
  for (const file of tracked) {
    const body = readFileSync(new URL(`../${file}`, import.meta.url));
    for (const [, name, value] of secrets) assert.equal(body.includes(value), false, `${file} contains the value of ${name}`);
  }
});
