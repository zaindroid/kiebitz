// The start page: the visits, newest first, each one tap away. Visits normally come from the booking site
// with what the customer already sent; a visit can also be started here without a booking.
import { $, el, api } from "./dom.js";
import { icon, brand } from "./icons.js";

const to = (page, id, more = "") => `${page}?visit=${encodeURIComponent(id)}${more}`;

async function begin() {
  $("new").disabled = true;
  try {
    const when = new Date().toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    const visit = await api("/api/visits", { method: "POST", json: { name: `Visit, ${when}` } });
    location.href = to("visit.html", visit.id);
  } catch (error) { $("note").textContent = error instanceof TypeError ? "A new visit needs a connection." : error.message; $("new").disabled = false; }
}

// How far a visit is: how much is still open.
async function standing(visit, line) {
  try {
    const { result } = await api(`/api/visits/${encodeURIComponent(visit.id)}`), open = result.verdict.blockers.length;
    line.replaceChildren(el("i", { class: `dot ${open ? "warn" : "ok"}` }), open ? `${open} still to get` : "Everything is in");
  } catch { line.textContent = ""; }
}

(async () => {
  $("brand").prepend(brand(36));
  $("new").replaceChildren(icon("plus", 18), "Visit without a booking");
  $("new").addEventListener("click", begin);
  let visits = [];
  try { ({ visits } = await api("/api/visits")); } catch { $("state").replaceChildren(el("i", { class: "dot miss" }), "Offline"); $("state").hidden = false; }
  const demo = visits.filter((v) => v.seeded).at(-1);
  if (demo) { $("demo").hidden = false; $("demo").replaceChildren(icon("play", 18), "Watch a demo visit"); $("demo").addEventListener("click", () => { location.href = to("visit.html", demo.id, "&play=1"); }); }
  const mine = visits.filter((v) => !v.seeded).reverse().slice(0, 8);
  $("visits").replaceChildren(...(mine.length ? mine.map((v, i) => {
    const line = el("span", { class: "visit-state" });
    if (i < 5) standing(v, line);
    return el("a", { href: to("visit.html", v.id) }, el("span", { class: "grow" }, el("b", { text: v.name }), line), icon("chevron", 18));
  }) : [el("div", { class: "empty", text: "No visits yet. Booked visits appear here by themselves." })]));
  $("links").replaceChildren(el("a", { href: visits.at(-1) ? to("index.html", visits.at(-1).id) : "index.html" }, icon("list"), "Office view"));
})();
