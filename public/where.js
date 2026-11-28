// "Where you are": the map of the house with the person on it, in the installer's view.
// A tap on the map says "I am here". The sample walk shows the moving dot without a device.
import { el, api } from "./dom.js";
import { mountMap, whereText } from "./map.js";
import { walkSteps } from "./pose.js";

/**
 * Puts the map into `box` if the visit has a plan. Returns null without one, else
 * {onPosition(position), refresh(), stop()}. `send(position)` posts a position and may throw when offline.
 */
export async function mountWhere(box, visitId) {
  box.replaceChildren();
  box.hidden = true;
  let plan;
  try { plan = await api(`/api/visits/${encodeURIComponent(visitId)}/plan`); } catch { return null; }
  if (!plan.has) return null;

  const status = el("div", { class: "note", "aria-live": "polite" }), holder = el("div", { class: "map-box" }), tools = el("div", { class: "row" });
  const say = (text) => { status.textContent = text; };
  let walking = null;
  const send = async (position) => {
    try { return await api(`/api/visits/${encodeURIComponent(visitId)}/position`, { method: "POST", json: position }); }
    catch (error) { if (!(error instanceof TypeError)) say(error.message); return null; }
  };
  const map = mountMap(holder, plan.outline, { onTap: (place) => { stopWalk(); send({ ...place, source: "tap" }); } });
  map.setPins(plan.pins);
  map.setPosition(plan.position?.last, plan.position?.trail);
  say(whereText(plan.position?.last) || "Tap the map where you are standing.");

  function stopWalk() { if (walking) { clearTimeout(walking.timer); walking = null; walkButton.textContent = "Play sample walk"; } }
  async function playWalk() {
    if (walking) return stopWalk();
    let sample;
    try { sample = await api("/api/samples/walk"); } catch { sample = null; }
    if (!sample?.waypoints?.length) { say("There is no sample walk on this server."); return; }
    const steps = walkSteps(sample.waypoints, plan.outline, { speed: sample.speed || 0.9, hz: 4 });
    const run = (walking = { timer: 0 });
    walkButton.textContent = "Stop the walk";
    let i = 0;
    const next = async () => {
      if (walking !== run) return;
      if (i >= steps.length) return stopWalk();
      const { t, ...position } = steps[i++];
      await send({ ...position, source: "sample" });
      run.timer = setTimeout(next, 250);
    };
    next();
  }
  const walkButton = el("button", { class: "btn ghost act", type: "button", onclick: playWalk, text: "Play sample walk" });
  tools.append(walkButton, el("button", { class: "btn ghost act", type: "button", text: "Hide me", onclick: () => { stopWalk(); send({ clear: true }); } }));
  box.replaceChildren(el("h2", { class: "part", text: "Where you are" }), holder, status, tools);
  box.hidden = false;
  map.redraw();

  return {
    plan, map, tools, say, send, stopWalk,
    onPosition(position) { map.setPosition(position); say(whereText(position) || "Tap the map where you are standing."); },
    async refresh() { try { const next = await api(`/api/visits/${encodeURIComponent(visitId)}/plan`); if (next.has) map.setPins(next.pins); } catch { /* keeps the old pins */ } },
    stop() { stopWalk(); map.stop(); },
  };
}
