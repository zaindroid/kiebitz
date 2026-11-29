// The start page: begin a new visit, try the demo, or go back to a recent visit.
import { $, el, api } from "./dom.js";
import { icon, brand } from "./icons.js";

// The checklist covers solar and heat pump; the kind of job names the visit and says what will be asked.
const JOBS = [
  { id: "heat", name: "Heat pump", icon: "heat", flow: "Planning · Indoor unit · Outdoor unit · Grid operator" },
  { id: "solar", name: "Solar PV", icon: "sun", flow: "Customer · Building · Roof · Meter cabinet · Grid operator" },
  { id: "both", name: "Both", icon: "layers", flow: "Roof · Meter cabinet · Indoor unit · Outdoor unit" },
];
let job = JOBS[0];
const to = (page, id, more = "") => `${page}?visit=${encodeURIComponent(id)}${more}`;

function drawJobs() {
  $("jobs").replaceChildren(...JOBS.map((j) => el("button", { class: "job", type: "button", "aria-pressed": String(j === job), onclick: () => { job = j; drawJobs(); } }, icon(j.icon, 22), j.name)));
  $("flow").textContent = job.flow;
  $("go").replaceChildren(icon("mic"), `Start ${job.name === "Both" ? "solar and heat pump" : job.name.toLowerCase()} visit`);
}

async function begin() {
  $("go").disabled = true;
  try {
    const when = new Date().toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    const visit = await api("/api/visits", { method: "POST", json: { name: `${job.name === "Both" ? "Solar and heat pump" : job.name}, ${when}` } });
    location.href = to("visit.html", visit.id);
  } catch (error) { $("note").textContent = error instanceof TypeError ? "A new visit needs a connection." : error.message; $("go").disabled = false; }
}

// How a visit stands, asked for only the few that are shown.
async function standing(visit, pill) {
  try {
    const { result } = await api(`/api/visits/${encodeURIComponent(visit.id)}`), open = result.verdict.blockers.length;
    pill.replaceChildren(el("i", { class: `dot ${open ? "warn" : "ok"}` }), open ? `${open} open` : "Ready");
    pill.hidden = false;
  } catch { /* the row still opens the visit */ }
}

(async () => {
  $("brand").prepend(brand(36));
  drawJobs();
  $("go").addEventListener("click", begin);
  $("demo").replaceChildren(icon("play", 18), "Try the demo");
  let visits = [];
  try { ({ visits } = await api("/api/visits")); } catch { $("state").replaceChildren(el("i", { class: "dot miss" }), "Offline"); $("state").hidden = false; }
  const demo = visits.filter((v) => v.seeded).at(-1), latest = visits.at(-1);
  $("demo").hidden = !demo;
  if (demo) $("demo").addEventListener("click", () => { location.href = to("visit.html", demo.id, "&play=1"); });
  const recent = visits.slice(-4).reverse();
  $("recent-box").hidden = !recent.length;
  $("recent").replaceChildren(...recent.map((v, i) => {
    const pill = el("span", { class: "pill", hidden: true });
    if (i < 3) standing(v, pill);
    return el("a", { href: to("visit.html", v.id) }, el("span", { text: v.name }), pill);
  }));
  $("links").replaceChildren(
    el("a", { href: latest ? to("plan.html", latest.id) : "plan.html" }, icon("cube"), "Floor plan and 3D"),
    el("a", { href: latest ? to("index.html", latest.id) : "index.html" }, icon("list"), "Office view"));
})();
