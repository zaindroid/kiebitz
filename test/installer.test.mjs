// The installer view: what is still open, and signatures that only a person can give.
import test from "node:test";
import assert from "node:assert/strict";
import { openThings, answerLine } from "../public/open.js";
import { fakePhoto } from "./fake.mjs";
import { template, startApp, until, PNG } from "./helpers.mjs";

test("only what is still open is listed, each with its kind of action", async () => {
  const t = await startApp();
  try {
    const { data: { id } } = await t.call("/api/visits", { method: "POST", json: {} });
    let data = (await t.call(`/api/visits/${id}`)).data;
    let open = openThings(template, data.result);
    assert.deepEqual(open.map((x) => [x.id, x.kind, x.required]), [["tile", "choice", true], ["pitch", "text", false], ["roof-slot", "photo", true], ["sig", "sign", true], ["meter-no", "text", false], ["meter-slot", "photo", false]]);
    assert.equal(open.find((x) => x.id === "sig").why, "Can be signed once everything else in this part is done.");
    assert.equal(answerLine(open[0], "Pantile"), "Tile type: Pantile.");

    // not ready yet: the signature is refused
    const early = await t.call(`/api/visits/${id}/signature/sig`, { method: "POST", body: PNG, headers: { "content-type": "image/png" } });
    assert.deepEqual([early.status, early.data.error], [409, "This part is not ready to sign yet."]);

    // the installer taps an option and takes the photo
    await t.call(`/api/visits/${id}/text`, { method: "POST", json: { text: answerLine(open[0], "Pantile"), speaker: "Installer" } });
    await t.call(`/api/visits/${id}/photo?slot=roof-slot`, { method: "POST", body: fakePhoto("roof"), headers: { "content-type": "image/jpeg" } });
    data = await until(async () => { const d = (await t.call(`/api/visits/${id}`)).data; return d.result.signatures.sig.state === "ready" && d; });
    open = openThings(template, data.result);
    assert.deepEqual(open.filter((x) => x.required).map((x) => [x.id, x.why]), [["sig", "Ready to sign."]]);
    assert.equal(data.result.tasks.tile.evidence[0].text, "Tile type: Pantile.");
    assert.equal(data.result.tasks.tile.evidence[0].origin, "typed");

    const notPng = await t.call(`/api/visits/${id}/signature/sig`, { method: "POST", body: fakePhoto("x"), headers: { "content-type": "image/png" } });
    assert.equal(notPng.status, 415);
    const signed = await t.call(`/api/visits/${id}/signature/sig`, { method: "POST", body: PNG, headers: { "content-type": "image/png" } });
    assert.equal(signed.status, 201);
    data = await until(async () => { const d = (await t.call(`/api/visits/${id}`)).data; return d.result.signatures.sig.state === "signed" && d; });
    assert.equal(data.result.verdict.pending.signatures, 0);
    assert.equal(openThings(template, data.result).some((x) => x.kind === "sign"), false);
    assert.equal((await fetch(`${t.base}/api/visits/${id}/files/${signed.data.file}`)).headers.get("content-type"), "image/png");
    assert.equal((await t.call(`/api/visits/${id}/signature/tile`, { method: "POST", body: PNG })).status, 404);
  } finally { await t.close(); }
});
