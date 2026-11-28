// Following the phone through the house, live. Three ways, best first:
//   camera   the browser's AR tracking (WebXR): the camera and the motion sensors together, to a few centimetres
//   steps    the step counter and the compass: no camera, good to a metre or two
//   tap      a tap on the map
// All of them need a start: where you stand (a tap on the map) and which way you face (a second tap).
// The arithmetic is in pose.js; this file only talks to the sensors.
import { createStepDetector, compassOf, stepWithin, turn, xrHeading, xrToPlan } from "./pose.js";

export const can = {
  steps: () => typeof DeviceMotionEvent !== "undefined" && typeof DeviceOrientationEvent !== "undefined" && window.isSecureContext,
  camera: async () => { try { return !!navigator.xr && (await navigator.xr.isSessionSupported("immersive-ar")); } catch { return false; } },
};

/**
 * Safari on the iPhone asks before a page may read the motion sensors, and only takes the question from
 * a tap. Both questions (motion, and orientation for the compass) are put before anything is awaited,
 * so they both still count as coming from that tap.
 */
function askForSensors() {
  const asks = [typeof DeviceMotionEvent !== "undefined" ? DeviceMotionEvent : null, typeof DeviceOrientationEvent !== "undefined" ? DeviceOrientationEvent : null]
    .filter((kind) => kind && typeof kind.requestPermission === "function").map((kind) => kind.requestPermission());
  return Promise.all(asks).then((answers) => { if (answers.some((a) => a !== "granted")) throw new Error("The phone did not allow its motion sensors to be read. Allow \"Motion & Orientation Access\" for this page and tap again."); });
}

/**
 * `start` is {x, y, heading} on the plan. `report(position)` is called with {x, y, heading_deg, source,
 * accuracy} as the phone moves. Steps only move the dot inside the room it is in (`rooms` are the plan's
 * rooms). Returns {stop(), moveTo(position)}: moveTo puts the dot somewhere else, as when the conversation
 * or a photo has said where the person really is.
 */
export async function followSteps(start, size, report, { stride = 0.7, rooms = [] } = {}) {
  await askForSensors(); // called before anything else, so it still belongs to the tap
  const isStep = createStepDetector();
  let at = { x: start.x, y: start.y }, heading = start.heading, offset = null, alpha0 = null, steps = 0, lastSent = 0;
  const send = (force) => { const now = Date.now(); if (!force && now - lastSent < 400) return; lastSent = now; report({ x: +at.x.toFixed(2), y: +at.y.toFixed(2), heading_deg: +heading.toFixed(0), source: "sensors", accuracy: +(0.5 + steps * 0.05).toFixed(1) }); };
  const onTurn = (event) => {
    const compass = compassOf(event, screen.orientation?.angle || 0);
    if (compass != null) { if (offset == null) offset = compass - start.heading; heading = turn(compass - offset); } // the compass, lined up with the plan at the start
    else if (typeof event.alpha === "number") { if (alpha0 == null) alpha0 = event.alpha; heading = turn(start.heading - (event.alpha - alpha0)); } // no compass: how far the phone has turned since the start
    send(false);
  };
  const onMove = (event) => {
    const a = event.accelerationIncludingGravity;
    if (!a || a.x == null) return;
    if (isStep(Math.hypot(a.x, a.y, a.z), event.timeStamp || Date.now())) {
      const next = stepWithin(rooms, at, heading, stride);
      at = { x: Math.min(size.width, Math.max(0, next.x)), y: Math.min(size.depth, Math.max(0, next.y)) };
      steps++;
      send(true);
    }
  };
  const turnEvent = "ondeviceorientationabsolute" in window ? "deviceorientationabsolute" : "deviceorientation";
  addEventListener(turnEvent, onTurn);
  addEventListener("devicemotion", onMove);
  send(true);
  return {
    stop() { removeEventListener(turnEvent, onTurn); removeEventListener("devicemotion", onMove); },
    moveTo(position) { at = { x: position.x, y: position.y }; steps = 0; }, // a better fix than counting steps: go on from there
  };
}

/**
 * The camera way. Opens an AR session with `overlay` (a page element) shown over the camera picture.
 * With `onFloorPoint` given, the point of the floor at the middle of the screen is reported too, in
 * plan coordinates, for tracing a room's corners. Returns {stop(), floorPoint()}.
 */
export async function followCamera(start, report, { overlay = null, onEnd = null } = {}) {
  const session = await navigator.xr.requestSession("immersive-ar", { requiredFeatures: ["local"], optionalFeatures: ["dom-overlay", "hit-test"], ...(overlay ? { domOverlay: { root: overlay } } : {}) });
  const canvas = document.createElement("canvas"), gl = canvas.getContext("webgl", { xrCompatible: true });
  await gl.makeXRCompatible?.();
  session.updateRenderState({ baseLayer: new XRWebGLLayer(session, gl) });
  const space = await session.requestReferenceSpace("local");
  let hits = null;
  try { hits = await session.requestHitTestSource({ space: await session.requestReferenceSpace("viewer") }); } catch { /* no hit test on this device: tracking still works */ }
  let anchor = null, lastSent = 0, floor = null, ended = false;
  const onFrame = (time, frame) => {
    if (ended) return;
    session.requestAnimationFrame(onFrame);
    gl.bindFramebuffer(gl.FRAMEBUFFER, session.renderState.baseLayer.framebuffer);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); // nothing is drawn: the camera picture shows through
    const pose = frame.getViewerPose(space);
    if (!pose) return;
    const p = pose.transform.position, now = { x: p.x, z: p.z, heading: xrHeading(pose.transform.orientation) };
    anchor ||= { x: start.x, y: start.y, heading: start.heading, xr: now }; // the first pose is the start on the plan
    if (hits) { const hit = frame.getHitTestResults(hits)[0]?.getPose(space); floor = hit ? xrToPlan(anchor, { x: hit.transform.position.x, z: hit.transform.position.z, heading: now.heading }) : null; }
    if (time - lastSent < 250) return;
    lastSent = time;
    const at = xrToPlan(anchor, now);
    report({ x: +at.x.toFixed(2), y: +at.y.toFixed(2), heading_deg: +at.heading_deg.toFixed(0), source: "xr", accuracy: pose.emulatedPosition ? 2 : 0.1 });
  };
  session.requestAnimationFrame(onFrame);
  session.addEventListener("end", () => { ended = true; onEnd?.(); });
  return { stop: () => { if (!ended) session.end().catch(() => {}); }, floorPoint: () => (floor ? { x: +floor.x.toFixed(2), y: +floor.y.toFixed(2) } : null) };
}
