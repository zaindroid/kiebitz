# Kiebitz API
For the frontend. Every example below is a response the app really gave: this file is written by
`tools/make-api-docs.mjs`, which starts the app, calls every route and records the answers. Long answers are cut
(`"… 12 more"`). Run the tool again after changing a route.

## Basics
- Requests and responses are JSON unless a route says otherwise. Uploads are sent as the raw file in the body (not as a form), with its content type.
- All times in a conversation are `timeSeconds`: seconds since the visit began. Ids of items, parts and slots are the ids of the checklist template.
- The server works a visit out again after every new source. `POST` routes answer at once; the new result follows on the event stream.

### Errors
Every error is a status code and one plain sentence. There is never a stack or a code to parse.
```json
{
 "error": "Unknown visit."
}
```
| Status | When | Example |
| --- | --- | --- |
| 400 | the request is malformed | `The request is not valid JSON.` |
| 401 | the access key is missing (plain text, see below), a webhook is not signed, or the homeowner has not entered the code | `This request is not signed.` |
| 403 / 423 | a wrong homeowner code / the link is locked after 5 wrong codes | `That code is not right. 4 tries left.` |
| 404 | unknown visit, file or link | `Unknown visit.` |
| 405 | the route exists but not with this method | `This method is not supported here.` |
| 409 | a signature for a segment that is not ready | `This part is not ready to sign yet.` |
| 413 | the body is over the limit | `The request is too large. The limit is 2 MB.` |
| 415 | the bytes are not what the route takes | `Only JPEG, PNG or WebP photos are taken.` |
| 429 | too many requests; the `retry-after` header says how many seconds to wait (here 60) | `Too many requests. Please wait a moment and try again.` |
| 500 | something broke on the server | `Something went wrong while working on this request.` |
| 503 | a service is not set up on this server (voice, vector model, codes) | `Voice is not set up on this server.` |

### Upload limits
The type is read from the first bytes of the file. The file name is never used.
| What | Types | Limit |
| --- | --- | --- |
| photo | JPEG, PNG, WebP | 12 MB |
| audio | WAV or Ogg Opus for speech to text | 25 MB |
| text | plain text or JSON | 2 MB |
| signature | PNG | 1 MB |
| 3D scan | OBJ, PLY (ascii or binary little endian) | 80 MB |
| chat export | `_chat.txt` or the zip with media | 60 MB |
| other JSON bodies | | 256 KB |

### Rate limits
Per IP address and minute: 120 `POST` requests, 900 position updates, 6 requests to send or check a homeowner code, 600 webhooks. `GET` is not limited.

### The access key
When the server is started with `APP_KEY`, every page and route needs the key, except the homeowner's page (`/h/<token>`, `/api/h/…` and the four files that page loads), the webhooks and `/api/health`.
- Open any page once with `?key=<APP_KEY>`. The server answers with a redirect to the same address without the key and sets a cookie (`kiebitz_key`, HttpOnly, SameSite=Lax, two days).
- After that the browser sends the cookie by itself, also for `fetch` and the event stream. There is no header to add.
- Without the key the answer is `401` and plain text, not JSON.
```
GET /api/visits                                   -> 401  Open this app with your access link.
GET /visit.html?visit=abc&key=example-access-key  -> 302  location: /visit.html?visit=abc   set-cookie: kiebitz_key=…; Path=/; HttpOnly; SameSite=Lax; Max-Age=172800
GET /api/visits   (with the cookie)               -> 200
GET /api/health   (no key)                        -> 200
GET /h/<token>    (no key)                        -> 200
```

## Visits

### `GET /api/health`
Is the server up. Open without the access key.

Response `200`:
```json
{
 "ok": true
}
```

### `GET /api/visits`
All visits. The three recorded visits (`seeded`) come first.

Response `200`:
```json
{
 "visits": [
  {
   "id": "transcript-1",
   "name": "First appointment - heat pump and PV",
   "sources": 324,
   "seeded": true
  },
  {
   "id": "transcript-2",
   "name": "First appointment - PV, battery and heat pump",
   "sources": 334,
   "seeded": true
  },
  "… 1 more"
 ]
}
```

### `POST /api/bookings`
A booking from the website where the customer booked. It opens a visit, brings what the customer already answered there, and greets them on WhatsApp with what they can send before the visit.

Request: `{name, phone?, job?, answers?: {question: answer}, notes?, greet?: false}`. Answers and notes are read like lines of conversation; their evidence has `origin: "booking"`.

Response `201`:
```json
{
 "id": "ac9484eb4f4d",
 "name": "Heat pump, Anna Example",
 "lines": 2,
 "greeted": true
}
```

`greeted` says whether the WhatsApp greeting went out. The customer's first own message is greeted instead when it did not.

### `POST /api/visits`
A new, empty visit.

Request: `{name?, phone?}`. The phone number links WhatsApp messages and the homeowner's code to this visit.

Response `201`:
```json
{
 "id": "28387b9f7975",
 "name": "Example visit"
}
```

### `GET /api/visits/<id>`
The visit as it stands: the template, the conversation, and the result. The first call for a visit waits up to 3 seconds for free-text values; if they take longer the answer goes out without them and they follow as an event.

Response `200`:
```json
{
 "id": "28387b9f7975",
 "name": "Example visit",
 "version": 5,
 "seconds": 0,
 "sources": 5,
 "phone": true,
 "template": {
  "type": "h360Offer",
  "blocks": [
   {
    "name": "PV",
    "segments": [
     {
      "name": "PV: Basic customer information",
      "items": [
       {
        "id": "6c27d96c-a094-4a04-a792-66b929c22029",
        "type": "Radio",
        "title": "Desired system size in kWp",
        "description": "How large does the customer imagine the PV system?",
        "required": true,
        "isDropdown": false,
        "parts": [
         {
          "id": "71481414-335a-49f3-998f-733251db7ab7",
          "text": "< 5 kWp"
         },
         "… 4 more"
        ]
       }
      ]
     },
     "… 1 more"
    ]
   },
   "… 1 more"
  ]
 },
 "transcript": {
  "meetingName": "Example visit",
  "segments": [
   {
    "timeSeconds": 5,
    "speaker": "Installer",
    "text": "Is the house a listed building?",
    "origin": "typed",
    "sourceId": "s1"
   },
   "… 3 more"
  ]
 },
 "result": "see below"
}
```

### The result
`result` of a visit after four lines and one photo. Its parts:
- `tasks`: one entry per single-choice item, checkbox part and free-text item, keyed by its template id. `state` is `filled`, `missing` or `unclear`. `kind` is `radio`, `checkbox` or `text`. `evidence` are exact lines of the conversation (`message: true` and `at` for a WhatsApp message, `origin` for typed or spoken lines). `other` lists a value that was said earlier or later. `candidates` are the options an unclear item is torn between. `confirmedBy` and `shown` appear when a photo agrees or disagrees.
- `facts`: things that are said and compared with photos but have no field of their own, such as the meter reading.
- `slots`: one entry per photo slot, keyed by the part id: `filled`, `rejected` (with `reason`) or `missing`, and its `photos` with what was read off them.
- `loosePhotos`: photos that fit no slot. `signatures`: `waiting`, `ready` or `signed` per signature item.
- `segments`: per segment whether it is `ready` to sign and what is still `open`. `hiddenItems`: items the template's show and hide rules hide.
- `verdict`: `ready`, the `blockers` (what would bring the installer back; `kind: "photo"` for photo slots), `toConfirm` (said two ways), `optional` (unclear but not required), `conflicts` (said against shown, each with its sentence in `text` and every photo in `photos`), `risks` (seen in photos), `pending` (counts).

A single-choice item that was answered:
```json
{
 "id": "e38f2040-5ad2-462f-8bc6-6a44b1dc9762",
 "itemId": "e38f2040-5ad2-462f-8bc6-6a44b1dc9762",
 "kind": "radio",
 "label": "Is the building listed (heritage protection)?",
 "segmentKey": "0.1",
 "state": "filled",
 "value": "5f14b66f-ab89-4d37-acaa-bddc0666d4fd",
 "valueLabel": "No",
 "confidence": 1,
 "evidence": [
  {
   "timeSeconds": 9,
   "speaker": "Customer",
   "text": "No, it is not listed. There is no heritage protection on it.",
   "context": "Installer: Is the house a listed building?",
   "score": 0.9694541734624559,
   "sure": true,
   "origin": "typed"
  }
 ]
}
```
A free-text item:
```json
{
 "id": "faf31360-166e-49e0-b2e1-0448c2138fc5",
 "itemId": "faf31360-166e-49e0-b2e1-0448c2138fc5",
 "kind": "text",
 "label": "Roof pitch",
 "segmentKey": "0.2",
 "state": "filled",
 "value": "35 degrees",
 "valueLabel": "35 degrees",
 "confidence": 0.98,
 "evidence": [
  {
   "timeSeconds": 14,
   "speaker": "Customer",
   "text": "The roofer said the roof pitch is 35 degrees.",
   "context": "Customer: No, it is not listed. There is no heritage protection on it.",
   "score": 0.9804605411284372,
   "sure": true,
   "origin": "typed"
  }
 ],
 "parts": [
  {
   "value": "35 degrees",
   "timeSeconds": 14
  }
 ]
}
```
A fact, here in conflict with the photo:
```json
{
 "id": "meter_reading",
 "itemId": "meter_reading",
 "kind": "fact",
 "label": "Meter reading (1.8.0)",
 "segmentKey": null,
 "state": "unclear",
 "value": "48213",
 "valueLabel": "48213",
 "confidence": 0.97,
 "evidence": [
  {
   "timeSeconds": 20,
   "speaker": "Installer",
   "text": "The reading on the meter is 48213.",
   "context": "Customer: The roofer said the roof pitch is 35 degrees.",
   "score": 0.9714699042863842,
   "sure": true,
   "origin": "typed"
  }
 ],
 "parts": [
  {
   "value": "48213",
   "timeSeconds": 20
  }
 ],
 "said": "48213",
 "candidates": [
  {
   "value": "48213",
   "valueLabel": "48213",
   "p": 0.97,
   "from": "conversation"
  },
  {
   "value": "48312.7",
   "valueLabel": "48312.7",
   "p": 1,
   "from": "photo"
  }
 ],
 "shown": {
  "value": "48312.7",
  "file": "12823d4273823ee0df02.jpg",
  "sourceId": "s5"
 }
}
```
A photo slot:
```json
{
 "id": "99f5a523-c637-4204-a0f9-2b7cf5a1cb3f",
 "itemId": "2541a74d-d6fb-4c29-b866-1a159bdac688",
 "kind": "photo",
 "label": "Photo of meter 1.8.0 (readable meter number and reading): Meter 1.8.0 (readable meter number and reading)",
 "segmentKey": "2.0",
 "required": false,
 "state": "filled",
 "reason": null,
 "photos": [
  {
   "sourceId": "s5",
   "file": "12823d4273823ee0df02.jpg",
   "usable": true,
   "reason": null,
   "risks": [],
   "read": {
    "kind": "meter",
    "values": {
     "meterNumber": null,
     "reading180": "48312.7",
     "reading280": null
    }
   },
   "by": "model"
  }
 ]
}
```
The verdict:
```json
{
 "ready": false,
 "blockers": [
  {
   "id": "6c27d96c-a094-4a04-a792-66b929c22029",
   "label": "Desired system size in kWp",
   "state": "missing",
   "candidates": null
  },
  {
   "id": "b5e75f13-f2fc-4213-8877-e749616d3f8e",
   "label": "Does the customer want smart energy management?",
   "state": "missing",
   "candidates": null
  },
  "… 1 more"
 ],
 "toConfirm": [],
 "optional": [
  {
   "id": "3f99f655-a4fe-4fc8-87d0-411c9d5083c7",
   "label": "Apply for a meter?",
   "candidates": [
    {
     "value": "842e1eb2-935a-4d8d-a7dc-3c08de25def3",
     "valueLabel": "Yes",
     "p": 0.52
    },
    "… 1 more"
   ]
  }
 ],
 "inferred": [],
 "pending": {
  "photos": 16,
  "text": 0,
  "signatures": 7
 },
 "conflicts": [
  {
   "id": "meter_reading",
   "label": "Meter reading (1.8.0)",
   "said": "48213",
   "shown": "48312.7",
   "file": "12823d4273823ee0df02.jpg",
   "photos": [
    {
     "shown": "48312.7",
     "file": "12823d4273823ee0df02.jpg"
    }
   ],
   "line": {
    "timeSeconds": 20,
    "speaker": "Installer",
    "text": "The reading on the meter is 48213."
   },
   "text": "said 48213, the photo shows 48312.7"
  }
 ],
 "risks": []
}
```
A segment, a signature and the counts:
```json
{
 "segments": [
  {
   "key": "0.0",
   "block": "PV",
   "name": "PV: Basic customer information",
   "ready": false,
   "open": [
    "Desired system size in kWp",
    "… 3 more"
   ]
  }
 ],
 "signatures": {
  "e0d8bd3b-0d3e-4a17-b804-9d4e11145ecd": {
   "id": "e0d8bd3b-0d3e-4a17-b804-9d4e11145ecd",
   "segmentKey": "0.1",
   "person": "User",
   "required": true,
   "state": "waiting"
  }
 },
 "hiddenItems": [],
 "loosePhotos": [],
 "counts": {
  "questions": 22,
  "passages": 1,
  "quoteRequests": 1,
  "textFields": 16
 }
}
```

## Adding sources

### `POST /api/visits/<id>/text`
One line, several lines or a whole transcript.

Request: JSON `{text, speaker?, origin?}` (`origin: "spoken"` for dictated lines), or `{lines: [{speaker, text, timeSeconds?}]}`, or a recorded transcript `{segments: […]}`; or `text/plain` with one line per line, optionally `Name: what was said`. Sent here: `{lines: [4 lines]}`.

Response `201`:
```json
{
 "added": [
  {
   "id": "s1",
   "timeSeconds": 5,
   "speaker": "Installer",
   "text": "Is the house a listed building?"
  },
  {
   "id": "s2",
   "timeSeconds": 9,
   "speaker": "Customer",
   "text": "No, it is not listed. There is no heritage protection on it."
  },
  "… 2 more"
 ]
}
```

### `POST /api/visits/<id>/photo`
A photo. With `?slot=<part id>` it goes to the slot the person picked; without, the app decides which slot it fits. It is always checked for quality.

Request: the image as the body, `content-type: image/jpeg` (or png, webp).

Response `201`:
```json
{
 "id": "s5",
 "file": "12823d4273823ee0df02.jpg"
}
```

What the check found arrives with the next result: `result.slots[<part id>].photos`.

### `GET /api/visits/<id>/files/<file>`
A stored photo or signature, by the `file` name the app gave it.

Response `200`, `image/jpeg`, 656,831 bytes.

### `POST /api/visits/<id>/signature/<item id>`
A signature drawn on the device, as PNG. Optional `?name=` for the name of the person signing. Taken only when the item's state is `ready`.

Request: the PNG as the body.

Response `409`:
```json
{
 "error": "This part is not ready to sign yet."
}
```

### `POST /api/visits/<id>/chat`
An exported WhatsApp chat: `_chat.txt`, or the zip WhatsApp makes with its media.

Request: the file as the body. Sent here: `data/samples/whatsapp/_chat.txt`.

Response `201`:
```json
{
 "messages": 6,
 "photos": 0,
 "voice": 0,
 "skipped": 1
}
```

### `POST /api/visits/<id>/files/<file>/unfit`
The installer says a photo is not right. It no longer fills its slot, and if it came in over WhatsApp the sender is asked to send it again.

Request: `{reason}`, a short sentence; optional.

Response `200`:
```json
{
 "ok": true,
 "told": false
}
```

`told` says whether a WhatsApp message went out. The photo then has `usable: false`, `marked: true` and the reason.

### `POST /api/visits/<id>/phone`
The customer's phone number for this visit.

Request: `{phone}` with the country code; an empty value removes it.

Response `200`:
```json
{
 "phone": true
}
```

## The event stream

### `GET /api/visits/<id>/events`
Server-sent events (`EventSource`). One `hello` on connect, a `result` whenever the result changed (then fetch the visit again), a `position` whenever the installer's position changed, a `notice` when a WhatsApp message came in, and a comment line every 25 seconds to keep the connection open.

Response `200`, `text/event-stream`:
```
event: hello
data: {"version":2}

event: result
data: {"version":3,"changed":[{"id":"e38f2040-5ad2-462f-8bc6-6a44b1dc9762","label":"Is the building listed (heritage protection)?","from":"missing","to":"filled","valueLabel":"No"},{"id":"3f99f655-a4fe-4fc8-87d0-411c9d5083c7","label":"Apply for a meter?","from":"missing","to":"unclear","valueLabel":null}],"sources":4}

event: position
data: {"x":3,"y":3,"room":"room-2","roomName":"Kitchen","near":[],"alert":[],"heading_deg":90,"accuracy":null,"reason":null,"source":"tap","at":"2026-11-29T07:28:47.158Z"}

event: notice
data: {"source":"whatsapp","sender":"Peter","kind":"text","text":"The building is not listed.","file":null,"fits":null,"usable":null,"reason":null,"noted":[]}
```

`result`: `version` (compare with the visit's), `changed` (what changed, with `from` and `to` states and the new `valueLabel`; use it to highlight items) and `sources`. `position`: see below; `{"cleared": true}` when the dot was removed. `notice`: `{source: "whatsapp", sender, kind: "photo" | "text" | "voice", text, file, fits, usable, reason, noted}`; `fits` is the photo slot it filled or null, `noted` the answers it filled.

## Floor plan, scan and the 3D model

### `POST /api/visits/<id>/plan/photo`
A photo of a paper floor plan. Answers with a first guess of the four corners of the outer walls (top-left first, clockwise, as fractions of the picture) and the room names read on the plan.

Request: the image as the body.

Response `201`:
```json
{
 "file": "4fcdde1af6aeb6990307.jpg",
 "corners": [
  [
   0.163,
   "… 1 more"
  ],
  [
   0.841,
   "… 1 more"
  ],
  "… 2 more"
 ],
 "labels": [
  {
   "name": "Kitchen",
   "x": 0.301,
   "y": 0.375
  },
  {
   "name": "Living room",
   "x": 0.637,
   "y": 0.335
  },
  "… 3 more"
 ],
 "guessed": true
}
```

### `POST /api/visits/<id>/plan?width=<metres>&labels=<json>`
The flattened plan picture. It is traced into rooms and becomes the visit's 3D model. `labels` are the room names with their points in the flat picture.

Request: the flattened image as the body.

Response `201`:
```json
{
 "rooms": [
  {
   "id": "room-1",
   "name": "Living room",
   "size": "8.3 m2"
  },
  {
   "id": "room-2",
   "name": "Kitchen",
   "size": "6.9 m2"
  },
  "… 3 more"
 ]
}
```

### `POST /api/visits/<id>/scan`
A 3D scan of the house as OBJ or PLY, instead of a paper plan. Optional `?up=y` or `?up=z`.

Request: the scan file as the body. Sent here: `data/samples/scan.obj`.

Response `201`:
```json
{
 "kind": "obj",
 "points": 192,
 "triangles": 288,
 "up": "y",
 "width": 10.75,
 "depth": 7.45,
 "height": 2.63,
 "cell": 0.05,
 "rooms": [
  {
   "id": "room-1",
   "name": "Room 1",
   "size": "14.8 m2"
  },
  {
   "id": "room-2",
   "name": "Room 2",
   "size": "12.2 m2"
  },
  "… 3 more"
 ]
}
```

### `POST /api/visits/<id>/plan/trace`
Rooms whose floor corners were marked one by one (in metres).

Request: `{rooms: [{name, points: [[x, y], …]}]}`.

Response `201`:
```json
{
 "rooms": [
  {
   "id": "room-1",
   "name": "Hall",
   "size": "12.0 m2"
  },
  {
   "id": "room-2",
   "name": "Boiler room",
   "size": "12.0 m2"
  }
 ]
}
```

### `GET /api/visits/<id>/plan`
The plan: its rooms, their outlines for a 2D map (`outline`, metres), the pins that link places to checklist items (`kind`: `open`, `done`, `hazard`), hazards, and where the installer is.

Response `200`:
```json
{
 "has": true,
 "source": "plan",
 "rooms": [
  {
   "id": "room-1",
   "name": "Living room",
   "size": "8.3 m2"
  },
  {
   "id": "room-2",
   "name": "Kitchen",
   "size": "6.9 m2"
  },
  "… 3 more"
 ],
 "outline": {
  "width": 10,
  "depth": 7.5,
  "rooms": [
   {
    "id": "room-1",
    "name": "Living room",
    "size": "8.3 m2",
    "points": [
     [
      5.91,
      "… 1 more"
     ],
     "… 9 more"
    ],
    "at": [
     5.57,
     "… 1 more"
    ]
   },
   "… 4 more"
  ]
 },
 "pins": [
  {
   "id": "fc1b7bf0-dd6a-4ac6-9c5e-d78966699ce5",
   "label": "Meter cabinet",
   "x": 5.23,
   "y": 4.49,
   "z": 0.5,
   "kind": "open",
   "room": "room-4"
  },
  {
   "id": "a154952f-5a94-4b6b-b528-904b8e5683f7",
   "label": "Heat pump indoor unit",
   "x": 2.99,
   "y": 4.57,
   "z": 0.5,
   "kind": "open",
   "room": "room-5"
  },
  "… 1 more"
 ],
 "hazards": [],
 "position": {
  "last": null,
  "trail": []
 }
}
```

### `POST /api/visits/<id>/plan/pin`
A pin placed by hand: a checklist item or photo slot at a place on the plan.

Request: `{id, x, y}` with x and y from 0 to 1 across the plan.

Response `200`:
```json
{
 "pins": [
  {
   "id": "99f5a523-c637-4204-a0f9-2b7cf5a1cb3f",
   "label": "Meter 1.8.0 (readable meter number and r",
   "x": 3,
   "y": 3,
   "z": 0.5,
   "kind": "done",
   "room": "room-2"
  },
  {
   "id": "fc1b7bf0-dd6a-4ac6-9c5e-d78966699ce5",
   "label": "Meter cabinet",
   "x": 5.23,
   "y": 4.49,
   "z": 0.5,
   "kind": "open",
   "room": "room-4"
  },
  "… 2 more"
 ],
 "hazards": []
}
```

### `POST /api/visits/<id>/plan/room`
A room's name. Pins are placed by room names.

Request: `{id, name}`.

Response `200`:
```json
{
 "id": "room-1",
 "name": "Living room"
}
```

### `GET /api/visits/<id>/twin`
The 3D model as a page of its own, for an `<iframe>`. It takes `postMessage({type: "figure.call", name, args}, origin)` from the app's own origin only (`set_pins`, `set_marker`, `clear_marker`, `set_hazards`, `highlight_part`, …) and posts `{type: "figure.pin", id}` when a pin is tapped.

Response `200`, `text/html; charset=utf-8`, 73,401 bytes.

## Where the installer is

### `POST /api/visits/<id>/position`
Where the phone says it is. The server adds the room and the hazards within 1.5 m, and passes it on to every open page. `alert` lists a hazard the first time it comes within reach; `near` lists all that are close now. Positions with `source` `conversation` or `photo` are set by the server itself, from a heard line or an accepted photo, and carry it under `reason`.

Request: `{x, y}` in metres or `{u, v}` from 0 to 1 across the plan, optional `heading_deg` (clockwise, 0 is the back of the plan), `source` (`tap`, `sensors`, `xr`, `sample`), `accuracy` in metres; or `{clear: true}`.

Response `200`:
```json
{
 "x": 3,
 "y": 3,
 "room": "room-2",
 "roomName": "Kitchen",
 "near": [],
 "alert": [],
 "heading_deg": 90,
 "accuracy": null,
 "reason": null,
 "source": "tap",
 "at": "2026-11-29T07:28:47.158Z"
}
```

### `GET /api/visits/<id>/position`
The last position and the trail walked so far.

Response `200`:
```json
{
 "last": {
  "x": 3,
  "y": 3,
  "room": "room-2",
  "roomName": "Kitchen",
  "near": [],
  "alert": [],
  "heading_deg": 90,
  "accuracy": null,
  "reason": null,
  "source": "tap",
  "at": "2026-11-29T07:28:47.158Z"
 },
 "trail": [
  [
   3,
   "… 1 more"
  ]
 ]
}
```

## Voice

### `POST /api/listen`
Speech to text.

Request: the recording as the body: WAV or Ogg Opus. Sent here: a line of the sample conversation.

Response `200`:
```json
{
 "text": "Flat tiles, the roofer said the pitch is 35 degrees.",
 "segments": [
  {
   "text": "flat",
   "start": 0,
   "stop": 0.48
  },
  {
   "text": "tiles,",
   "start": 0.48,
   "stop": 1.04
  },
  "… 8 more"
 ]
}
```

### `POST /api/speak`
Text to speech. Answers with the audio itself.

Request: `{text}`, up to 1400 characters.

Response `200`, `audio/wav`, 222,764 bytes.

## The homeowner's link
The installer makes a link; the homeowner opens it, gets a code by text message, and can then add the photos that are missing. In these examples a stand-in sent the code, and the code is 4711.

### `POST /api/visits/<id>/link`
Makes a new link for the visit (the previous one stops working). Needs the visit's phone number.

Response `201`:
```json
{
 "url": "https://kiebitz.example/h/<token>",
 "expiresAt": "2026-12-01T07:28:48.048Z"
}
```

### `GET /api/h/<token>`
What the homeowner's page may know. Before the code: only the last digits of the number.

Response `200`:
```json
{
 "verified": false,
 "phoneEnd": "000",
 "codeSent": false,
 "expiresAt": "2026-12-01T07:28:48.045Z"
}
```

### `POST /api/h/<token>/code`
Sends the code. At most once a minute and 5 times per link.

Response `200`:
```json
{
 "sent": true,
 "phoneEnd": "000"
}
```

### `POST /api/h/<token>/verify`
Checks the code. The answer carries a `session` value; send it as the `x-session` header from then on.

Request: `{code}`.

Response `200`:
```json
{
 "session": "<session>"
}
```

A wrong code answers `403`: `That code is not right. 4 tries left.`

### `GET /api/h/<token>`
With the `x-session` header: the photos that are still needed.

Response `200`:
```json
{
 "verified": true,
 "phoneEnd": "000",
 "codeSent": false,
 "expiresAt": "2026-12-01T07:28:48.045Z",
 "wanted": [
  {
   "id": "806a352f-7026-44bc-9101-d8dc8f9bd449",
   "label": "Scaffolding area on every side of the house that needs it",
   "state": "missing",
   "reason": null
  },
  {
   "id": "842e9534-7f80-452a-b4af-4f8159b44e9a",
   "label": "Roof surfaces to cover",
   "state": "missing",
   "reason": null
  },
  "… 10 more"
 ]
}
```

### `POST /api/h/<token>/photo?slot=<part id>`
A photo for one of the wanted slots, with the `x-session` header. Without it the answer is `401`: `Enter the code that was sent to your phone first.`

Request: the image as the body.

Response `201`:
```json
{
 "usable": true,
 "reason": null,
 "wanted": [
  {
   "id": "842e9534-7f80-452a-b4af-4f8159b44e9a",
   "label": "Roof surfaces to cover",
   "state": "missing",
   "reason": null
  },
  {
   "id": "c917b002-098d-4a22-bc66-b1846b33a641",
   "label": "Roof surfaces not to cover",
   "state": "missing",
   "reason": null
  },
  "… 9 more"
 ]
}
```

## WhatsApp webhooks
For the Vonage Messages API. A webhook is taken when Vonage signed it (`Authorization: Bearer <JWT>` made with `VONAGE_SIGNATURE_SECRET`) or when its address carries `?key=<WEBHOOK_SECRET>`. Both routes are open without the access key.

### `POST /webhooks/inbound`
An inbound message. A text, an image or a voice message from a number that is linked to a visit becomes a source of that visit, and the sender gets a short reply saying what is still missing. Other numbers are ignored (`{"ignored": true}`).

Request: ```json
{
 "channel": "whatsapp",
 "message_type": "text",
 "from": "491700000000",
 "to": "14157386102",
 "text": "The building is not listed.",
 "message_uuid": "example-1",
 "timestamp": "2026-11-28T10:00:00Z",
 "profile": {
  "name": "Peter"
 }
}
```

Response `200`:
```json
{
 "ok": true,
 "visit": "28387b9f7975",
 "messages": 1,
 "photos": 0,
 "voice": 0,
 "skipped": 0
}
```

The reply that went out (to a stand-in here): `"Message received. It did not answer any of the open questions.\n\n*Photos still needed (11)*\n- Roof surfaces to cover\n- Roof surfaces not to cover\n- Roof tile\n- Open meter cabinet\n- and 7 more\n\n*Still to answer (11)*\n- Desired system size in kWp\n- Does the customer want smart energy management\n- When should the project be carried out\n- Ownership\n- and 7 more"`

### `POST /webhooks/status`
Delivery reports. They are accepted and not used.

Response `200`:
```json
{
 "ok": true
}
```

## Samples, numbers and playback

### `GET /api/samples`
The recorded sample conversation, for showing voice without a microphone.

Response `200`:
```json
{
 "name": "Sample conversation",
 "lines": [
  {
   "file": "01-installer.ogg",
   "speaker": "Installer",
   "text": "Good morning. Before we look at the heating, two quick questions. Is the house a listed building?"
  },
  {
   "file": "02-customer.ogg",
   "speaker": "Customer",
   "text": "No, it is not listed. There is no heritage protection on it."
  },
  "… 4 more"
 ]
}
```

### `GET /api/samples/<nn-name>.ogg`
One line of it, as audio.

Response `200`, `audio/ogg`, 45,495 bytes.

### `GET /api/samples/plan.jpg`
The sample floor plan photo.

Response `200`, `image/jpeg`, 66,261 bytes.

### `GET /api/samples/scan.obj`
The sample 3D scan.

Response `200`, `text/plain; charset=utf-8`, 7,512 bytes.

### `GET /api/samples/walk`
The sample walk through the sample plan: waypoints as fractions of the plan.

Response `200`:
```json
{
 "name": "Sample walk through the sample plan",
 "speed": 0.9,
 "note": "Points are fractions across the plan: u from the left, v from the back. The walk goes Hall, Boiler room, Kitchen, Living room, Hall, Stairs, throug…",
 "waypoints": [
  {
   "u": 0.55,
   "v": 0.86
  },
  {
   "u": 0.46,
   "v": 0.78
  },
  "… 14 more"
 ]
}
```

### `GET /api/stats`
Per visit: how many model requests were made, how many came from the cache, the time and tokens they took, how often the result changed, and the score against the answer key where there is one.

Response `200`:
```json
{
 "store": "file",
 "visits": [
  {
   "visit": "transcript-1",
   "name": "First appointment - heat pump and PV",
   "requests": 0,
   "cached": 0,
   "ms": 0,
   "tokens": 0,
   "changes": 0,
   "seconds": 0,
   "score": null
  },
  {
   "visit": "transcript-2",
   "name": "First appointment - PV, battery and heat pump",
   "requests": 0,
   "cached": 0,
   "ms": 0,
   "tokens": 0,
   "changes": 0,
   "seconds": 0,
   "score": null
  },
  "… 3 more"
 ],
 "total": {
  "requests": 0,
  "cached": 0,
  "seconds": 0,
  "tokens": 0,
  "changes": 10
 }
}
```

### `GET /api/live?id=<visit id>`
A recorded visit step by step, for "Play as live visit": the result after the first 14 lines, 24 lines and so on, each with what `changed`.

Response `200`:
```json
{
 "id": "28387b9f7975",
 "template": "the template",
 "transcript": "the conversation",
 "steps": [
  {
   "upTo": 0,
   "timeSeconds": 0,
   "changed": [],
   "result": "the result at this point"
  },
  {
   "upTo": 11,
   "timeSeconds": 29,
   "changed": [
    {
     "id": "b9ff8b42-c19f-4c29-977e-0a5eaaf41984",
     "label": "Competing offer received?",
     "from": "missing",
     "to": "filled",
     "valueLabel": "No"
    },
    "… 4 more"
   ],
   "result": "the result at this point"
  },
  "… 1 more"
 ]
}
```

### `GET /api/visit?id=<visit id>`
The older form of `GET /api/visits/<id>`. Same answer.

Response `200`:
```json
{
 "id": "28387b9f7975",
 "version": 10,
 "…": "as above"
}
```

## Pages and files
| Address | What |
| --- | --- |
| `/` | the full checklist |
| `/visit.html?visit=<id>` | the installer's view |
| `/plan.html?visit=<id>` | floor plan, scan and model |
| `/h/<token>` | the homeowner's page (200, open without the access key) |
| `/lib/checklist.mjs`, `/lib/plan.mjs` | the checklist rules and the plan arithmetic, as modules the pages import |
| `/sw.js` | the service worker that keeps the installer's view for offline use |
