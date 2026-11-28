# Build plan

Work through the tasks in order on branch `core`. Each task ends with its check passing, `npm test` green,
one commit and a push. Do not stop to ask. If an outside service blocks a task for more than 20 minutes,
write what happened to `out/blocked.md`, finish the parts that do not need the service, and go to the next task.

## Rules for every task

- Commits: use the git identity already configured in this folder. One short line per commit, written like
  the existing ones. No co-author lines, no trailers, no tool or assistant names anywhere in the repo.
- Keys are read from `process.env` only (`node --env-file=.env`). Never print, log, commit or cache a key.
  Before each commit run `git diff --cached` and check that no key value from `.env` is in it.
- No npm dependencies. Node 20.6+, built-in modules and `fetch` only. If a task truly cannot be done
  without a package, note it in `out/blocked.md` and skip that part.
- Every model call goes through a client with a disk cache and retry, like `core/decide.mjs`.
- The model never writes a fact straight into the checklist. A value is kept only when code can tie it to
  an exact transcript line, a message or a photo. Otherwise the item stays missing or unclear.
- Browser code: build with DOM calls and `textContent`, never `innerHTML`. Keep the CSP in `server.mjs`
  working: no inline scripts, no inline style attributes in markup.
- Uploads: check type and size (photos jpeg/png/webp up to 12 MB, audio up to 25 MB, text up to 2 MB),
  store under `data/visits/` (git-ignored) with generated names, never use a client file name as a path.
- New logic gets a test in `test/` that runs without network, using stand-ins as in `test/fake.mjs`.
- Wording in the UI: plain and short. No emojis.

## 1. Answer key and score

- Read the three transcripts in `data/reonic/` yourself. Write `data/answers/visit-N.json`: for every Radio,
  Checkbox part and Freetext item the conversation settles, the expected value and the `timeSeconds` of the
  line that states it; `null` where the conversation does not settle it. Where a value is corrected later,
  the later one is expected and the earlier one is listed under `earlier`.
- `tools/score.mjs`: runs all three visits and prints per visit: correct, wrong, left open although stated,
  filled although not stated, quote on the expected line. Writes `out/score.json`.
- Check: `node --env-file=.env tools/score.mjs` prints a table for three visits.

## 2. Free-text items

- `core/values.mjs`: for Freetext items (meter number, meter reading, roof pitch, passage sizes, distances,
  notes). One `gemini-4-neon` request per visit via `…/v1beta/models/gemini-4-neon:generateContent` with a
  JSON response schema: per item `{value, lineSeconds, earlier:[{value, lineSeconds}]}` or null.
- Code then checks each answer: the line exists; `gemini-decision-1` (noul, 0.8 or more) confirms that this
  line states this value. Failed checks are dropped. A later value replaces an earlier one and the earlier
  one is kept under `other`, same shape as closed questions.
- Merge into `runVisit` so text fields stop being "pending". Add to the score in task 1.
- Check: visit 3 gives roof pitch 35 with earlier 40, and the meter number, each with its line.

## 3. Visit store and live updates

- `core/store.mjs`: a visit is a folder `data/visits/<id>/` with `visit.json` (sources: transcript lines,
  messages, photos, each with time and origin) and files. The three Reonic visits are seeded from
  `data/reonic/` on first start.
- Server: `POST /api/visits` (new visit), `POST /api/visits/<id>/text` (a line or a whole transcript),
  `POST /api/visits/<id>/photo`, `GET /api/visits/<id>` (result), `GET /api/visits/<id>/events` (SSE: a
  message whenever the result changes). Results are recomputed after each new source; the cache keeps it fast.
- Page: listens to events and updates items in place; an item that just changed is highlighted briefly.
- Check: posting a line that answers an open item flips it on the open page without reload.

## 4. Photos

- `core/photos.mjs`, per photo, with `gemini-decision-1` using `photoQuestions` and `riskQuestions` from
  `core/questions.mjs`: usable or not (glare, dark, blurred, blocked) with the reason in words; which slot
  it fills (same-label slots are already merged); risk flags for that slot only.
- Reading: for meter, type-plate and cabinet photos, `gemini-4-hydrogen` returns the printed values as JSON.
  Compare with what was said: equal means confirmed; different means the item becomes a conflict showing
  both, with the photo and the line. Example to get right: visit 3 meter reading said versus shown.
- Photo slots become tasks in the result: filled (with thumbnail), rejected (with reason), missing.
  Required empty slots count in the verdict.
- `tools/load-photos.mjs`: assigns `data/reonic/photos/*` to the three visits where a read value or a
  clearly matching feature ties a photo to one visit; the rest stay unassigned and can be added by hand.
- Check: a dark or blurred photo is rejected with its reason; a good meter photo fills its slot and its
  reading is compared with the transcript.

## 5. Installer view

- `public/visit.html` for a phone: verdict on top, then only what is still open, each with one action
  (take photo, say it, type it). A full-checklist view stays available (the current page).
- Photo capture with `<input type="file" accept="image/*" capture="environment">`; result of the check
  shown on the photo within the same screen, with "retake" when rejected.
- Signature items: a draw pad per signature, enabled only when the segment is ready, saved as PNG.
- Check: on a 390 px wide screen no horizontal scroll, every open item reachable in two taps.

## 6. Voice

- Read Gradium's current API docs first (speech to text, text to speech, Phonon on-device voice).
- `core/listen.mjs` and `core/speak.mjs`: server routes `POST /api/listen` (audio in, text with times out)
  and `POST /api/speak` (text in, audio out) using `GRADIUM_API_KEY`.
- Installer view: hold-to-talk records with MediaRecorder, the text goes in as conversation lines; a
  "what is missing" button speaks the verdict.
- Keep one recorded sample conversation in `data/samples/` so the feature can be shown without a microphone.
- Check: a spoken sentence answering an open item fills it, with the spoken line as the quote.

## 7. Offline

- The four abilities sit behind one interface in the browser: `decide`, `read`, `listen`, `speak`, each
  with an online and an offline provider, and one switch (automatic on `navigator.onLine`, plus a manual
  toggle for showing it).
- Offline: a service worker serves the app shell; captured photos, typed and spoken lines go into an
  IndexedDB queue; the header shows "Offline, N waiting"; on reconnect the queue is sent in order.
- Offline checks that are plain code still run: which required items and slots are open, show/hide rules.
- Offline speaking: Phonon in the browser if its model loads, else `speechSynthesis`. Offline listening:
  the browser's on-device recognition if available, else typing. Offline closed questions: Chrome's
  built-in model (`LanguageModel`) when `availability()` says ready, else the item waits in the queue.
- Check: with the network off, the open-items list still works, a photo and a typed line are queued, the
  verdict is spoken; with the network back, both are sent and the checklist updates.

## 8. WhatsApp

- `core/whatsapp.mjs`: parser for an exported chat (`_chat.txt`, both the bracketed and the dash date
  formats, multi-line messages, attached file names). Messages become sources with sender and time.
  `POST /api/visits/<id>/chat` takes the export plus its media files.
- Live: Vonage Messages API sandbox. `POST /webhooks/inbound` and `/webhooks/status`; text, image and audio
  messages are added to the visit linked to the sender's number (audio through task 6). Outbound reply via
  `https://messages-sandbox.nexmo.com/v1/messages` with basic auth: after each message, answer with what
  is still missing in one or two lines. Respect one message per second. Verify the webhook's signature or
  a shared secret in the URL; ignore numbers that are not linked to a visit.
- Evidence from a message is shown like a quote, labelled with sender and time.
- Check: importing a sample export fills an item with a message as evidence; a test posts a sample inbound
  webhook body and sees the item filled.

## 9. Homeowner link with code

- `GET /h/<token>`: a page where the homeowner adds missing photos after the visit. Before upload, a code
  is sent to the visit's phone number with Vonage Verify (`/verify/json`, `/verify/check/json`), as in
  `tools/try-vonage.mjs`. Tokens are random, expire after 48 hours, five wrong codes lock the link.
- Check: upload is refused without a verified code and accepted after it.

## 10. Floor plan to 3D

- Port the path from photo to model into JS (`twin/plan.mjs`): the page lets the user mark the four
  corners (pre-filled by a Gemini call returning corner points), warps the image in a canvas, sends it to
  the F13 model (`F13_BASE_URL`, `/chat/completions`, image as data URI), parses the returned SVG paths to
  polygons, and writes a figure for `twin/build-twin.mjs` (rooms as prisms). Strip scripts, event
  attributes and foreign objects from the SVG before any use.
- In the visit page, the model shows pins where photos and findings belong (meter cabinet, heat pump spot,
  narrow passage) and marks hazards with `set_hazards`; tapping a pin opens the item.
- The embedded twin only accepts `postMessage` from the app's own origin.
- Check: `data/samples/plan.jpg` to a 3D model in the page, with at least one pin linked to an item.

## 11. Run log

- If `CLICKHOUSE_URL` is set: one row per model call (visit, pass, model, ms, tokens, cached) and one per
  result change, over ClickHouse's HTTP interface. `GET /api/stats` returns totals per visit and the score
  from task 1; a small "How we know" panel shows them. Without the variable, everything works and logs to
  `out/log.jsonl`.
- Check: after one visit run, `/api/stats` returns request count, time and score.

## 12. Hardening and docs

- Rate limit per IP on all POST routes; body size limits; all errors return a plain message without stack.
- `Dockerfile` (node:22-alpine, non-root user, only needed files) and `.dockerignore`.
- README: what it does, setup, every outside API used and for what, how to run each tool, how the offline
  mode works, and that `vendor/figure-kit` is an earlier MIT-licensed library by the same author.
- Check: `npm test` green; `git grep` finds no key values; the app starts from the Docker image.
