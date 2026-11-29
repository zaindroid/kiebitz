# Kiebitz

A site visit copilot for solar, battery and heat pump installers. It fills the installer's checklist from
the visit's conversation, messages and photos, shows the evidence behind every answer, and says what is
missing or unclear before the installer leaves the house.

Kiebitz is German for lapwing. "Kiebitzen" means looking over someone's shoulder.

Built for the Reonic track at BIG BERLIN HACK.

**LiDAR scanning works only in the iPhone and iPad version of the app**, on a device with a LiDAR sensor. The
web app does everything else in any phone browser, and takes the house as a scan file (OBJ or PLY), a photo
of the floor plan, or rooms walked with the camera instead.

## Why it stands out

- **Never invents a fact.** The model does not write into the checklist. Every value is tied by code to an
  exact transcript line, a message or a photo, and one tap shows it. What cannot be tied stays open.
- **Scored, not claimed.** Against hand-written answer keys for the three recorded visits: 113 of 117
  checklist items correct and none wrong. The rest are left open, not guessed. `tools/score.mjs` reruns it,
  and the app shows the same score under "How we know".
- **Live during the visit.** The checklist fills while the installer talks. "Play as live visit" replays a
  recorded visit line by line and shows each item turn from missing to answered, with its quote.
- **Photos that are read, not just stored.** Each photo is checked for glare, blur and the right subject,
  put in its slot, and the printed values on meters, nameplates and cabinets are read and compared with what
  was said. A difference is a conflict the installer settles with one tap.
- **"You cannot leave yet."** One verdict counts what would bring the installer back: required answers and
  photos that are missing, unclear or rejected. It is spoken aloud on the phone.
- **The house as a 3D model.** From a floor plan photo, a LiDAR scan (OBJ or PLY) or rooms walked with the
  camera, with pins where the meter, the cabinet and the heat pump go, and the installer's position on it.
- **The homeowner closes the gaps.** After the visit a link goes to the homeowner; a code to their phone
  opens it, and the missing photos they add are checked the same way.
- **WhatsApp in.** Photos, voice messages and texts sent on WhatsApp land in the visit, and a short reply
  says what is still missing.
- **Works with no signal.** The installer's page keeps working in a cellar and sends what it collected when
  the connection is back.

## What it does

- **Closed items** (single-choice items and checkboxes) are answered from the conversation in three passes:
  the whole conversation, each passage on its own, then the line that states each answer. Combining the
  passes is plain code. When the passes disagree the item is marked unclear and nothing is picked.
- **Free-text items** (meter number, roof pitch, passage sizes, notes) are proposed by a text model, and
  code keeps a value only when the decision model confirms that an exact line states it. A value that is
  corrected later replaces the earlier one, which is kept and shown.
- **Photos** are checked one by one: usable or not (glare, dark, blocked, blurred) with the reason, which
  upload slot they fill, and risk flags for that slot. For meter, nameplate and cabinet photos the printed
  values are read and compared with what was said. Equal means confirmed; different is a conflict that
  shows the photo and the line.
- **The verdict** counts what would bring the installer back: required items that are missing or unclear,
  and required photo slots that are empty or only have a rejected photo.
- **Signatures** are never filled in. They are drawn by a person, and only once everything else in their
  segment is done.

The model never writes a fact straight into the checklist. A value is kept only when code can tie it to an
exact transcript line, a message or a photo. Otherwise the item stays missing or unclear.

## Setup

Node 20.6 or newer. There are no packages to install.

    cp .env.example .env        # then fill in the keys
    npm test                    # runs without keys and without a network
    npm start                   # the web app, on http://localhost:8787

`.env` is never committed. Keys are read from the environment only and are never printed, logged or cached.
Every key is optional: a part whose key is missing says so, and the rest works.

| Variable | Used for |
| --- | --- |
| `GEMINI_API_KEY` | all Gemini calls (see below) |
| `GRADIUM_API_KEY` | speech to text and text to speech |
| `F13_API_KEY`, `F13_BASE_URL`, `F13_MODEL` | floor plan picture to SVG |
| `VONAGE_API_KEY`, `VONAGE_API_SECRET` | codes for the homeowner link, WhatsApp replies |
| `VONAGE_WHATSAPP_NUMBER` | the sandbox number replies are sent from |
| `VONAGE_SIGNATURE_SECRET` or `WEBHOOK_SECRET` | proving that a webhook comes from Vonage |
| `CLICKHOUSE_URL`, `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD` | the run log; without them it goes to `out/log.jsonl` |
| `PORT`, `HOST`, `PUBLIC_BASE_URL`, `TRUST_PROXY` | where the app listens and how its links are written |
| `APP_KEY` | when set, every page and route except the homeowner link and the webhooks needs this key: open the app once with `?key=<value>` |

## For the frontend

`docs/api.md` lists every route with its method, request, a real response, the event stream messages,
the error format, the upload limits and how the access key works. It is generated, not written by hand.

## The pages

| Page | For |
| --- | --- |
| `/` | The start page: begin a new visit, try the demo, or go back to a recent visit. |
| `/index.html` | The command center: the full checklist with the verdict, quotes, photos, the conversation, and "Play as live visit". |
| `/visit.html` | The installer's view for a phone: talk, the open photos and answers each with one action, and a conflict settled with one tap. |
| `/plan.html?visit=<id>` | A floor plan photo, a 3D scan, or rooms walked with the camera, to a 3D model with pins. |
| `/h/<token>` | The homeowner's page for adding missing photos after the visit. |

## Partner technologies

Google DeepMind (Gemini), Gradium, Vonage and ClickHouse each do a real job in the app, F13 traces the floor
plan, and Aikido scans this repository (see Security notes).

| Service | Used for | Where |
| --- | --- | --- |
| Gemini Decisions API, `gemini-decision-1` | Closed questions over the conversation and passages, locating the line, checking each free-text value against its line, photo quality, photo slot and risk flags | `core/decide.mjs` |
| Gemini `gemini-4-neon` (generateContent, JSON schema) | Proposing free-text values with their lines, one request per visit | `core/generate.mjs`, `core/values.mjs` |
| Gemini `gemini-4-hydrogen` (generateContent, JSON schema) | Reading printed values off meter, nameplate and cabinet photos; suggesting the corners and room names of a floor plan photo | `core/photos.mjs`, `core/pins.mjs` |
| Gradium `POST /api/speech/asr` | Speech to text: hold to talk, WhatsApp voice messages, the sample conversation | `core/listen.mjs` |
| Gradium `POST /api/speech/tts` | Text to speech: the spoken verdict, recording the sample conversation | `core/speak.mjs` |
| F13 `POST <F13_BASE_URL>/chat/completions` | Tracing the flattened floor plan picture into SVG | `twin/plan.mjs`, `core/vector.mjs` |
| Vonage Verify `/verify/json`, `/verify/check/json` | The code sent to the homeowner's phone before an upload is taken | `core/homeowner.mjs` |
| Vonage Messages API sandbox | Inbound WhatsApp messages (webhooks) and the short reply with what is still missing | `core/whatsapp.mjs` |
| ClickHouse HTTP interface (optional) | One row per model call and per result change | `core/runlog.mjs` |

Every model call goes through a client with a disk cache (`.cache/`), retries and a time limit, so a visit
is only paid for once while developing.

## Tools

    node --env-file=.env kiebitz.mjs visit <checklist.json> <transcript.json> [--out out/visit.json] [--dry] [--debug]
        One visit on the command line: the verdict, then every item with its quote. --dry only counts requests.
    node --env-file=.env tools/score.mjs [--rows]
        Runs the three recorded visits and scores them against the answer keys in data/answers/. Writes out/score.json.
    node --env-file=.env tools/prepare-live.mjs
        Works out the steps of "Play as live visit" once, so playing them in the app is instant.
    node --env-file=.env tools/load-photos.mjs [--dry]
        Assigns data/reonic/photos/* to the recorded visits where a read value or a visible feature ties a
        photo to exactly one visit. The rest stay unassigned and can be added by hand in the app.
    node --env-file=.env tools/make-sample.mjs [--check]
        Records the sample conversation in data/samples/conversation/ with Gradium voices.
    node --env-file=.env tools/try-plan.mjs <picture> [width in metres]
        Floor plan picture to SVG, rooms and a figure, without the app.
    node --env-file=.env tools/make-api-docs.mjs
        Writes docs/api.md: every route with a request and the response the app really gave.
    node tools/make-scan-sample.mjs
        Writes data/samples/scan.obj, a small house as a 3D mesh, for showing the scan import without a scanner.
    node twin/build-twin.mjs <figure.json> <out.html>
        A figure to a page that shows only the 3D model.
    node --env-file=.env tools/try-decision.mjs checklist|photo <checklist.json> <transcript.json|photo>
        One raw request to the Decisions API, for looking at its answers.
    node --env-file=.env tools/try-vonage.mjs send|check|cancel ...
        Vonage Verify by hand. "send" sends a real text message.
    node tools/dev-fake.mjs
        The web app with stand-in models: no keys, no network. For working on the pages.

## Answer keys and the score

`data/answers/visit-N.json` is a hand-written key for each recorded visit: for every single-choice item,
checkbox and free-text item, the expected value and the line that states it, or `null` where the
conversation does not settle it. `tools/score.mjs` counts per visit: correct, wrong, left open although
stated, filled although not stated, and whether the quote is on the expected line. The same score is shown
in the app under "How we know", next to the number of model requests and the time they took.

## Visits and uploads

A visit is a folder `data/visits/<id>/` (not in git) with `visit.json` and its files. `visit.json` lists the
sources in the order they came in: transcript lines, messages and photos, each with its time and where it
came from. The three recorded visits are seeded from `data/reonic/` on first start. After every new source
the result is worked out again and the open pages are told what changed (server-sent events).

Uploads are checked by their first bytes, not by their name or declared type: photos JPEG, PNG or WebP up
to 12 MB, audio up to 25 MB, text up to 2 MB. Files are stored under generated names; a client's file name
is never used as a path.

## WhatsApp

- **An exported chat**: `POST /api/visits/<id>/chat` takes `_chat.txt` or the `.zip` WhatsApp exports,
  with its media. Both date formats, multi-line messages and attached file names are read. A message
  becomes a source with its sender and time, and is shown as evidence like a quote. Photos go through the
  photo check; voice messages are written down first.
- **Live**: point the Vonage sandbox webhooks at `POST /webhooks/inbound` and `POST /webhooks/status`.
  A webhook is taken only when Vonage signed it (`VONAGE_SIGNATURE_SECRET`) or when it carries
  `?key=<WEBHOOK_SECRET>`. Messages from a number that is not linked to a visit are ignored. After each
  message the sender gets one or two lines saying what is still missing, at most one message a second.
  Link a number with `POST /api/visits/<id>/phone` or the field on the checklist page.

## The homeowner's link

"Make a link for the homeowner" on the checklist page gives a link to `/h/<token>`. The page shows nothing
about the visit until a 4 digit code, sent to the visit's phone number with Vonage Verify, has been
entered. Tokens are random and only their hash is stored. A link works for 48 hours; five wrong codes lock
it; at most five codes are sent per link.

## Floor plan to 3D

`/plan.html` takes a photo of a floor plan. A vision model suggests the four corners of the outer walls
and reads the room names; the corners are then dragged into place by hand. The photo is flattened in the
browser (`warp` in `twin/plan.mjs`), sent to the vector model, and the returned SVG is cleaned (scripts,
event attributes, foreign objects and links are removed) before its paths are read as numbers. It is never
put into a page. Rooms are found from the traced walls, or from the traced room shapes when there are no
walls, and become prisms of a figure that `twin/build-twin.mjs` turns into the 3D page.

On the checklist page the model shows pins where photos and findings belong (meter cabinet, heat pump
indoor unit, narrow passage), placed by the room names on the plan or by hand, and marks hazards. Tapping
a pin opens its checklist item. The model is its own document in a frame and only takes messages from the
app's own origin.

## 3D scans

Instead of a paper plan, `/plan.html` also takes a 3D scan of the house: an OBJ or PLY file as scanner apps
export it, made with a LiDAR phone or from photos. `core/scan.mjs` reads the points (and, for a mesh, takes
more points across each triangle), keeps those between 1.0 and 1.9 m above the floor, which is above the
furniture and below the door heads, and drops them onto a 5 cm grid. Cells with enough points are wall.
The rooms are then found on that grid by the same code that reads a traced plan: door openings are
closed, and every space that is shut in is a room. The space that reaches the edge of the grid is the
outside, and the hollow between the two faces of a wall is not a room. A scan is in metres, so the
model has the real sizes. Which axis points up is worked out from the scan, or given with `?up=y` or `?up=z`.

A scan has no room names. They are typed in under "Room names" on the plan page, and the pins follow
them (the meter cabinet in the hall, the indoor unit in the boiler room, the narrow passage on the stairs).

A web page cannot read a phone's LiDAR sensor itself, so the scan comes in as a file. What a page can do
on a phone whose browser has AR tracking (WebXR, today Chrome on Android) is walk the rooms: "Or walk the
rooms with the camera" lets you aim at each corner of a floor and mark it, room by room, and builds the
plan from those corners (`POST /api/visits/<id>/plan/trace`).

## Where the installer is

Once a visit has a plan, the installer's view shows it as a map under "Where you are", and the checklist
page shows a "you are here" dot on the 3D model. A position is posted to `POST /api/visits/<id>/position`
(in metres, or as fractions across the plan) and passed on at once to every open page of that visit, with
the room it is in and any marked hazard it is close to. It is kept in memory only and never fills
anything in the checklist.

Without any tracking the app still knows roughly where the installer is. After each new line it asks the
decision model which room of the plan the conversation is in now, and moves the dot to that room when
the answer is sure (0.75 or more; `core/whereabouts.mjs`). An accepted photo moves the dot to the pin of
the slot it filled. Such a position carries its reason, the line or the photo, and it overrides counted
steps. A hazard within 1.5 m is reported once.

The phone can also find its position itself, in three ways (`public/locate.js`, arithmetic in `public/pose.js`):

| Way | How | Needs |
| --- | --- | --- |
| camera | the browser's AR tracking: camera and motion sensors together, to a few centimetres | a browser with WebXR, a secure address (https or localhost) |
| steps | a step counter from the accelerometer, and the compass for the direction; good to a metre or two, and it drifts | motion sensors, a secure address; iOS asks for permission |
| tap | a tap on the map | nothing |

Camera and steps need a start: tap the map where you stand, then "Set which way I face" and tap a spot
in that direction. Counted steps only move the dot inside the room it is in; it waits at the wall until a
line or a photo says which room is next. On an iPhone, Safari asks for "Motion & Orientation Access" when
"Follow me by my steps" is tapped. "Play sample walk" moves the dot
through the sample plan without a device (`data/samples/walk.json`).

## Working offline

The installer's view keeps working without a connection.

- A service worker (`public/sw.js`) keeps the app shell, so the page opens with the network off.
- The last result of each visit and the list of visits are kept in IndexedDB. What is still open is worked
  out on the phone from that result with plain code, including the template's show and hide rules
  (`public/open.js`, and the same `core/checklist.mjs` the server uses).
- Photos and typed or spoken lines go into a queue in IndexedDB. The header shows "Offline, N waiting".
  When the connection is back the queue is sent in order, and the checklist updates.
- The four abilities sit behind one interface in `public/providers.js`, each with an online and an offline
  provider, and one switch: automatic from the connection, plus "Work offline" at the bottom of the page.

| Ability | Online | Offline |
| --- | --- | --- |
| decide | the server and its models | Chrome's built-in model (`LanguageModel`) when it is ready, as a hint only; the line waits in the queue and the server decides later |
| read | the server reads photos | nothing can; the photo waits in the queue |
| listen | Gradium speech to text | the browser's on-device recognition if it has one, else typing |
| speak | Gradium text to speech | Phonon if its files are under `public/vendor/phonon/` and the model loads, else the browser's `speechSynthesis` |

Phonon needs the `phonon-tts` package and a 64 MB model. Neither is in this repository, so the browser's
own voice is what speaks offline today. A signature and a new visit need a connection.

## The run log

Every model call is logged with its visit, pass, model, time, tokens and whether it came from the cache,
and so is every change of a result. With `CLICKHOUSE_URL` set the rows go to ClickHouse over HTTP (tables
`kiebitz_calls` and `kiebitz_changes`, created on first use); without it they are appended to
`out/log.jsonl`. `GET /api/stats` returns the totals per visit and the score.

## Security notes

- The app listens on `127.0.0.1` unless `HOST` says otherwise. The installer's pages and the `/api/visits`
  routes have no login of their own: put the app behind something that does before exposing it. The
  homeowner's link and the webhooks are the two parts made to be reached from outside.
- Pages are built with DOM calls and `textContent`, never `innerHTML`. The Content-Security-Policy allows
  no inline scripts or styles; the 3D model page is the one exception and allows exactly its two inline
  scripts by their hashes.
- POST routes are rate limited per IP address (tighter for sending and checking codes, wider for positions,
  which a followed phone sends a few times a second), request bodies have
  size limits, and errors are answered with a plain sentence, never a stack.
- Credentials for Vonage are only ever sent to Vonage's own hosts, also when fetching message media.
- No packages are installed: the app is Node's standard library plus the files here, so there is no
  dependency to go out of date. Keys live only in `.env`, which is never committed.

## Docker

    docker build -t kiebitz .
    docker run --rm -p 8787:8787 --env-file .env -v kiebitz-visits:/app/data/visits kiebitz

The image is `node:22-alpine`, runs as the non-root `node` user and contains only the files the app reads.
Keys are given at run time; none are in the image.

## Layout

    core/checklist.mjs   template rules: flatten, show/hide, tasks per item
    core/questions.mjs   template -> closed questions (transcript and photo)
    core/passages.mjs    transcript -> overlapping passages; a quote is always a copied line
    core/decide.mjs      Decisions API client
    core/generate.mjs    Gemini generateContent client (JSON answers)
    core/visit.mjs       the passes, the combining rules, slots, signatures and the verdict
    core/values.mjs      free-text values, each checked against its line
    core/photos.mjs      photo check, slots, and printed values against said values
    core/store.mjs       visits on disk
    core/engine.mjs      works a visit out again after each new source and tells the pages
    core/live.mjs        a recorded visit step by step
    core/listen.mjs      speech to text        core/speak.mjs    text to speech
    core/whatsapp.mjs    chat exports, zip, Vonage Messages, webhook signatures
    core/homeowner.mjs   the homeowner's link and Vonage Verify
    core/pins.mjs        pins and hazards on the model, corner suggestion
    core/scan.mjs        3D scans: OBJ and PLY, the wall grid, rooms
    core/position.mjs    where the installer is: room, nearby hazards, live to the pages
    core/whereabouts.mjs the room from what is said, the place from an accepted photo
    core/runlog.mjs      the run log           core/score.mjs    the score
    core/uploads.mjs     what an upload really is, and the size limits
    twin/plan.mjs        floor plan: warp, SVG cleaning and reading, rooms, figure
    twin/build-twin.mjs  figure -> the 3D model page
    server.mjs           the web server and its routes
    public/              the pages
    tools/               command line tools
    test/                npm test; stand-ins for every model in test/fake.mjs
    data/reonic/         the checklist template and three recorded visits
    data/answers/        answer keys            data/samples/     sample conversation, chat export, floor plan

`vendor/figure-kit` is an earlier MIT-licensed library by the same author. It reads a figure, builds its
mesh and runs the 3D view; `twin/build-twin.mjs` uses it unchanged.
