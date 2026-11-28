// Keeps the result of every visit up to date. After each new source the result is worked out again
// (the cache makes everything that did not change free) and whoever is listening is told what changed.
//
// The closed answers come first; free-text values take longer, so they follow in a second update.
import { flatten } from "./checklist.mjs";
import { runVisit } from "./visit.mjs";
import { readValues } from "./values.mjs";
import { changes } from "./live.mjs";
import { transcriptOf } from "./store.mjs";

const slim = (result) => ({ ...result, tasks: Object.fromEntries(Object.entries(result.tasks).map(([id, { votes, whole, ...rest }]) => [id, rest])) });
const noModel = async () => ({});

export function createEngine({ store, template, decide, generate = null, extras = null, onChange = null }) {
  const items = flatten(template), states = new Map();
  const stateOf = (id) => {
    if (!states.has(id)) states.set(id, { version: 0, data: null, running: null, dirty: false, listeners: new Set(), text: null, textKey: null, error: null });
    return states.get(id);
  };

  async function compute(id, st, text) {
    const visit = store.get(id), transcript = transcriptOf(visit), t0 = Date.now();
    const tagged = (input, questions, info = {}) => decide(input, questions, { ...info, visit: id });
    const result = await runVisit({ template, transcript, decide: transcript.segments.length ? tagged : noModel, text, ...(extras ? await extras(visit, { text, transcript }) : {}) });
    return { id, name: visit.name, template, transcript, result: slim(result), seconds: +((Date.now() - t0) / 1000).toFixed(1), sources: visit.sources.length, phone: !!visit.phone };
  }

  function publish(id, st, data) {
    const changed = changes(st.data?.result, data.result);
    for (const [slotId, slot] of Object.entries(data.result.slots || {})) { // photo slots change too
      const old = st.data?.result.slots?.[slotId];
      if (!slot.hidden && (!old || old.state !== slot.state || old.photos.length !== slot.photos.length)) changed.push({ id: slotId, label: slot.label, from: old?.state ?? null, to: slot.state, valueLabel: slot.state === "rejected" ? slot.reason : null });
    }
    const grew = !st.data || st.data.sources !== data.sources;
    for (const [sigId, sig] of Object.entries(data.result.signatures || {})) {
      const old = st.data?.result.signatures?.[sigId];
      if (st.data && (!old || old.state !== sig.state)) changed.push({ id: sigId, label: "Signature", from: old?.state ?? null, to: sig.state, valueLabel: null });
    }
    if (st.data && !changed.length && !grew && JSON.stringify(st.data.result.verdict) === JSON.stringify(data.result.verdict)) return;
    st.version++;
    const first = !st.data;
    st.data = { ...data, version: st.version };
    const event = { version: st.version, changed: first ? [] : changed, sources: data.sources };
    onChange?.({ visit: id, ...event, ready: data.result.verdict.ready, blockers: data.result.verdict.blockers.length });
    for (const listener of st.listeners) { try { listener(event); } catch { /* a closed connection */ } }
  }

  async function work(id, st, quickFirst) {
    do {
      st.dirty = false;
      const transcript = transcriptOf(store.get(id)), key = transcript.segments.map((s) => s.sourceId).join(",");
      const stale = !!generate && key !== st.textKey;
      if (!stale || quickFirst) publish(id, st, await compute(id, st, st.text));
      if (stale) {
        const tagged = (input, questions, info = {}) => decide(input, questions, { ...info, visit: id });
        st.text = await readValues({ items, transcript, decide: tagged, generate: (request) => generate({ ...request, info: { ...request.info, visit: id } }) });
        st.textKey = key;
        publish(id, st, await compute(id, st, st.text));
      }
    } while (st.dirty);
  }

  /** Work the visit out again in the background. Calls made while it is running are folded into one more run. */
  function touch(id) {
    const st = stateOf(id);
    if (st.running) { st.dirty = true; return st.running; }
    st.running = work(id, st, !!st.data).then(() => { st.error = null; }, (error) => { st.error = error; console.error(error.message || error); }).finally(() => { st.running = null; });
    return st.running;
  }

  return {
    touch,
    /** The current result. The first call for a visit waits until it has been worked out completely. */
    async get(id) {
      store.get(id);
      const st = stateOf(id);
      if (!st.data) { await touch(id); if (!st.data) throw st.error || new Error("The visit could not be worked out."); }
      return st.data;
    },
    peek: (id) => states.get(id)?.data || null,
    busy: (id) => !!states.get(id)?.running,
    subscribe(id, listener) { const st = stateOf(id); st.listeners.add(listener); return () => st.listeners.delete(listener); },
    forget(id) { const st = states.get(id); if (st) { st.data = null; st.text = null; st.textKey = null; } },
  };
}
