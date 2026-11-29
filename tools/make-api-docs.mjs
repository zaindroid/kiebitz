// Writes docs/api.md: every route of the app with a request and the response it really gave.
// The app is started in this process on a free port with a temporary visits folder, the real model
// clients (their answers come from the disk cache when they are there) and stand-ins for the two things
// that would send something to a phone: verification codes and WhatsApp replies. Nothing is written by
// hand except the explanations; a route without an example makes the tool fail.
//   node --env-file=.env tools/make-api-docs.mjs
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, LIMITS_PER_MINUTE } from "../server.mjs";
import { createDecider } from "../core/decide.mjs";
import { createGenerator } from "../core/generate.mjs";
import { createListener } from "../core/listen.mjs";
import { createSpeaker } from "../core/speak.mjs";
import { nodeVectoriser } from "../core/vector.mjs";
import { createRunLog } from "../core/runlog.mjs";
import { LIMITS } from "../core/uploads.mjs";
import { SCAN_MAX } from "../core/scan.mjs";
import { LINK } from "../core/homeowner.mjs";

const env = process.env, root = mkdtempSync(join(tmpdir(), "kiebitz-docs-"));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const sent = { codes: [], replies: [] };
const options = {
  decide: createDecider({ apiKey: env.GEMINI_API_KEY }).decide, generate: createGenerator({ apiKey: env.GEMINI_API_KEY }).generate,
  listen: createListener({ apiKey: env.GRADIUM_API_KEY }).listen, speak: createSpeaker({ apiKey: env.GRADIUM_API_KEY }).speak,
  vectorise: nodeVectoriser(env).vectorise, runlog: createRunLog({ file: join(root, "log.jsonl") }), visitsDir: join(root, "visits"),
  verifier: { ready: true, start: async (number) => { sent.codes.push(number); return { requestId: "example-request" }; }, check: async (requestId, code) => code === "4711" },
  whatsapp: { ready: true, send: async (to, text) => { sent.replies.push({ to, text }); return { sent: true }; }, fetchMedia: async () => { throw new Error("no media in the examples"); } },
  webhookSecret: "example-webhook-secret", publicBase: "https://kiebitz.example", perMinute: { post: 1000, code: 1000, webhook: 1000, position: 1000 },
};
const start = async (more = {}) => {
  const app = createApp({ ...options, ...more }), server = createServer(app);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { app, server, base: `http://127.0.0.1:${server.address().port}` };
};
const { app, server, base } = await start();

// ---- calling and recording ----
const used = [];
async function call(method, path, { json, body, type, headers = {} } = {}) {
  const res = await fetch(base + path, { method, redirect: "manual", headers: { ...(json ? { "content-type": "application/json" } : type ? { "content-type": type } : {}), ...headers }, body: json ? JSON.stringify(json) : body });
  used.push([method, path.split("?")[0]]);
  const kind = res.headers.get("content-type") || "", buf = Buffer.from(await res.arrayBuffer());
  let data;
  if (kind.includes("json")) { try { data = JSON.parse(buf.toString("utf8")); } catch { data = buf.toString("utf8"); } }
  else if (/^text\/(plain|event-stream)/.test(kind)) data = buf.toString("utf8");
  else data = null;
  return { status: res.status, kind, bytes: buf.length, data, headers: res.headers };
}
/** Long answers are cut down so the shape stays readable: long texts, long lists, and maps keyed by ids. */
function trim(v, depth = 0) {
  if (typeof v === "string") return v.length > 150 ? v.slice(0, 147) + "…" : v;
  if (Array.isArray(v)) { const head = v.slice(0, depth > 1 ? 1 : 2).map((x) => trim(x, depth + 1)); return v.length > head.length ? [...head, `… ${v.length - head.length} more`] : head; }
  if (v && typeof v === "object") {
    const keys = Object.keys(v), byId = keys.length > 3 && keys.every((k) => /^[0-9a-f]{8}-|^[a-f0-9]{12}$|^room-\d+$|^transcript-/.test(k));
    const take = byId ? keys.slice(0, 1) : keys.slice(0, 30), out = {};
    for (const k of take) out[k] = trim(v[k], depth + 1);
    if (keys.length > take.length) out["…"] = `${keys.length - take.length} more`;
    return out;
  }
  return v;
}
const hide = (text) => String(text).replace(/\/h\/[A-Za-z0-9_-]{32}/g, "/h/<token>").replace(/("session":\s*")[A-Za-z0-9_-]{32}/g, "$1<session>");
const json = (value) => "```json\n" + hide(JSON.stringify(value, null, 1)) + "\n```";
const out = [];
const say = (...lines) => out.push(...lines, "");
/** One route: what it is for, what was sent, and what came back. */
function route(method, path, about, { request = null, res, show = null, note = null, summary = false } = {}) {
  say(`### \`${method} ${hide(path)}\``, about);
  if (request) say(`Request: ${request}`);
  if (res) {
    const shown = summary ? null : show !== null ? show : res.data; // summary: only say what kind of answer it is and how large
    if (shown === null || shown === undefined) say(`Response \`${res.status}\`, \`${res.kind}\`, ${res.bytes.toLocaleString("en-GB")} bytes.`);
    else if (typeof shown === "string") say(`Response \`${res.status}\`, \`${res.kind.split(";")[0]}\`:`, "```\n" + hide(shown).trimEnd() + "\n```");
    else say(`Response \`${res.status}\`:`, json(trim(shown)));
  }
  if (note) say(note);
}
const need = (res, status, what) => { if (res.status !== status) throw new Error(`${what}: expected ${status}, got ${res.status} ${JSON.stringify(res.data).slice(0, 200)}`); return res; };
const sample = (name) => readFileSync(join("data", "samples", name));
const photoFile = ["Gemini_Generated_Image_7fn4l17fn4l17fn4.jpeg"].map((f) => join("data", "reonic", "photos", f)).find(existsSync) || join("data", "samples", "plan.jpg");

try {
  // ================= the calls, in the order a visit happens =================
  const health = need(await call("GET", "/api/health"), 200, "health");
  const list = need(await call("GET", "/api/visits"), 200, "visits");
  const made = need(await call("POST", "/api/visits", { json: { name: "Example visit", phone: "+49 170 0000000" } }), 201, "new visit");
  const id = made.data.id, V = `/api/visits/${id}`;
  const empty = need(await call("GET", V), 200, "empty visit");

  // listen to the event stream while things happen
  const stream = await fetch(`${base}${V}/events`), reader = stream.body.getReader();
  used.push(["GET", `${V}/events`]);
  let events = "";
  (async () => { for (;;) { const { done, value } = await reader.read().catch(() => ({ done: true })); if (done) break; events += Buffer.from(value).toString(); } })();

  const lines = [
    { speaker: "Installer", text: "Is the house a listed building?", timeSeconds: 5 },
    { speaker: "Customer", text: "No, it is not listed. There is no heritage protection on it.", timeSeconds: 9 },
    { speaker: "Customer", text: "The roofer said the roof pitch is 35 degrees.", timeSeconds: 14 },
    { speaker: "Installer", text: "The reading on the meter is 48213.", timeSeconds: 20 },
  ];
  const text = need(await call("POST", `${V}/text`, { json: { lines } }), 201, "text");
  const photo = need(await call("POST", `${V}/photo`, { body: readFileSync(photoFile), type: "image/jpeg" }), 201, "photo");
  let visit;
  for (let i = 0; i < 400; i++) { // until the text values and the photo are in
    visit = (await call("GET", V)).data;
    const pitch = Object.values(visit.result.tasks).find((t) => t.label === "Roof pitch");
    if (pitch?.state === "filled" && Object.values(visit.result.slots || {}).some((s) => s.photos.length) && visit.result.facts?.meter_reading) break;
    await wait(1000);
  }
  used.pop();
  const tasks = Object.values(visit.result.tasks), pick = (re) => tasks.find((t) => re.test(t.label));
  const slotWithPhoto = Object.values(visit.result.slots).find((s) => s.photos.length);
  const file = need(await call("GET", `${V}/files/${photo.data.file}`), 200, "file");
  const sigItem = Object.keys(visit.result.signatures)[0];
  const signature = await call("POST", `${V}/signature/${sigItem}`, { body: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]), type: "image/png" });
  const chat = need(await call("POST", `${V}/chat`, { body: sample(join("whatsapp", "_chat.txt")), type: "text/plain" }), 201, "chat");
  const phone = need(await call("POST", `${V}/phone`, { json: { phone: "+49 170 0000000" } }), 200, "phone");

  // voice
  const heard = need(await call("POST", "/api/listen", { body: sample(join("conversation", "04-customer.ogg")), type: "audio/ogg" }), 200, "listen");
  const spoken = need(await call("POST", "/api/speak", { json: { text: "Two things would bring you back." } }), 200, "speak");

  // plan, model, position
  const planPhoto = need(await call("POST", `${V}/plan/photo`, { body: sample("plan.jpg"), type: "image/jpeg" }), 201, "plan photo");
  const labels = encodeURIComponent(JSON.stringify(planPhoto.data.labels));
  const plan = need(await call("POST", `${V}/plan?width=10&labels=${labels}`, { body: sample("plan.jpg"), type: "image/jpeg" }), 201, "plan");
  const planNow = need(await call("GET", `${V}/plan`), 200, "plan state");
  const pin = need(await call("POST", `${V}/plan/pin`, { json: { id: slotWithPhoto.id, x: 0.3, y: 0.4 } }), 200, "pin");
  const room = need(await call("POST", `${V}/plan/room`, { json: { id: planNow.data.rooms[0].id, name: planNow.data.rooms[0].name } }), 200, "room name");
  const twin = need(await call("GET", `${V}/twin`), 200, "twin");
  const position = need(await call("POST", `${V}/position`, { json: { u: 0.3, v: 0.4, heading_deg: 90, source: "tap" } }), 200, "position");
  const positionNow = need(await call("GET", `${V}/position`), 200, "position state");
  await wait(600);
  const second = need(await call("POST", "/api/visits", { json: { name: "Example scan" } }), 201, "second visit").data.id;
  used.pop();
  const scan = need(await call("POST", `/api/visits/${second}/scan`, { body: sample("scan.obj"), type: "application/octet-stream" }), 201, "scan");
  const trace = need(await call("POST", `/api/visits/${second}/plan/trace`, { json: { rooms: [{ name: "Hall", points: [[0, 0], [4, 0], [4, 3], [0, 3]] }, { name: "Boiler room", points: [[4, 0], [8, 0], [8, 3], [4, 3]] }] } }), 201, "trace");

  // homeowner link
  const link = need(await call("POST", `${V}/link`), 201, "link");
  const token = link.data.url.split("/").pop(), H = `/api/h/${token}`;
  const page = need(await call("GET", `/h/${token}`), 200, "homeowner page");
  used.pop();
  const before = need(await call("GET", H), 200, "link state");
  const refused = await call("POST", `${H}/photo?slot=${slotWithPhoto.id}`, { body: readFileSync(photoFile), type: "image/jpeg" });
  const code = need(await call("POST", `${H}/code`), 200, "code");
  const wrong = await call("POST", `${H}/verify`, { json: { code: "0000" } });
  const verified = need(await call("POST", `${H}/verify`, { json: { code: "4711" } }), 200, "verify");
  const session = { "x-session": verified.data.session };
  const after = need(await call("GET", H, { headers: session }), 200, "link state after");
  const wantedSlot = after.data.wanted[0]?.id || slotWithPhoto.id;
  const homePhoto = need(await call("POST", `${H}/photo?slot=${wantedSlot}`, { body: readFileSync(photoFile), type: "image/jpeg", headers: session }), 201, "homeowner photo");

  // webhooks (the visit is linked to the number above)
  const inboundBody = { channel: "whatsapp", message_type: "text", from: "491700000000", to: "14157386102", text: "The building is not listed.", message_uuid: "example-1", timestamp: "2026-11-28T10:00:00Z", profile: { name: "Peter" } };
  const inbound = need(await call("POST", "/webhooks/inbound?key=example-webhook-secret", { json: inboundBody }), 200, "inbound");
  const unsigned = await call("POST", "/webhooks/inbound", { json: inboundBody });
  const status = need(await call("POST", "/webhooks/status?key=example-webhook-secret", { json: { message_uuid: "example-1", status: "delivered" } }), 200, "status");
  for (let i = 0; i < 100 && !sent.replies.length; i++) await wait(200);

  // samples, stats, live, older link
  const samples = need(await call("GET", "/api/samples"), 200, "samples");
  const ogg = need(await call("GET", `/api/samples/${samples.data.lines[0].file}`), 200, "sample audio");
  const planJpg = need(await call("GET", "/api/samples/plan.jpg"), 200, "sample plan");
  const scanObj = need(await call("GET", "/api/samples/scan.obj"), 200, "sample scan");
  const walk = need(await call("GET", "/api/samples/walk"), 200, "sample walk");
  const stats = need(await call("GET", "/api/stats"), 200, "stats");
  const older = need(await call("GET", `/api/visit?id=${id}`), 200, "older link");
  const live = need(await call("GET", `/api/live?id=${id}`), 200, "live");
  await wait(500);
  await reader.cancel().catch(() => {});

  // errors
  const notFound = await call("GET", "/api/visits/nope");
  const wrongType = await call("POST", `${V}/photo`, { body: Buffer.from("<html>this is not a photo</html>".padEnd(60)), type: "image/jpeg" });
  const tooBig = await call("POST", `${V}/text`, { body: Buffer.alloc(LIMITS.text + 10, 97), type: "text/plain" });
  const badJson = await call("POST", "/api/visits", { body: "{not json", type: "application/json" });
  const wrongMethod = await call("DELETE", V);
  used.splice(-5);
  const limited = await start({ perMinute: { post: 1 }, visitsDir: join(root, "visits-limit") });
  await fetch(limited.base + "/api/visits", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  const tooMany = await fetch(limited.base + "/api/visits", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  const tooManyBody = await tooMany.json(), retryAfter = tooMany.headers.get("retry-after");
  limited.server.close(); limited.server.closeAllConnections?.();

  // the access key
  const locked = await start({ accessKey: "example-access-key", visitsDir: join(root, "visits-key") });
  const get = (path, headers = {}) => fetch(locked.base + path, { redirect: "manual", headers });
  const denied = await get("/api/visits"), deniedText = await denied.text();
  const opened = await get("/visit.html?visit=abc&key=example-access-key"), cookie = (opened.headers.get("set-cookie") || "").split(";")[0];
  const allowed = await get("/api/visits", { cookie });
  const openHealth = await get("/api/health"), openHome = await get("/h/" + "a".repeat(32));
  locked.server.close(); locked.server.closeAllConnections?.();

  // ================= the document =================
  const mb = (n) => `${n / 1024 / 1024} MB`;
  say("# Kiebitz API", "For the frontend. Every example below is a response the app really gave: this file is written by",
    "`tools/make-api-docs.mjs`, which starts the app, calls every route and records the answers. Long answers are cut",
    "(`\"… 12 more\"`). Run the tool again after changing a route.");
  say("## Basics",
    "- Requests and responses are JSON unless a route says otherwise. Uploads are sent as the raw file in the body (not as a form), with its content type.",
    "- All times in a conversation are `timeSeconds`: seconds since the visit began. Ids of items, parts and slots are the ids of the checklist template.",
    "- The server works a visit out again after every new source. `POST` routes answer at once; the new result follows on the event stream.");
  say("### Errors", "Every error is a status code and one plain sentence. There is never a stack or a code to parse.", json(notFound.data),
    "| Status | When | Example |", "| --- | --- | --- |",
    `| 400 | the request is malformed | \`${badJson.data.error}\` |`,
    `| 401 | the access key is missing (plain text, see below), a webhook is not signed, or the homeowner has not entered the code | \`${unsigned.data.error}\` |`,
    `| 403 / 423 | a wrong homeowner code / the link is locked after ${LINK.maxWrong} wrong codes | \`${wrong.data.error}\` |`,
    `| 404 | unknown visit, file or link | \`${notFound.data.error}\` |`,
    `| 405 | the route exists but not with this method | \`${wrongMethod.data.error}\` |`,
    `| 409 | a signature for a segment that is not ready | \`${signature.status === 409 ? signature.data.error : "This part is not ready to sign yet."}\` |`,
    `| 413 | the body is over the limit | \`${tooBig.data.error}\` |`,
    `| 415 | the bytes are not what the route takes | \`${wrongType.data.error}\` |`,
    `| 429 | too many requests; the \`retry-after\` header says how many seconds to wait (here ${retryAfter}) | \`${tooManyBody.error}\` |`,
    "| 500 | something broke on the server | `Something went wrong while working on this request.` |",
    "| 503 | a service is not set up on this server (voice, vector model, codes) | `Voice is not set up on this server.` |");
  say("### Upload limits", "The type is read from the first bytes of the file. The file name is never used.",
    "| What | Types | Limit |", "| --- | --- | --- |",
    `| photo | JPEG, PNG, WebP | ${mb(LIMITS.photo)} |`, `| audio | WAV or Ogg Opus for speech to text | ${mb(LIMITS.audio)} |`, `| text | plain text or JSON | ${mb(LIMITS.text)} |`,
    `| signature | PNG | 1 MB |`, `| 3D scan | OBJ, PLY (ascii or binary little endian) | ${mb(SCAN_MAX)} |`, "| chat export | `_chat.txt` or the zip with media | 60 MB |", "| other JSON bodies | | 256 KB |");
  say("### Rate limits", `Per IP address and minute: ${LIMITS_PER_MINUTE.post} \`POST\` requests, ${LIMITS_PER_MINUTE.position} position updates, ${LIMITS_PER_MINUTE.code} requests to send or check a homeowner code, ${LIMITS_PER_MINUTE.webhook} webhooks. \`GET\` is not limited.`);
  say("### The access key", "When the server is started with `APP_KEY`, every page and route needs the key, except the homeowner's page (`/h/<token>`, `/api/h/…` and the four files that page loads), the webhooks and `/api/health`.",
    "- Open any page once with `?key=<APP_KEY>`. The server answers with a redirect to the same address without the key and sets a cookie (`kiebitz_key`, HttpOnly, SameSite=Lax, two days).",
    "- After that the browser sends the cookie by itself, also for `fetch` and the event stream. There is no header to add.",
    "- Without the key the answer is `401` and plain text, not JSON.",
    "```", `GET /api/visits                                   -> ${denied.status}  ${deniedText}`, `GET /visit.html?visit=abc&key=example-access-key  -> ${opened.status}  location: ${opened.headers.get("location")}   set-cookie: ${cookie.replace(/=.*/, "=…")}; Path=/; HttpOnly; SameSite=Lax; Max-Age=172800`,
    `GET /api/visits   (with the cookie)               -> ${allowed.status}`, `GET /api/health   (no key)                        -> ${openHealth.status}`, `GET /h/<token>    (no key)                        -> ${openHome.status}`, "```");

  say("## Visits");
  route("GET", "/api/health", "Is the server up. Open without the access key.", { res: health });
  route("GET", "/api/visits", "All visits. The three recorded visits (`seeded`) come first.", { res: list });
  route("POST", "/api/bookings", "A booking from the website where the customer booked. It opens a visit, brings what the customer already answered there, and greets them on WhatsApp with what they can send before the visit.",
    { request: "`{name, phone?, job?, answers?: {question: answer}, notes?, greet?: false}`. Answers and notes are read like lines of conversation; their evidence has `origin: \"booking\"`.",
      res: need(await call("POST", "/api/bookings", { json: { name: "Anna Example", phone: "+49 170 0000001", job: "Heat pump", answers: { "Roof tiles": "Pantiles" }, notes: "The building is not listed." } }), 201, "booking"),
      note: "`greeted` says whether the WhatsApp greeting went out. The customer's first own message is greeted instead when it did not." });
  route("POST", "/api/visits", "A new, empty visit.", { request: "`{name?, phone?}`. The phone number links WhatsApp messages and the homeowner's code to this visit.", res: made });
  route("GET", "/api/visits/<id>", "The visit as it stands: the template, the conversation, and the result. The first call for a visit waits up to 3 seconds for free-text values; if they take longer the answer goes out without them and they follow as an event.",
    { res: empty, show: { id: visit.id, name: visit.name, version: visit.version, seconds: visit.seconds, sources: visit.sources, phone: visit.phone,
      template: { type: visit.template.type, blocks: [{ name: visit.template.blocks[0].name, segments: [{ name: visit.template.blocks[0].segments[0].name, items: visit.template.blocks[0].segments[0].items.slice(1, 2) }, "…"] }, `… ${visit.template.blocks.length - 1} more`] },
      transcript: visit.transcript, result: "see below" } });
  say("### The result", "`result` of a visit after four lines and one photo. Its parts:",
    "- `tasks`: one entry per single-choice item, checkbox part and free-text item, keyed by its template id. `state` is `filled`, `missing` or `unclear`. `kind` is `radio`, `checkbox` or `text`. `evidence` are exact lines of the conversation (`message: true` and `at` for a WhatsApp message, `origin` for typed or spoken lines). `other` lists a value that was said earlier or later. `candidates` are the options an unclear item is torn between. `confirmedBy` and `shown` appear when a photo agrees or disagrees.",
    "- `facts`: things that are said and compared with photos but have no field of their own, such as the meter reading.",
    "- `slots`: one entry per photo slot, keyed by the part id: `filled`, `rejected` (with `reason`) or `missing`, and its `photos` with what was read off them.",
    "- `loosePhotos`: photos that fit no slot. `signatures`: `waiting`, `ready` or `signed` per signature item.",
    "- `segments`: per segment whether it is `ready` to sign and what is still `open`. `hiddenItems`: items the template's show and hide rules hide.",
    "- `verdict`: `ready`, the `blockers` (what would bring the installer back; `kind: \"photo\"` for photo slots), `toConfirm` (said two ways), `optional` (unclear but not required), `conflicts` (said against shown, each with its sentence in `text` and every photo in `photos`), `risks` (seen in photos), `pending` (counts).");
  say("A single-choice item that was answered:", json(trim(pick(/Is the building listed/))), "A free-text item:", json(trim(pick(/^Roof pitch/))), "A fact, here in conflict with the photo:", json(trim(visit.result.facts.meter_reading)),
    "A photo slot:", json(trim(slotWithPhoto)), "The verdict:", json(trim({ ...visit.result.verdict, blockers: visit.result.verdict.blockers.slice(0, 2).concat(`… ${visit.result.verdict.blockers.length - 2} more`) })),
    "A segment, a signature and the counts:", json(trim({ segments: visit.result.segments.slice(0, 1), signatures: Object.fromEntries(Object.entries(visit.result.signatures).slice(0, 1)), hiddenItems: visit.result.hiddenItems, loosePhotos: visit.result.loosePhotos, counts: visit.result.counts })));

  say("## Adding sources");
  route("POST", "/api/visits/<id>/text", "One line, several lines or a whole transcript.",
    { request: "JSON `{text, speaker?, origin?}` (`origin: \"spoken\"` for dictated lines), or `{lines: [{speaker, text, timeSeconds?}]}`, or a recorded transcript `{segments: […]}`; or `text/plain` with one line per line, optionally `Name: what was said`. Sent here: `{lines: [4 lines]}`.", res: text });
  route("POST", "/api/visits/<id>/photo", "A photo. With `?slot=<part id>` it goes to the slot the person picked; without, the app decides which slot it fits. It is always checked for quality.",
    { request: "the image as the body, `content-type: image/jpeg` (or png, webp).", res: photo, note: "What the check found arrives with the next result: `result.slots[<part id>].photos`." });
  route("GET", "/api/visits/<id>/files/<file>", "A stored photo or signature, by the `file` name the app gave it.", { res: file });
  route("POST", "/api/visits/<id>/signature/<item id>", "A signature drawn on the device, as PNG. Optional `?name=` for the name of the person signing. Taken only when the item's state is `ready`.", { request: "the PNG as the body.", res: signature });
  route("POST", "/api/visits/<id>/chat", "An exported WhatsApp chat: `_chat.txt`, or the zip WhatsApp makes with its media.", { request: "the file as the body. Sent here: `data/samples/whatsapp/_chat.txt`.", res: chat });
  route("POST", "/api/visits/<id>/files/<file>/unfit", "The installer says a photo is not right. It no longer fills its slot, and if it came in over WhatsApp the sender is asked to send it again.",
    { request: "`{reason}`, a short sentence; optional.", res: need(await call("POST", `${V}/files/${photo.data.file}/unfit`, { json: { reason: "Too dark or blurry" } }), 200, "unfit"), note: "`told` says whether a WhatsApp message went out. The photo then has `usable: false`, `marked: true` and the reason." });
  route("POST", "/api/visits/<id>/phone", "The customer's phone number for this visit.", { request: "`{phone}` with the country code; an empty value removes it.", res: phone });

  say("## The event stream");
  route("GET", "/api/visits/<id>/events", "Server-sent events (`EventSource`). One `hello` on connect, a `result` whenever the result changed (then fetch the visit again), a `position` whenever the installer's position changed, a `notice` when a WhatsApp message came in, and a comment line every 25 seconds to keep the connection open.",
    { res: { status: 200, kind: "text/event-stream" }, show: events.split("\n\n").filter((e) => e.startsWith("event:")).filter((e, i, all) => all.findIndex((x) => x.split("\n")[0] === e.split("\n")[0]) === i).map((e) => (e.length > 900 ? e.slice(0, 900) + "…" : e)).join("\n\n") });
  say("`result`: `version` (compare with the visit's), `changed` (what changed, with `from` and `to` states and the new `valueLabel`; use it to highlight items) and `sources`. `position`: see below; `{\"cleared\": true}` when the dot was removed. `notice`: `{source: \"whatsapp\", sender, kind: \"photo\" | \"text\" | \"voice\", text, file, fits, usable, reason, noted}`; `fits` is the photo slot it filled or null, `noted` the answers it filled.");

  say("## Floor plan, scan and the 3D model");
  route("POST", "/api/visits/<id>/plan/photo", "A photo of a paper floor plan. Answers with a first guess of the four corners of the outer walls (top-left first, clockwise, as fractions of the picture) and the room names read on the plan.", { request: "the image as the body.", res: planPhoto });
  route("POST", "/api/visits/<id>/plan?width=<metres>&labels=<json>", "The flattened plan picture. It is traced into rooms and becomes the visit's 3D model. `labels` are the room names with their points in the flat picture.", { request: "the flattened image as the body.", res: plan });
  route("POST", "/api/visits/<id>/scan", "A 3D scan of the house as OBJ or PLY, instead of a paper plan. Optional `?up=y` or `?up=z`.", { request: "the scan file as the body. Sent here: `data/samples/scan.obj`.", res: scan });
  route("POST", "/api/visits/<id>/plan/trace", "Rooms whose floor corners were marked one by one (in metres).", { request: "`{rooms: [{name, points: [[x, y], …]}]}`.", res: trace });
  route("GET", "/api/visits/<id>/plan", "The plan: its rooms, their outlines for a 2D map (`outline`, metres), the pins that link places to checklist items (`kind`: `open`, `done`, `hazard`), hazards, and where the installer is.", { res: planNow });
  route("POST", "/api/visits/<id>/plan/pin", "A pin placed by hand: a checklist item or photo slot at a place on the plan.", { request: "`{id, x, y}` with x and y from 0 to 1 across the plan.", res: pin });
  route("POST", "/api/visits/<id>/plan/room", "A room's name. Pins are placed by room names.", { request: "`{id, name}`.", res: room });
  route("GET", "/api/visits/<id>/twin", "The 3D model as a page of its own, for an `<iframe>`. It takes `postMessage({type: \"figure.call\", name, args}, origin)` from the app's own origin only (`set_pins`, `set_marker`, `clear_marker`, `set_hazards`, `highlight_part`, …) and posts `{type: \"figure.pin\", id}` when a pin is tapped.", { res: twin, summary: true });

  say("## Where the installer is");
  route("POST", "/api/visits/<id>/position", "Where the phone says it is. The server adds the room and the hazards within 1.5 m, and passes it on to every open page. `alert` lists a hazard the first time it comes within reach; `near` lists all that are close now. Positions with `source` `conversation` or `photo` are set by the server itself, from a heard line or an accepted photo, and carry it under `reason`.",
    { request: "`{x, y}` in metres or `{u, v}` from 0 to 1 across the plan, optional `heading_deg` (clockwise, 0 is the back of the plan), `source` (`tap`, `sensors`, `xr`, `sample`), `accuracy` in metres; or `{clear: true}`.", res: position });
  route("GET", "/api/visits/<id>/position", "The last position and the trail walked so far.", { res: positionNow });

  say("## Voice");
  route("POST", "/api/listen", "Speech to text.", { request: "the recording as the body: WAV or Ogg Opus. Sent here: a line of the sample conversation.", res: heard });
  route("POST", "/api/speak", "Text to speech. Answers with the audio itself.", { request: "`{text}`, up to 1400 characters.", res: spoken, summary: true });

  say("## The homeowner's link", "The installer makes a link; the homeowner opens it, gets a code by text message, and can then add the photos that are missing. In these examples a stand-in sent the code, and the code is 4711.");
  route("POST", "/api/visits/<id>/link", "Makes a new link for the visit (the previous one stops working). Needs the visit's phone number.", { res: link });
  route("GET", "/api/h/<token>", "What the homeowner's page may know. Before the code: only the last digits of the number.", { res: before });
  route("POST", "/api/h/<token>/code", `Sends the code. At most once a minute and ${LINK.maxSends} times per link.`, { res: code });
  route("POST", "/api/h/<token>/verify", "Checks the code. The answer carries a `session` value; send it as the `x-session` header from then on.", { request: "`{code}`.", res: verified, note: `A wrong code answers \`${wrong.status}\`: \`${wrong.data.error}\`` });
  route("GET", "/api/h/<token>", "With the `x-session` header: the photos that are still needed.", { res: after });
  route("POST", "/api/h/<token>/photo?slot=<part id>", `A photo for one of the wanted slots, with the \`x-session\` header. Without it the answer is \`${refused.status}\`: \`${refused.data.error}\``, { request: "the image as the body.", res: homePhoto });

  say("## WhatsApp webhooks", "For the Vonage Messages API. A webhook is taken when Vonage signed it (`Authorization: Bearer <JWT>` made with `VONAGE_SIGNATURE_SECRET`) or when its address carries `?key=<WEBHOOK_SECRET>`. Both routes are open without the access key.");
  route("POST", "/webhooks/inbound", "An inbound message. A text, an image or a voice message from a number that is linked to a visit becomes a source of that visit, and the sender gets a short reply saying what is still missing. Other numbers are ignored (`{\"ignored\": true}`).", { request: json(inboundBody), res: inbound,
    note: sent.replies.length ? `The reply that went out (to a stand-in here): \`${JSON.stringify(sent.replies[0].text)}\`` : null });
  route("POST", "/webhooks/status", "Delivery reports. They are accepted and not used.", { res: status });

  say("## Samples, numbers and playback");
  route("GET", "/api/samples", "The recorded sample conversation, for showing voice without a microphone.", { res: samples });
  route("GET", "/api/samples/<nn-name>.ogg", "One line of it, as audio.", { res: ogg });
  route("GET", "/api/samples/plan.jpg", "The sample floor plan photo.", { res: planJpg });
  route("GET", "/api/samples/scan.obj", "The sample 3D scan.", { res: scanObj, summary: true });
  route("GET", "/api/samples/walk", "The sample walk through the sample plan: waypoints as fractions of the plan.", { res: walk });
  route("GET", "/api/stats", "Per visit: how many model requests were made, how many came from the cache, the time and tokens they took, how often the result changed, and the score against the answer key where there is one.", { res: stats });
  route("GET", "/api/live?id=<visit id>", "A recorded visit step by step, for \"Play as live visit\": the result after the first 14 lines, 24 lines and so on, each with what `changed`.", { res: live, show: { id: live.data.id, template: "the template", transcript: "the conversation", steps: live.data.steps.slice(0, 2).map((s) => ({ upTo: s.upTo, timeSeconds: s.timeSeconds, changed: s.changed, result: "the result at this point" })).concat(`… ${Math.max(0, live.data.steps.length - 2)} more`) } });
  route("GET", "/api/visit?id=<visit id>", "The older form of `GET /api/visits/<id>`. Same answer.", { res: older, show: { id: older.data.id, version: older.data.version, "…": "as above" } });

  say("## Pages and files", "| Address | What |", "| --- | --- |", "| `/` | the full checklist |", "| `/visit.html?visit=<id>` | the installer's view |", "| `/plan.html?visit=<id>` | floor plan, scan and model |",
    `| \`/h/<token>\` | the homeowner's page (${page.status}, open without the access key) |`, "| `/lib/checklist.mjs`, `/lib/plan.mjs` | the checklist rules and the plan arithmetic, as modules the pages import |", "| `/sw.js` | the service worker that keeps the installer's view for offline use |");

  // every route has an example
  const missing = app.routes.filter(([method, pattern]) => !used.some(([m, p]) => m === method && pattern.test(p))).map(([method, pattern]) => `${method} ${pattern}`);
  if (missing.length) throw new Error("Routes without an example: " + missing.join(", "));
  mkdirSync("docs", { recursive: true });
  writeFileSync(join("docs", "api.md"), out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n");
  console.log(`docs/api.md written: ${app.routes.length} routes, ${used.length} calls, ${out.join("\n").length.toLocaleString("en-GB")} characters.`);
} finally {
  server.close(); server.closeAllConnections?.();
  await wait(200);
  try { rmSync(root, { recursive: true, force: true }); } catch { /* a temp folder */ }
  process.exit(process.exitCode || 0);
}
