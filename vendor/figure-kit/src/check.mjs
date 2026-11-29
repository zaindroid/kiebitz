// Checks that need no eyes: solids that cut through each other, solids hanging in the air, and a plain-text
// map of the figure from above and from the front so a model without vision can still see the layout.

const MARKS = "123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
export const markOf = (index) => MARKS[index] ?? "#";

export function inspect(fig) {
  const warnings = [];
  const [lo, hi] = fig.bb;
  const span = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1;
  const eps = span * 0.002;
  const all = fig.parts.flatMap((part, index) => part.prims.map((prim) => ({ prim, part, index })));

  // 1. boxes of different parts that cut into each other (their shared faces would flicker)
  const cuts = [];
  for (let i = 0; i < all.length; i++)
    for (let j = i + 1; j < all.length; j++) {
      const a = all[i], b = all[j];
      if (a.index === b.index || !a.prim.exact || !b.prim.exact || a.part.ghost || b.part.ghost) continue;
      let depth = Infinity;
      for (let k = 0; k < 3; k++) depth = Math.min(depth, Math.min(a.prim.bb[1][k], b.prim.bb[1][k]) - Math.max(a.prim.bb[0][k], b.prim.bb[0][k]));
      if (depth > eps * 2) cuts.push({ a: a.part, b: b.part, depth });
    }
  const seen = new Map();
  for (const cut of cuts) {
    const key = cut.a.id + "|" + cut.b.id;
    if (!seen.has(key) || seen.get(key).depth < cut.depth) seen.set(key, cut);
  }
  const worst = [...seen.values()].sort((x, y) => y.depth - x.depth);
  for (const cut of worst.slice(0, 12)) warnings.push(`"${cut.a.id}" and "${cut.b.id}" overlap by ${+cut.depth.toFixed(2)}${fig.units ? " " + fig.units : ""}. Two solid parts cannot share the same space: move one, or shrink it so they only touch.`);
  if (worst.length > 12) warnings.push(`...and ${worst.length - 12} more overlapping pairs.`);

  // 2. solids that touch nothing and are not on the ground
  for (const item of all) {
    const bb = item.prim.bb;
    if (bb[0][2] <= lo[2] + eps) continue;
    const touches = all.some((other) => other !== item && [0, 1, 2].every((k) => other.prim.bb[0][k] <= bb[1][k] + eps && other.prim.bb[1][k] >= bb[0][k] - eps));
    if (!touches) warnings.push(`A solid of "${item.part.id}" floats: its bottom is at z = ${+bb[0][2].toFixed(2)} and nothing touches it. Put it on the ground (z = ${+lo[2].toFixed(2)}), rest it on another part, or add the part that holds it up.`);
  }

  // 3. one solid far larger than the rest usually means mixed units
  const sizes = all.map((item) => Math.max(...[0, 1, 2].map((k) => item.prim.bb[1][k] - item.prim.bb[0][k]))).sort((a, b) => a - b);
  if (sizes.length > 3 && sizes[sizes.length - 1] > sizes[Math.floor(sizes.length / 2)] * 400) warnings.push(`The largest solid is over 400 times the typical one. Check that every number uses the same unit (${fig.units || "set \"units\""}).`);

  return { warnings, maps: { top: mapOf(fig, "top"), front: mapOf(fig, "front") } };
}

// A character grid. Top view: x across, y down (back at the top, front at the bottom). Front view: x across, z up.
export function mapOf(fig, view, cols = 60) {
  const [lo, hi] = fig.bb;
  const u = 0, v = view === "top" ? 1 : 2, w = view === "top" ? 2 : 1;
  const width = hi[u] - lo[u] || 1, height = hi[v] - lo[v] || 1;
  let rows = Math.round((cols * height) / width / 2);
  if (rows > 26) (cols = Math.max(12, Math.round((26 * 2 * width) / height))), (rows = 26); // keep tall figures short enough to read
  rows = Math.max(3, rows);
  const lines = [];
  for (let r = 0; r < rows; r++) {
    let text = "";
    for (let c = 0; c < cols; c++) {
      const pu = lo[u] + ((c + 0.5) / cols) * width;
      const pv = view === "top" ? lo[v] + ((r + 0.5) / rows) * height : hi[v] - ((r + 0.5) / rows) * height;
      let best = -Infinity, mark = ".", ghostMark = "";
      fig.parts.forEach((part, index) => {
        for (const prim of part.prims) {
          if (pu < prim.bb[0][u] || pu > prim.bb[1][u] || pv < prim.bb[0][v] || pv > prim.bb[1][v]) continue;
          if (part.ghost) { ghostMark = markOf(index); continue; }
          if (prim.bb[1][w] > best) (best = prim.bb[1][w]), (mark = markOf(index));
        }
      });
      text += mark === "." && ghostMark ? ghostMark : mark;
    }
    lines.push(text);
  }
  return lines;
}

export function report(fig, result) {
  const out = [];
  const [lo, hi] = fig.bb, n = (x) => +x.toFixed(2), unit = fig.units ? " " + fig.units : "";
  out.push(`"${fig.title}": ${fig.parts.length} parts, ${fig.parts.reduce((s, p) => s + p.prims.length, 0)} solids${fig.steps.length ? `, ${fig.steps.length} steps` : ""}${fig.flows.length ? `, ${fig.flows.length} flows` : ""}`);
  out.push(`Overall size: ${n(hi[0] - lo[0])} wide (x) × ${n(hi[1] - lo[1])} deep (y) × ${n(hi[2] - lo[2])} high (z)${unit}`);
  out.push("");
  out.push("Parts (the mark is how the part appears in the maps below):");
  fig.parts.forEach((part, index) => out.push(`  ${markOf(index)}  ${String(index + 1).padStart(2, "0")} ${part.id.padEnd(18)} x ${n(part.bb[0][0])}..${n(part.bb[1][0])}  y ${n(part.bb[0][1])}..${n(part.bb[1][1])}  z ${n(part.bb[0][2])}..${n(part.bb[1][2])}${part.ghost ? "  (ghost)" : ""}`));
  out.push("");
  out.push("Top view (back at the top, front at the bottom, left is small x):");
  for (const line of result.maps.top) out.push("  " + line);
  out.push("");
  out.push("Front view (up is up, left is small x):");
  for (const line of result.maps.front) out.push("  " + line);
  return out.join("\n");
}
