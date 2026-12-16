// Synthetic Google sign-in requests. The receiver keeps only its own uploads in CAM.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempDisposableSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { rewriteAntigravityStream, rewritePlatformRequest } from "../../plugin/src/adapters/protocols/any.ts";
import { agFetchName as name } from "../../plugin/src/adapters/protocols/gemini/handoff.ts";
import { antigravityRequestReader } from "../../plugin/src/adapters/protocols/gemini/request-reader.ts";
import type { Offer } from "../../plugin/src/adapters/protocols/handoff.ts";
import { BodyTooLarge } from "../../plugin/src/core/engine/request-body.ts";
import { CORE_FETCH_REF_MARKER, openRequestIndex, platformDirOf } from "../../plugin/src/core/request-index.ts";
import { png } from "./testkit.ts";

const path = "/v1internal:streamGenerateContent";
const prompt = "Compare the two images.";
const text = `<USER_REQUEST>\n${prompt}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nTest\n</ADDITIONAL_METADATA>`;
const brief = "Synthetic brief with 中文";
const ref = "REF-" + "a".repeat(24), id = "call1";
const marker = `[CAM_REF_V1 ${ref} ${"b".repeat(24)} ${"c".repeat(64)}]`;
const tools = [{ functionDeclarations: [{ name, description: CORE_FETCH_REF_MARKER }] }];
const ask = { role: "user", parts: [{ text }] };
const call = { role: "model", parts: [{ functionCall: { name, id, args: { ids: [ref] } } }] };
const result = { role: "model", parts: [{ functionResponse: { name, id, response: { output: marker } } }] };
const data = png(32, 32, (x, y) => [x, y, 30]).toString("base64");
const offer: Offer = { prompt, brief, take: (receipt, callId, ids) =>
  receipt === marker && callId === id && ids?.[0] === ref ? [{ ref, data }] : null };
const inline = (data: string) => ({ inlineData: { mimeType: "image/png", data } });
const wire = (contents: object[], options = {}) => Buffer.from(JSON.stringify({ project: "test", request: { tools, contents, ...options } }));

function fixture(t: TestContext) {
  const temp = mkdtempDisposableSync(join(tmpdir(), "cam-ag-rewrite-"));
  t.after(() => temp.remove());
  return temp.path;
}

test("the App can receive a brief without a normal edit and without changing its session", t => {
  const root = fixture(t), body = wire([ask]);
  const base = rewritePlatformRequest("antigravity", path, body, undefined, null, root, "en");
  assert.equal(base.body, body);
  const sent = rewritePlatformRequest("antigravity", path, body, undefined, null, root, "en", undefined, true, offer);
  assert.equal(sent.session, base.session);
  assert.deepEqual(sent.report.handoff, { images: 0 });
  assert.ok(sent.raw?.equals(wire([{ ...ask, parts: [{ text }, { text: brief }] }])));
  assert.equal(openRequestIndex("antigravity", sent.session!, root).images.size, 0);
  const reader = antigravityRequestReader();
  const original = Buffer.concat([body, Buffer.from("\n")]);
  reader.write(original);
  const bounded = rewriteAntigravityStream(reader, reader.finish(), null, root, "en", original.length, offer);
  assert.ok(bounded.raw.equals(original));
  assert.deepEqual(bounded.report, base.report);
});

test("inactive, mismatched, unsupported and unsafe requests never take a receipt", t => {
  const root = fixture(t), list = [ask, call, result];
  let reads = 0;
  const guarded = { ...offer, take: () => { reads++; return null; } };
  function unchanged(body: Buffer, value: Offer | null, platform = "antigravity", route = path) {
    const out = rewritePlatformRequest(platform, route, body, undefined, null, root, "en", undefined, false, value);
    assert.equal(out.body, body);
    assert.equal(out.report.handoff, undefined);
  }
  unchanged(wire(list), null);
  unchanged(wire(list), { ...guarded, prompt: "different" });
  unchanged(wire(list), guarded, "gemini");
  const mixed = { contents: list, messages: [{ role: "user", content: prompt }], tools: tools[0].functionDeclarations };
  unchanged(Buffer.from(JSON.stringify(mixed)), guarded, "antigravity", "/v1/messages");
  unchanged(wire(list, { tools: [] }), guarded);
  unchanged(wire(list, { tools: [{ functionDeclarations: [{ name: "read_file" }] }] }), guarded);
  unchanged(wire(list, { tools: [{ functionDeclarations: [{ name, description: "legacy" }] }] }), guarded);
  unchanged(wire(list, { toolConfig: { functionCallingConfig: { mode: "NONE" } } }), guarded);
  unchanged(wire(list, { sequence: 2 ** 54 }), guarded);
  assert.equal(reads, 0);
});

test("streamed uploads survive transfer, revocation and size fallback without indexing transferred PNGs", t => {
  const root = fixture(t);
  const earlier = png(8, 8, (x, y) => [x, y, 1]).toString("base64");
  const upload = png(192, 192, (x, y) => [x, y, x ^ y]).toString("base64");
  const body = wire([{ role: "user", parts: [{ text: "Earlier" }, inline(earlier)] },
    { role: "model", parts: [{ text: "OK" }] }, { ...ask, parts: [{ text }, inline(upload)] }, call, result]);
  const reader = antigravityRequestReader();
  reader.write(body);
  const parsed = reader.finish();
  assert.equal(reader.payloads.size, 1);
  const limit = body.length + 10_000;
  const send = (size: number, value?: Offer) => rewriteAntigravityStream(reader, parsed, null, root, "en", size, value);
  const sent = send(limit, offer);
  assert.deepEqual(sent.report.handoff, { images: 1 });
  const buffered = rewritePlatformRequest("antigravity", path, body, undefined, null, root, "en", undefined, false, offer);
  assert.ok(sent.raw.equals(buffered.body));
  const ordinary = send(limit);
  assert.equal(ordinary.report.replaced.length, 1);
  assert.deepEqual(sent.report, { ...ordinary.report, handoff: { images: 1 } });
  const expected = JSON.parse(ordinary.raw.toString());
  assert.deepEqual(expected.request.contents.slice(2), [{ ...ask, parts: [{ text }, inline(upload)] }, call, result]);
  expected.request.contents[2].parts.push({ text: brief });
  expected.request.contents[4].parts[0].functionResponse = { id, name, response: { output: ref }, parts: [inline(data)] };
  assert.deepEqual(JSON.parse(sent.raw.toString()), expected);
  assert.ok(reader.materialize(JSON.stringify(parsed.json), limit).equals(body));
  assert.deepEqual(send(ordinary.raw.length, offer), ordinary);
  assert.deepEqual(send(sent.raw.length, offer), sent);
  assert.throws(() => send(ordinary.raw.length - 1, offer), BodyTooLarge);
  const local = [earlier, upload].map(s => createHash("sha256").update(s).digest("hex"));
  assert.deepEqual([...openRequestIndex("antigravity", buffered.session!, root).images.keys()], local);
  assert.deepEqual(readdirSync(join(platformDirOf(root, "antigravity"), "images")).sort(), local.sort());
});
