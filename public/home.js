// The homeowner's page. It shows nothing about the visit until the code sent to the phone is entered;
// after that, the photos that are still missing can be added one by one.
import { $, el } from "/dom.js";
import { icon, brand } from "/icons.js";

const token = location.pathname.split("/").pop();
const key = `kiebitz-home-${token.slice(0, 8)}`;
let session = sessionStorage.getItem(key) || "";

async function ask(path, { method = "GET", json, body, type } = {}) {
  const res = await fetch(`/api/h/${encodeURIComponent(token)}${path}`, { method, headers: { ...(session ? { "x-session": session } : {}), ...(json ? { "content-type": "application/json" } : type ? { "content-type": type } : {}) }, body: json ? JSON.stringify(json) : body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || "That did not work. Please try again."), { status: res.status });
  return data;
}
let total = 0; // how many photos were asked for when the page was opened
function top(title, text, state = "", done = null) {
  const bar = el("i");
  if (done != null && total) bar.style.width = `${Math.round(100 * done / total)}%`;
  $("top").replaceChildren(...[
    el("div", { class: "hero-top" }, el("h1", { text: title }), done != null && total ? el("span", { class: "mono", text: `${done} / ${total} done` }) : null),
    done != null && total ? el("div", { class: "progress" }, bar) : null,
    text ? el("p", { text }) : null].filter(Boolean));
  $("top").dataset.state = state;
}

function codeStep(state, note = "") {
  top("Check that it is you", `We send a 4 digit code by text message to the number ending in ${state.phoneEnd}.`);
  // one box per digit; a pasted or auto-filled code is spread over the boxes
  const boxes = [0, 1, 2, 3].map((i) => el("input", { type: "text", inputmode: "numeric", autocomplete: i ? "off" : "one-time-code", maxlength: i ? "1" : "4", placeholder: "•", "aria-label": `Digit ${i + 1}` }));
  const code = () => boxes.map((b) => b.value).join("");
  const fill = (digits, from = 0) => { digits.slice(0, 4 - from).split("").forEach((d, k) => { boxes[from + k].value = d; }); for (const b of boxes) b.classList.toggle("has", !!b.value); boxes[Math.min(3, from + digits.length)].focus(); };
  boxes.forEach((box, i) => {
    box.addEventListener("input", () => { const digits = box.value.replace(/\D/g, ""); box.value = ""; if (digits) fill(digits, i); else box.classList.remove("has"); });
    box.addEventListener("keydown", (event) => { if (event.key === "Backspace" && !box.value && i) { boxes[i - 1].value = ""; boxes[i - 1].classList.remove("has"); boxes[i - 1].focus(); } });
    box.addEventListener("paste", (event) => { const digits = (event.clipboardData?.getData("text") || "").replace(/\D/g, ""); if (digits) { event.preventDefault(); fill(digits, 0); } });
  });
  const hint = el("div", { class: "why", text: note });
  const sendCode = async (button) => {
    button.disabled = true;
    try { await ask("/code", { method: "POST" }); return codeStep({ ...state, codeSent: true }, "The code is on its way. It can take a minute."); }
    catch (error) { if ([404, 410, 423].includes(error.status)) return closed(error.message); hint.textContent = error.message; hint.className = "why bad"; }
    button.disabled = false;
  };
  if (!state.codeSent) { // nothing to type yet: one button
    const first = el("button", { class: "btn act wide", type: "button", text: "Text me the code", onclick: () => sendCode(first) });
    $("main").replaceChildren(el("article", { class: "card" }, el("div", { class: "card-head" }, el("h3", { text: "Your code" }), el("span", { class: "mono", text: `••• ${state.phoneEnd}` })), hint, first));
    return;
  }
  const send = el("button", { class: "link quiet", type: "button", text: "Didn't get it? Send a new code", onclick: () => sendCode(send) });
  $("main").replaceChildren(el("article", { class: "card" },
    el("div", { class: "card-head" }, el("h3", { text: "Type the code from the text message" }), el("span", { class: "mono", text: `••• ${state.phoneEnd}` })), hint,
    el("form", { onsubmit: async (event) => {
      event.preventDefault();
      if (code().length < 4) { hint.textContent = "Please enter all four digits."; hint.className = "why bad"; return; }
      try { session = (await ask("/verify", { method: "POST", json: { code: code() } })).session; sessionStorage.setItem(key, session); start(); }
      catch (error) { if ([404, 410, 423].includes(error.status)) return closed(error.message); hint.textContent = error.message; hint.className = "why bad"; for (const b of boxes) { b.value = ""; b.classList.remove("has"); } boxes[0].focus(); }
    } }, el("div", { class: "digits" }, boxes), el("button", { class: "btn act wide", type: "submit", text: "Continue" })),
    el("div", { class: "row center" }, send)));
  boxes[0].focus();
}

function photoCard(slot) {
  const bad = slot.state === "rejected";
  const pill = el("span", { class: "pill" }, el("i", { class: `dot ${bad ? "miss" : "warn"}` }), bad ? "Retake" : "Needed");
  const note = el("div", { class: `why${bad ? " bad" : ""}`, text: bad ? `The last photo could not be used: ${slot.reason}` : "" });
  const pic = el("div", { class: "pic" }, icon("camera", 24));
  const say = (dot, word, text, wrong) => { pill.replaceChildren(el("i", { class: `dot ${dot}` }), word); note.textContent = text; note.className = `why${wrong ? " bad" : ""}`; };
  const input = el("input", { type: "file", accept: "image/*", class: "file", "aria-label": `Add a photo: ${slot.label}`, onchange: async () => {
    const file = input.files[0];
    if (!file) return;
    pic.replaceChildren(el("img", { src: URL.createObjectURL(file), alt: slot.label }));
    say("pick", "Checking", "Checking the photo…", false);
    try {
      const out = await ask(`/photo?slot=${encodeURIComponent(slot.id)}`, { method: "POST", body: file, type: file.type || "application/octet-stream" });
      if (out.usable) { say("ok", "Verified", "Thank you. This photo is good.", false); label.replaceWith(el("span", { class: "done" }, icon("check", 24))); card.classList.add("done"); counter(out.wanted.length); }
      else { say("miss", "Retake", out.reason || "This photo could not be used. Please try again.", true); label.classList.add("again"); }
    } catch (error) { if (error.status === 401) return start(); say("miss", "Retake", error.message, true); }
  } });
  const label = el("label", { class: `snap${bad ? " again" : ""}` }, icon(bad ? "camera" : "plus"), input);
  const card = el("article", { class: "card ask" }, pic, el("div", { class: "mid" }, el("h2", { text: slot.label }), pill, note), label);
  return card;
}
const counter = (n) => top(n ? `${n} photo${n === 1 ? "" : "s"} needed` : "Thank you, everything is in.", n ? "Your installer needs these to plan the work without another visit." : "You can close this page.", n ? "blocked" : "ready", total - n);

function closed(message) { top("This link cannot be used", message, "blocked"); $("main").replaceChildren(); }

async function start() {
  let state;
  try { state = await ask(""); } catch (error) { return closed(error.message); }
  if (!state.verified) { session = ""; sessionStorage.removeItem(key); return codeStep(state); }
  total = Math.max(total, state.wanted.length);
  counter(state.wanted.length);
  $("main").replaceChildren(...state.wanted.map(photoCard));
}
$("mark").append(brand(32));
start();
