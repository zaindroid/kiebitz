// Small helpers shared by the pages. Everything is built with DOM calls and textContent, never innerHTML,
// so text from a transcript, a message or a model cannot inject markup.
export const $ = (id) => document.getElementById(id);

export function el(tag, props, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "class") node.className = v; else if (k === "text") node.textContent = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v); else node.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) node.append(kid);
  return node;
}

export const clean = (text) => String(text ?? "").replace(/<[^>]+>|\*\*/g, "").replace(/\s+/g, " ").trim();
export const clock = (s) => { const t = Math.round(s); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`; };
export const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export async function api(path, { method = "GET", json, body, type } = {}) {
  const res = await fetch(path, { method, headers: json ? { "content-type": "application/json" } : type ? { "content-type": type } : {}, body: json ? JSON.stringify(json) : body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "That did not work. Please try again.");
  return data;
}
