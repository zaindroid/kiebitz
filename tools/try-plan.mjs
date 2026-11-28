// Floor plan picture -> SVG -> rooms -> figure, without the app. For trying the vector model.
// The picture should already be flat (the app warps the photo first); a photo taken straight on works too.
//   node --env-file=.env tools/try-plan.mjs data/samples/plan.jpg [width in metres] [--out out/plan-figure.json]
// Writes the cleaned SVG to out/plan.svg and the figure to out/plan-figure.json. The key is never printed.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { extname } from "node:path";
import { svgPolygons, findRooms, planFigure, area } from "../twin/plan.mjs";
import { nodeVectoriser } from "../core/vector.mjs";

const args = process.argv.slice(2), outAt = args.indexOf("--out"), out = outAt >= 0 ? args.splice(outAt, 2)[1] : "out/plan-figure.json";
const [file, width = "10"] = args;
if (!file) { console.error("Usage: node --env-file=.env tools/try-plan.mjs <picture> [width in metres] [--out file]"); process.exit(1); }
const mime = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" }[extname(file).toLowerCase()];
const { vectorise, stats } = nodeVectoriser(process.env);
const t0 = Date.now();
const svg = await vectorise(`data:${mime};base64,${readFileSync(file).toString("base64")}`);
const traced = svgPolygons(svg), rooms = findRooms(traced);
console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s, ${stats.requests} request, ${stats.cached} from cache. SVG ${svg.length} characters, ${traced.width} x ${traced.height}, ${traced.polygons.length} outlines, ${rooms.length} rooms.`);
for (const [i, room] of rooms.entries()) console.log(`  room ${i + 1}: ${room.length} corners, ${(area(room) / (traced.width * traced.height) * 100).toFixed(1)}% of the picture`);
mkdirSync("out", { recursive: true });
writeFileSync("out/plan.svg", svg);
if (rooms.length) { writeFileSync(out, JSON.stringify(planFigure({ ...traced, rooms, widthMetres: Number(width) || 10 }), null, 1)); console.log(`Saved ${out}. Build the model with: node twin/build-twin.mjs ${out} out/twin.html`); }
