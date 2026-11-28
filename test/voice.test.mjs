// Voice: the clients for speech to text and text to speech, and a spoken sentence filling an open item.
import test from "node:test";
import assert from "node:assert/strict";
import { readTranscript, createListener } from "../core/listen.mjs";
import { createSpeaker } from "../core/speak.mjs";
import { verdictSpeech } from "../public/open.js";
import { startApp, until } from "./helpers.mjs";

// a stand-in recording: a WAV header followed by the words that are "said"
const fakeWav = (words) => Buffer.concat([Buffer.from("RIFF\0\0\0\0WAVEfmt "), Buffer.from(words)]);
const fakeListen = async (buf, mime) => { assert.equal(mime, "audio/wav"); const text = buf.subarray(16).toString(); return { text, segments: [{ text, start: 0.4, stop: 2.1 }] }; };
const fakeSpeak = async (text) => ({ audio: Buffer.concat([Buffer.from("RIFF\0\0\0\0WAVEfmt "), Buffer.from(text)]), mime: "audio/wav" });

test("speech to text: the answer lines become text with times", async () => {
  const ndjson = ['{"type":"text","text":"no,","start_s":0.48,"stream_id":0}', '{"type":"text","text":"it is not listed","start_s":0.9}', '{"type":"end_text","stop_s":2.4}', '{"type":"text","text":"thanks.","start_s":3}', '{"type":"end_text","stop_s":3.5}', ""].join("\n");
  assert.deepEqual(readTranscript(ndjson), { text: "No, it is not listed thanks.", segments: [{ text: "no, it is not listed", start: 0.48, stop: 2.4 }, { text: "thanks.", start: 3, stop: 3.5 }] });
  assert.throws(() => readTranscript('{"type":"error","message":"bad audio"}'), /bad audio/);

  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return calls.length === 1 ? new Response("busy", { status: 503 }) : new Response(ndjson, { status: 200 }); };
  const { listen, stats } = createListener({ apiKey: "k", cacheDir: null, fetchImpl });
  const heard = await listen(fakeWav("x"), "audio/wav");
  assert.equal(heard.text, "No, it is not listed thanks.");
  assert.equal(stats.requests, 1);                                   // one retry after the 503
  assert.match(calls[1].url, /^https:\/\/api\.gradium\.ai\/api\/speech\/asr\?input_format=wav&json_config=%7B%22language%22%3A%22en%22%7D$/);
  assert.equal(calls[1].init.headers["x-api-key"], "k");
  await assert.rejects(listen(Buffer.from("x"), "audio/webm"), /WAV or Ogg Opus/);
});

test("text to speech: one request with the text, audio bytes back", async () => {
  let sent;
  const fetchImpl = async (url, init) => { sent = { url, body: JSON.parse(init.body) }; return new Response(Buffer.alloc(100, 1), { status: 200 }); };
  const { speak } = createSpeaker({ apiKey: "k", cacheDir: null, fetchImpl });
  const out = await speak("  Two   things <b>would</b> bring you back. ");
  assert.deepEqual([out.mime, out.audio.length], ["audio/wav", 100]);
  assert.equal(sent.url, "https://api.gradium.ai/api/speech/tts");
  assert.deepEqual([sent.body.text, sent.body.output_format, sent.body.only_audio], ["Two things b would /b bring you back.", "wav", true]);
  await assert.rejects(speak("   "), /nothing to say/);
});

test("the verdict in spoken sentences", () => {
  const result = { verdict: { ready: false, blockers: [{ id: "a", label: "Tile type", state: "missing" }, { id: "b", label: "Roof: Roof surfaces", kind: "photo", state: "no photo" }],
    conflicts: [{ label: "Meter reading (1.8.0)", said: "48213", shown: "48312.7" }], toConfirm: [] } };
  assert.equal(verdictSpeech(result), "2 things would bring you back. Still to ask: Tile type. Photos still needed: Roof surfaces. Meter reading: you said 48213, the photo shows 48312.7.");
  assert.equal(verdictSpeech({ verdict: { ready: true, blockers: [], toConfirm: [] } }), "Nothing would bring you back.");
});

test("server: a spoken sentence that answers an open item fills it, with the spoken line as the quote", async () => {
  const t = await startApp({ listen: fakeListen, speak: fakeSpeak });
  try {
    const { data: { id } } = await t.call("/api/visits", { method: "POST", json: {} });
    const heard = await t.call("/api/listen", { method: "POST", body: fakeWav("The roof is pantile."), headers: { "content-type": "audio/wav" } });
    assert.deepEqual(heard.data, { text: "The roof is pantile.", segments: [{ text: "The roof is pantile.", start: 0.4, stop: 2.1 }] });
    await t.call(`/api/visits/${id}/text`, { method: "POST", json: { text: heard.data.text, speaker: "Installer", origin: "spoken" } });
    const data = await until(async () => { const d = (await t.call(`/api/visits/${id}`)).data; return d.result.tasks.tile.state === "filled" && d; });
    assert.deepEqual([data.result.tasks.tile.valueLabel, data.result.tasks.tile.evidence[0].text, data.result.tasks.tile.evidence[0].origin], ["Pantile", "The roof is pantile.", "spoken"]);

    const said = await fetch(`${t.base}/api/speak`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Nothing would bring you back." }) });
    assert.equal(said.headers.get("content-type"), "audio/wav");
    assert.match(Buffer.from(await said.arrayBuffer()).toString(), /Nothing would bring you back\.$/);
    assert.equal((await t.call("/api/listen", { method: "POST", body: "<html>" + "x".repeat(30), headers: { "content-type": "audio/wav" } })).status, 415);
    assert.deepEqual((await t.call("/api/samples")).data, { lines: [] });
  } finally { await t.close(); }
  const off = await startApp();                                       // no voice set up
  try { assert.equal((await off.call("/api/speak", { method: "POST", json: { text: "x" } })).status, 503); } finally { await off.close(); }
});
