# Kiebitz

A site visit copilot for solar, battery and heat pump installers. It fills the installer's checklist from
the visit's photos and conversation, shows the evidence behind every answer, and says what is missing or
unclear before the installer leaves the house.

Kiebitz is German for lapwing. "Kiebitzen" means looking over someone's shoulder.

## What works now

`core/` answers every closed item of a checklist (single-choice items and checkboxes) from a visit
transcript:

1. The whole conversation is scored against all questions in one request.
2. Each passage is scored on its own. Later passages win over earlier ones.
3. For each answer, the line that states it is located. The quote is always an exact line of the transcript.

When the whole conversation names an option, it decides and the passages supply the evidence. When the two
passes name different options, the item is marked unclear and nothing is picked. A quote is only shown when
its line scores high enough.

Combining the passes, applying the template's show/hide rules and deciding which segments are ready to sign
is plain code. The model only scores options; it never writes an answer or a quote. Signature items are
never filled.

## Run it

Node 20.6 or newer. No packages to install.

    npm test
    npm start                       # the web app, on http://localhost:8787
    node tools/dev-fake.mjs         # the same page with a stand-in model: no key, no network
    node --env-file=.env kiebitz.mjs visit <checklist.json> <transcript.json> --out out/visit.json

Add `--dry` to see how many requests a run will make. Responses are cached in `.cache/`, so a visit is
only sent once.

## Environment

Copy `.env.example` to `.env` and fill in the keys. `.env` is never committed.

## Technology

| Part | Used for |
| --- | --- |
| Gemini Decision 1 (`gemini-decision-1`, Decisions API) | Closed checklist questions, passage evidence, line location, photo triage |
| figure-kit (vendored, MIT) | The 3D model view in `twin/` |

## Layout

    core/checklist.mjs   template rules: flatten, show/hide, tasks per item
    core/questions.mjs   template -> closed questions (transcript and photo)
    core/passages.mjs    transcript -> overlapping passages with timestamps
    core/decide.mjs      Decisions API client with cache and retries
    core/visit.mjs       the three passes and the combining rules
    server.mjs           web server: /api/visits, /api/visit, static files, security headers
    public/              the checklist page (verdict, items with quotes, conversation)
    kiebitz.mjs          command line
    tools/               try-out scripts for single APIs, and a dev server with a stand-in model
    twin/build-twin.mjs  figure.json -> 3D-only page with marker and hazard calls
    test/                npm test
