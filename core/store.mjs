// Visits on disk. A visit is a folder data/visits/<id>/ with visit.json and its files.
// visit.json lists the sources in the order they came in: transcript lines, messages and photos, each
// with its time and where it came from. Everything the checklist shows is worked out from these sources.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const FILE = /^[a-f0-9]{20}\.(jpg|png|webp|webm|ogg|wav|mp3|m4a|txt)$/;
const fail = (status, message) => Object.assign(new Error(message), { status, plain: true });
const cut = (text, max) => String(text ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, max);

/** "Name: what was said" lines, or plain lines, -> [{speaker, text}]. With `named` false a leading "Name:" stays part of the text. */
export function parseLines(text, speaker = "Speaker 1", named = true) {
  const out = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = named && line.match(/^(?:\[[^\]]{1,20}\]\s*)?([A-Za-z][\w .'-]{0,30}):\s+(.+)$/);
    out.push(m ? { speaker: m[1].trim(), text: m[2] } : { speaker, text: line });
  }
  return out;
}

export function createStore({ dir = join("data", "visits"), seedDir = null, now = () => Date.now() } = {}) {
  const visits = new Map();
  const pathOf = (id, ...rest) => join(dir, id, ...rest);
  const save = (visit) => {
    mkdirSync(pathOf(visit.id), { recursive: true });
    const tmp = pathOf(visit.id, "visit.json.tmp");
    writeFileSync(tmp, JSON.stringify(visit, null, 1));
    renameSync(tmp, pathOf(visit.id, "visit.json"));
    visits.set(visit.id, visit);
    return visit;
  };
  const lastSeconds = (visit) => visit.sources.reduce((max, s) => Math.max(max, s.timeSeconds ?? 0), 0);
  // seconds into the visit for a new source: the time since the visit began, and always after the last source
  const stamp = (visit) => +Math.max(lastSeconds(visit) + 1, (now() - visit.startedAt) / 1000).toFixed(3);
  const push = (visit, source) => {
    const full = { id: `s${visit.next++}`, at: new Date(now()).toISOString(), ...source };
    visit.sources.push(full);
    return full;
  };

  function load() {
    mkdirSync(dir, { recursive: true });
    for (const name of readdirSync(dir)) {
      const file = pathOf(name, "visit.json");
      if (ID.test(name) && existsSync(file)) { try { visits.set(name, JSON.parse(readFileSync(file, "utf8"))); } catch { /* an unreadable visit is skipped */ } }
    }
    if (!seedDir || !existsSync(seedDir)) return;
    for (const f of readdirSync(seedDir).filter((f) => /^transcript-[a-z0-9-]+\.json$/.test(f)).sort()) { // first start: the recorded visits
      const id = f.slice(0, -5);
      if (visits.has(id)) continue;
      const transcript = JSON.parse(readFileSync(join(seedDir, f), "utf8"));
      const visit = { id, name: transcript.meetingName || id, createdAt: new Date(now()).toISOString(), startedAt: now(), seeded: true, phone: null, next: 1, sources: [] };
      for (const s of transcript.segments) push(visit, { kind: "line", origin: "transcript", timeSeconds: s.timeSeconds, speaker: s.speaker, text: s.text });
      visit.startedAt = now() - lastSeconds(visit) * 1000;
      save(visit);
    }
  }
  load();

  const get = (id) => { if (!ID.test(String(id)) || !visits.has(id)) throw fail(404, "Unknown visit."); return visits.get(id); };

  return {
    dir,
    list: () => [...visits.values()].sort((a, b) => (a.seeded === b.seeded ? a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id) : a.seeded ? -1 : 1)).map((v) => ({ id: v.id, name: v.name, sources: v.sources.length, seeded: !!v.seeded })),
    get,
    has: (id) => ID.test(String(id)) && visits.has(id),
    create({ name, phone = null } = {}) {
      const id = randomBytes(6).toString("hex");
      return save({ id, name: cut(name, 120) || "New visit", createdAt: new Date(now()).toISOString(), startedAt: now(), seeded: false, phone: phone ? cut(phone, 20).replace(/[^\d+]/g, "") : null, next: 1, sources: [] });
    },
    /** The newest visit linked to this phone number, or null. */
    byPhone(number) {
      const digits = (n) => String(n ?? "").replace(/\D/g, "").replace(/^00/, "");
      const wanted = digits(number);
      if (wanted.length < 8) return null;
      return [...visits.values()].filter((v) => v.phone && digits(v.phone) === wanted).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] || null;
    },
    /** The visit whose homeowner link has this token hash, or null. */
    byLink(tokenHash) { return [...visits.values()].find((v) => v.link?.tokenHash === tokenHash) || null; },
    update(id, patch) { const visit = get(id); Object.assign(visit, patch); return save(visit); },
    /** One line or many. `lines` is [{speaker, text, timeSeconds?}]; lines without a time are stamped in order. */
    addLines(id, lines, { origin = "typed", kind = "line", extra = {} } = {}) {
      const visit = get(id), added = [];
      for (const l of lines) {
        const text = cut(l.text, 2000);
        if (!text) continue;
        const given = Number.isFinite(l.timeSeconds) && l.timeSeconds > lastSeconds(visit) ? +Number(l.timeSeconds).toFixed(3) : null;
        added.push(push(visit, { kind, origin, timeSeconds: given ?? stamp(visit), speaker: cut(l.speaker, 40) || "Speaker 1", text, ...extra, ...(l.extra || {}) }));
      }
      if (!added.length) throw fail(400, "There is no text in this request.");
      save(visit);
      return added;
    },
    /** Saves the bytes under a generated name and adds a source for them. `type` comes from sniffing the bytes. */
    addFile(id, buf, type, { origin = "upload", extra = {} } = {}) {
      const visit = get(id), file = `${randomBytes(10).toString("hex")}.${type.ext}`;
      mkdirSync(pathOf(id), { recursive: true });
      writeFileSync(pathOf(id, file), buf);
      const source = push(visit, { kind: type.kind, origin, timeSeconds: stamp(visit), file, mime: type.mime, bytes: buf.length, ...extra });
      save(visit);
      return source;
    },
    /** The path of a stored file, or null. Only names this store generated are ever looked up. */
    filePath(id, name) {
      if (!ID.test(String(id)) || !FILE.test(String(name))) return null;
      const visit = visits.get(id);
      if (!visit || !visit.sources.some((s) => s.file === name) && !Object.values(visit.signatures || {}).some((s) => s.file === name) && visit.planPhoto?.file !== name) return null;
      const path = pathOf(id, name);
      return existsSync(path) ? path : null;
    },
    readFile(id, name) { const path = this.filePath(id, name); return path ? readFileSync(path) : null; },
    writeExtra(id, buf, ext) { const file = `${randomBytes(10).toString("hex")}.${ext}`; mkdirSync(pathOf(id), { recursive: true }); writeFileSync(pathOf(id, file), buf); return file; },
  };
}

/** The conversation of a visit, in time order: lines and messages, each still knowing its source. */
export function transcriptOf(visit) {
  const segments = visit.sources.filter((s) => (s.kind === "line" || s.kind === "message") && s.text)
    .map((s) => ({ timeSeconds: s.timeSeconds, speaker: s.speaker, text: s.text, origin: s.origin, sourceId: s.id, ...(s.kind === "message" ? { message: true, at: s.sentAt || s.at } : {}) }))
    .sort((a, b) => a.timeSeconds - b.timeSeconds);
  return { meetingName: visit.name, segments };
}

export const photosOf = (visit) => visit.sources.filter((s) => s.kind === "photo");
