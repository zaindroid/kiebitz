// The vector model client from twin/plan.mjs, with Node's files and hashing plugged in for its disk cache.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createVectoriser } from "../twin/plan.mjs";

const node = {
  join, exists: existsSync, read: (file) => readFileSync(file, "utf8"),
  hash: (text) => createHash("sha256").update(text).digest("hex").slice(0, 32),
  write: (dir, file, text) => { mkdirSync(dir, { recursive: true }); writeFileSync(file, text); },
};

/** `env` is process.env; keys are read from it and nowhere else. */
export function nodeVectoriser(env, more = {}) {
  return createVectoriser({ baseUrl: env.F13_BASE_URL, apiKey: env.F13_API_KEY, model: env.F13_MODEL || "espresso", node, ...more });
}
