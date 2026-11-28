// The run log: one row per model call (visit, pass, model, ms, tokens, cached) and one per result change.
// With CLICKHOUSE_URL set the rows go to ClickHouse over its HTTP interface; without it they are appended
// to out/log.jsonl. Either way the app works the same, and logging never holds a request up or fails it.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

const CALLS = "kiebitz_calls", CHANGES = "kiebitz_changes";
const TABLES = [
  `CREATE TABLE IF NOT EXISTS ${CALLS} (at DateTime64(3), visit String, pass String, model String, ms UInt32, tokens UInt32, cached UInt8) ENGINE = MergeTree ORDER BY at`,
  `CREATE TABLE IF NOT EXISTS ${CHANGES} (at DateTime64(3), visit String, version UInt32, changed UInt16, blockers UInt16, ready UInt8, items String) ENGINE = MergeTree ORDER BY at`,
];
const blank = () => ({ requests: 0, cached: 0, ms: 0, tokens: 0, changes: 0 });
const stamp = (ms) => new Date(ms).toISOString().replace("T", " ").replace("Z", "");

export function createRunLog({ clickhouseUrl = "", user = "default", password = "", file = "out/log.jsonl", fetchImpl = fetch, now = () => Date.now(), flushMs = 1500 } = {}) {
  const totals = new Map(); // visit id ("" for calls outside a visit) -> totals, kept in memory for /api/stats
  const of = (visit) => { const key = visit || ""; if (!totals.has(key)) totals.set(key, blank()); return totals.get(key); };
  const count = (row) => {
    const t = of(row.visit);
    if (row.kind === "change") t.changes++;
    else if (row.cached) t.cached++;
    else { t.requests++; t.ms += row.ms || 0; t.tokens += row.tokens || 0; }
  };
  const clickhouse = clickhouseUrl ? clickhouseUrl.replace(/\/$/, "") : "";
  const headers = { "x-clickhouse-user": user, ...(password ? { "x-clickhouse-key": password } : {}) };
  const query = async (sql, body) => {
    const res = await fetchImpl(`${clickhouse}/?query=${encodeURIComponent(sql)}`, { method: "POST", headers, body: body ?? "", signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error(`ClickHouse ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return res;
  };

  let ready = null, timer = null, warned = false;
  const waiting = { [CALLS]: [], [CHANGES]: [] };
  const warn = (error) => { if (!warned) { warned = true; console.error(`Run log: ${error.message}. Rows are kept in ${file} instead.`); } };
  const toFile = (row) => { try { mkdirSync(dirname(file), { recursive: true }); appendFileSync(file, JSON.stringify(row) + "\n"); } catch { /* a log that cannot be written must not stop the app */ } };
  async function flush() {
    timer = null;
    for (const table of [CALLS, CHANGES]) {
      const rows = waiting[table].splice(0);
      if (!rows.length) continue;
      try {
        ready ||= (async () => { for (const sql of TABLES) await query(sql); })();
        await ready;
        await query(`INSERT INTO ${table} FORMAT JSONEachRow`, rows.map(({ kind, ...row }) => JSON.stringify(row)).join("\n"));
      } catch (error) { ready = null; warn(error); rows.forEach(toFile); }
    }
  }
  const write = (table, row) => {
    count(row);
    if (!clickhouse) return toFile(row);
    waiting[table].push(row);
    timer ||= setTimeout(flush, flushMs);
    timer.unref?.();
  };

  // without ClickHouse, the totals of earlier runs are read back from the file once
  if (!clickhouse && existsSync(file)) {
    try { for (const line of readFileSync(file, "utf8").split("\n")) if (line) count(JSON.parse(line)); } catch { /* a damaged log only loses old totals */ }
  }

  return {
    store: clickhouse ? "clickhouse" : "file",
    /** One model call. `info` is what the model clients hand to onCall. */
    call({ visit = "", pass = "", model = "", ms = 0, tokens = 0, cached = false }) {
      write(CALLS, { kind: "call", at: stamp(now()), visit: String(visit), pass: String(pass), model: String(model), ms: Math.round(ms) || 0, tokens: Math.round(tokens) || 0, cached: cached ? 1 : 0 });
    },
    /** One change of a visit's result. `event` is what the engine hands to onChange. */
    change({ visit, version, changed = [], blockers = 0, ready: isReady = false }) {
      write(CHANGES, { kind: "change", at: stamp(now()), visit: String(visit), version, changed: changed.length, blockers, ready: isReady ? 1 : 0, items: changed.map((c) => `${c.label}: ${c.to}`).join("; ").slice(0, 1000) });
    },
    flush,
    /** Totals per visit: {visit: {requests, cached, ms, tokens, changes}}. From ClickHouse when it answers, else from memory. */
    async totals() {
      if (clickhouse) {
        try {
          await flush();
          const calls = await (await query(`SELECT visit, countIf(cached = 0) AS requests, countIf(cached = 1) AS cached, sumIf(ms, cached = 0) AS ms, sumIf(tokens, cached = 0) AS tokens FROM ${CALLS} GROUP BY visit FORMAT JSON`)).json();
          const changes = await (await query(`SELECT visit, count() AS changes FROM ${CHANGES} GROUP BY visit FORMAT JSON`)).json();
          const out = {};
          for (const row of calls.data || []) out[row.visit] = { requests: +row.requests, cached: +row.cached, ms: +row.ms, tokens: +row.tokens, changes: 0 };
          for (const row of changes.data || []) (out[row.visit] ||= blank()).changes = +row.changes;
          return out;
        } catch (error) { warn(error); }
      }
      return Object.fromEntries(totals);
    },
  };
}
