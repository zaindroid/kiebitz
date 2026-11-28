// The homeowner's page. It shows nothing about the visit until the code sent to the phone is entered;
// after that, the photos that are still missing can be added one by one.
import { $, el } from "/dom.js";

const token = location.pathname.split("/").pop();
const key = `kiebitz-home-${token.slice(0, 8)}`;
let session = sessionStorage.getItem(key) || "";

async function ask(path, { method = "GET", json, body, type } = {}) {
  const res = await fetch(`/api/h/${encodeURIComponent(token)}${path}`, { method, headers: { ...(session ? { "x-session": session } : {}), ...(json ? { "content-type": "application/json" } : type ? { "content-type": type } : {}) }, body: json ? JSON.stringify(json) : body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || "That did not work. Please try again."), { status: res.status });
  return data;
}
const top = (title, text, state = "") => { $("top").replaceChildren(el("h2", { text: title }), text ? el("div", { class: "sub", text }) : ""); $("top").dataset.state = state; };

function codeStep(state, note = "") {
  top("Check that it is you", `We send a 4 digit code by text message to the number ending in ${state.phoneEnd}.`);
  const input = el("input", { type: "text", inputmode: "numeric", autocomplete: "one-time-code", maxlength: "6", placeholder: "Code", "aria-label": "Code" });
  const hint = el("div", { class: "why", text: note });
  const send = el("button", { class: "btn act", type: "button", text: state.codeSent ? "Send a new code" : "Send the code", onclick: async () => {
    send.disabled = true;
    try { await ask("/code", { method: "POST" }); hint.textContent = "The code is on its way."; } catch (error) { if ([404, 410, 423].includes(error.status)) return closed(error.message); hint.textContent = error.message; }
    send.disabled = false;
  } });
  $("main").replaceChildren(el("article", { class: "card" }, el("h3", { text: "Your code" }), hint,
    el("form", { class: "type", onsubmit: async (event) => {
      event.preventDefault();
      try { session = (await ask("/verify", { method: "POST", json: { code: input.value.trim() } })).session; sessionStorage.setItem(key, session); start(); }
      catch (error) { if ([404, 410, 423].includes(error.status)) return closed(error.message); hint.textContent = error.message; hint.className = "why bad"; input.value = ""; }
    } }, input, el("button", { class: "btn act", type: "submit", text: "Check" })),
    el("div", { class: "row" }, send)));
}

function photoCard(slot) {
  const note = el("div", { class: `why${slot.state === "rejected" ? " bad" : ""}`, text: slot.state === "rejected" ? `The last photo could not be used: ${slot.reason}` : "No photo yet." });
  const shot = el("div", { class: "shot", hidden: true }, el("img", { alt: slot.label }), el("div", { class: "over" }));
  const input = el("input", { type: "file", accept: "image/*", class: "file", onchange: async () => {
    const file = input.files[0];
    if (!file) return;
    shot.hidden = false; shot.className = "shot"; shot.firstChild.src = URL.createObjectURL(file); shot.lastChild.textContent = "Checking the photo…";
    try {
      const out = await ask(`/photo?slot=${encodeURIComponent(slot.id)}`, { method: "POST", body: file, type: file.type || "application/octet-stream" });
      shot.className = `shot ${out.usable ? "good" : "bad"}`;
      shot.lastChild.textContent = out.usable ? "Thank you. This photo is good." : out.reason || "This photo could not be used. Please try again.";
      if (out.usable) { note.textContent = ""; label.hidden = true; card.classList.add("done"); counter(out.wanted.length); }
      else label.firstChild.textContent = "Take it again";
    } catch (error) { if (error.status === 401) return start(); shot.className = "shot bad"; shot.lastChild.textContent = error.message; }
  } });
  const label = el("label", { class: "btn act" }, "Add photo", input);
  const card = el("article", { class: "card photo" }, el("h3", { text: slot.label }), note, shot, label);
  return card;
}
const counter = (n) => top(n ? `${n} photo${n === 1 ? " is" : "s are"} still needed` : "Thank you, everything is in.", n ? "Your installer needs these to plan the work without another visit." : "You can close this page.", n ? "blocked" : "ready");

function closed(message) { top("This link cannot be used", message, "blocked"); $("main").replaceChildren(); }

async function start() {
  let state;
  try { state = await ask(""); } catch (error) { return closed(error.message); }
  if (!state.verified) { session = ""; sessionStorage.removeItem(key); return codeStep(state); }
  counter(state.wanted.length);
  $("main").replaceChildren(...state.wanted.map(photoCard));
}
start();
