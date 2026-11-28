// Shared by the tests: a tiny template, a temp folder, and the app on a free port with stand-in models.
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../server.mjs";
import { fakeDecide, fakeGenerate } from "./fake.mjs";

export const template = { type: "h360Offer", blocks: [{ name: "House", textColor: "#000", backgroundColor: "#fff", segments: [
  { name: "Roof", textColor: "#000", backgroundColor: "#fff", items: [
    { id: "tile", type: "Radio", title: "Tile type", description: "", required: true, isDropdown: false, parts: [{ id: "pan", text: "Pantile" }, { id: "flat", text: "Flat tile" }] },
    { id: "pitch", type: "Freetext", title: "Roof pitch", description: "", required: false, rows: 1, isSingleLine: true },
    { id: "roof-photo", type: "Image", title: "Roof", description: "", parts: [{ id: "roof-slot", title: "Roof surfaces", description: "", required: true, maxAttachments: 3, allowedAttachmentType: "Image" }] },
    { id: "sig", type: "Signature", title: "Signature", description: "", required: true, locksSegment: true, signingPersonType: "User" },
  ] },
  { name: "Cellar", textColor: "#000", backgroundColor: "#fff", items: [
    { id: "meter-no", type: "Freetext", title: "Meter number", description: "", required: false, rows: 1, isSingleLine: true },
    { id: "meter-photo", type: "Image", title: "Meter", description: "", parts: [{ id: "meter-slot", title: "Meter 1.8.0 (readable meter number and reading)", description: "", required: false, maxAttachments: 3, allowedAttachmentType: "Image" }] },
    { id: "quality", type: "Checkbox", title: "Photo quality check", description: "", parts: [{ id: "q1", text: "No reflections", required: false }] },
  ] },
] }] };

export const seedTranscript = { meetingName: "Recorded visit", segments: ["Hello.", "Come in.", "Coffee?"].map((text, i) => ({ timeSeconds: i * 10 + 1, speaker: i % 2 ? "Speaker 2" : "Speaker 1", text })) };

export function tempDirs() {
  const root = mkdtempSync(join(tmpdir(), "kiebitz-"));
  const dataDir = join(root, "reonic"), visitsDir = join(root, "visits");
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "checklist.example.en.json"), JSON.stringify(template));
  writeFileSync(join(dataDir, "transcript-1.json"), JSON.stringify(seedTranscript));
  return { root, dataDir, visitsDir, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/** The app on 127.0.0.1 with stand-in models. `more` is passed to createApp. */
export async function startApp(more = {}) {
  const dirs = tempDirs();
  const app = createApp({ decide: fakeDecide, generate: fakeGenerate, dataDir: dirs.dataDir, visitsDir: dirs.visitsDir, samplesDir: dirs.root + "/samples", ...more });
  const server = createServer(app);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, { method = "GET", json, body, headers = {} } = {}) => {
    const res = await fetch(base + path, { method, headers: { ...(json ? { "content-type": "application/json" } : {}), ...headers }, body: json ? JSON.stringify(json) : body });
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  };
  const close = async () => { server.closeAllConnections?.(); await new Promise((done) => server.close(done)); dirs.cleanup(); };
  return { app, base, call, close, dirs };
}

/** Waits until `check()` is truthy, or fails after a while. */
export async function until(check, ms = 4000) {
  const end = Date.now() + ms;
  for (;;) { const value = await check(); if (value) return value; if (Date.now() > end) throw new Error("timed out"); await new Promise((r) => setTimeout(r, 20)); }
}

// the smallest files that pass for a photo
export const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]), Buffer.from("JFIF\0"), Buffer.alloc(32)]);
export const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
