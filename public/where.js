// "Where you are": the map of the house with the person on it, in the installer's view.
// A tap on the map says "I am here"; a second one says which way you face; from there the phone can
// follow you, with its camera or by counting steps. The sample walk shows the moving dot without a device.
import { el, api } from "./dom.js";
import { mountMap, whereText, reasonText, alertText } from "./map.js";
import { walkSteps, headingBetween } from "./pose.js";
import { can, followSteps, followCamera } from "./locate.js";

/**
 * Puts the map into `box` if the visit has a plan. Returns null without one, else
 * {onPosition(position), refresh(), stop()}.
 */
export async function mountWhere(box, visitId) {
  box.replaceChildren();
  box.hidden = true;
  let plan;
  try { plan = await api(`/api/visits/${encodeURIComponent(visitId)}/plan`); } catch { return null; }
  if (!plan.has) return null;

  const status = el("div", { class: "note", "aria-live": "polite" }), holder = el("div", { class: "map-box" }), tools = el("div", { class: "row" }), hint = el("div", { class: "note" });
  const why = el("div", { class: "note why-here" }), warn = el("div", { class: "risk", role: "alert", hidden: true });
  const tell = (position) => {
    why.textContent = reasonText(position);
    if (position?.alert?.length) { warn.textContent = alertText(position); warn.hidden = false; }
  };
  const say = (text) => { status.textContent = text; };
  const last = plan.position?.last;
  const start = { x: last?.x ?? null, y: last?.y ?? null, heading: last?.heading_deg ?? 0 };
  let walking = null, following = null, askFacing = false;

  const send = async (position) => {
    try { return await api(`/api/visits/${encodeURIComponent(visitId)}/position`, { method: "POST", json: position }); }
    catch (error) { if (!(error instanceof TypeError)) say(error.message); return null; } // offline: the dot just does not move for the others
  };
  const map = mountMap(holder, plan.outline, { onTap: (place) => {
    if (following) return; // while the phone is followed, the map is not a button
    stopWalk();
    if (askFacing && start.x != null) { // the second tap: which way you face
      askFacing = false;
      start.heading = headingBetween(start, place);
      send({ x: start.x, y: start.y, heading_deg: start.heading, source: "tap" });
      hint.textContent = "Start set. Now the phone can follow you.";
    } else {
      start.x = place.x; start.y = place.y;
      send({ ...place, heading_deg: start.heading, source: "tap" });
      hint.textContent = "To be followed, also say which way you face.";
    }
    buttons();
  } });
  map.setPins(plan.pins);
  map.setPosition(last, plan.position?.trail);
  say(whereText(last) || "Tap the map where you are standing.");

  // ---- the sample walk ----
  function stopWalk() { if (walking) { clearTimeout(walking.timer); walking = null; buttons(); } }
  async function playWalk() {
    if (walking) return stopWalk();
    stopFollowing();
    let sample;
    try { sample = await api("/api/samples/walk"); } catch { sample = null; }
    if (!sample?.waypoints?.length) { say("There is no sample walk on this server."); return; }
    const steps = walkSteps(sample.waypoints, plan.outline, { speed: sample.speed || 0.9, hz: 4 });
    const run = (walking = { timer: 0 });
    buttons();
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

  // ---- being followed ----
  function stopFollowing() { if (following) { following.stop(); following = null; buttons(); } }
  async function follow(kind) {
    stopWalk(); stopFollowing();
    try {
      const report = (position) => { map.setPosition({ ...position, room: null }); send(position); };
      following = kind === "camera" ? await followCamera(start, report, { overlay: box, onEnd: () => { following = null; buttons(); } }) : await followSteps(start, plan.outline, report, { rooms: plan.outline.rooms });
      hint.textContent = kind === "camera" ? "Following you with the camera. Hold the phone up as you walk." : "Following you by your steps. Hold the phone in front of you, pointing where you walk.";
    } catch (error) { following = null; hint.textContent = error.message || "The phone could not be followed."; }
    buttons();
  }

  let cameraOk = false;
  can.camera().then((ok) => { cameraOk = ok; buttons(); });
  function buttons() {
    const button = (text, onclick, more = {}) => el("button", { class: "btn ghost act", type: "button", onclick, text, ...more });
    const ready = start.x != null;
    tools.replaceChildren(...[
      following ? button("Stop following", stopFollowing) : null,
      !following && ready ? button(askFacing ? "Now tap where you are looking" : "Set which way I face", () => { askFacing = !askFacing; hint.textContent = askFacing ? "Tap a spot on the map in the direction you are facing." : ""; buttons(); }) : null,
      !following && ready && cameraOk ? button("Follow me with the camera", () => follow("camera")) : null,
      !following && ready && can.steps() ? button("Follow me by my steps", () => follow("steps")) : null,
      !following ? button(walking ? "Stop the walk" : "Play sample walk", playWalk) : null,
      !following ? button("Hide me", () => { stopWalk(); start.x = start.y = null; send({ clear: true }); buttons(); }) : null].filter(Boolean));
  }
  buttons();
  tell(last);
  box.replaceChildren(el("h2", { class: "part", text: "Where you are" }), holder, warn, status, why, hint, tools);
  box.hidden = false;
  map.redraw();

  return {
    plan, map,
    onPosition(position) {
      map.setPosition(position);
      say(whereText(position) || "Tap the map where you are standing.");
      tell(position);
      if (position?.cleared) warn.hidden = true;
      // what was said or photographed knows better than counted steps: the step counter goes on from there
      if (position && ["conversation", "photo"].includes(position.source)) { start.x = position.x; start.y = position.y; following?.moveTo?.(position); }
    },
    async refresh() { try { const next = await api(`/api/visits/${encodeURIComponent(visitId)}/plan`); if (next.has) map.setPins(next.pins); } catch { /* keeps the old pins */ } },
    stop() { stopWalk(); stopFollowing(); map.stop(); },
  };
}
