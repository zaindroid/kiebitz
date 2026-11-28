// The 3D model of the house inside a page. The model is its own document in a frame; this side sends it
// the pins and hazards and hears which pin was tapped. Messages are only taken from the app's own origin
// and only from that frame.
import { el, api } from "./dom.js";

/** Puts the model into `box` if the visit has a floor plan. `onPin(id)` is called when a pin is tapped. Returns true if shown. */
export async function mountTwin(box, visitId, onPin) {
  box.replaceChildren();
  box.hidden = true;
  let plan;
  try { plan = await api(`/api/visits/${encodeURIComponent(visitId)}/plan`); } catch { return false; }
  if (!plan.has) return false;
  const frame = el("iframe", { class: "twin-frame", title: "3D model of the house", src: `/api/visits/${encodeURIComponent(visitId)}/twin`, loading: "lazy" });
  const call = (name, args) => frame.contentWindow?.postMessage({ type: "figure.call", name, args }, location.origin);
  const send = (data) => { call("set_pins", { pins: data.pins }); call("set_hazards", { hazards: data.hazards }); };
  frame.addEventListener("load", () => send(plan));
  if (box.twinListener) removeEventListener("message", box.twinListener);
  box.twinListener = (event) => {
    if (event.origin !== location.origin || event.source !== frame.contentWindow) return;
    if (event.data?.type === "figure.pin" && typeof event.data.id === "string") onPin(event.data.id);
  };
  addEventListener("message", box.twinListener);
  const WORD = { open: "open", done: "done", hazard: "have a look" };
  box.replaceChildren(el("h2", { text: "Where things are" }), frame,
    el("div", { class: "twin-pins" }, plan.pins.length ? plan.pins.map((pin) => el("button", { class: `chip pin-${pin.kind}`, type: "button", onclick: () => onPin(pin.id), text: `${pin.label} (${WORD[pin.kind]})` }))
      : el("span", { class: "note", text: "No pins yet. A pin appears when the plan names the room it belongs in." })),
    plan.hazards.length ? el("div", { class: "note", text: "Marked on the model: " + plan.hazards.map((h) => h.text).join("; ") + "." }) : "");
  box.hidden = false;
  box.refreshPins = async () => { try { const next = await api(`/api/visits/${encodeURIComponent(visitId)}/plan`); if (next.has) send(next); } catch { /* keeps the old pins */ } };
  return true;
}
