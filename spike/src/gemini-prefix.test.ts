// Exercise both wire envelopes with synthetic media and an isolated image index.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { rewriteAntigravityStream, rewritePlatformRequest } from "../../plugin/src/adapters/protocols/any.ts";
import { antigravityRequestReader } from "../../plugin/src/adapters/protocols/gemini/request-reader.ts";
import { geminiContents } from "../../plugin/src/adapters/protocols/gemini/rewrite.ts";
import { CORE_FETCH_REF_MARKER } from "../../plugin/src/core/request-index.ts";
import { autoNote } from "../../plugin/src/core/words.ts";
import { png } from "./testkit.ts";

type Json = Record<string, any>;
const user = (...parts: Json[]) => ({ role: "user", parts });
const model = (...parts: Json[]) => ({ role: "model", parts });
const image = (red: number) => ({ inlineData: { mimeType: "image/png", data: png(2, 2, () => [red, 0, 0]).toString("base64") } });
const reply = model({ text: "Reviewed." });
const next = user({ text: "Continue." });
const tools = [{ functionDeclarations: [{ name: "cam_view_image", description: CORE_FETCH_REF_MARKER }] }];

function fixture(t: TestContext, platform: string) {
  const root = mkdtempSync(join(tmpdir(), "cam-gemini-prefix-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return (contents: Json[]) => {
    const request = { contents, tools };
    const original = Buffer.from(JSON.stringify(platform === "antigravity" ? { request } : request));
    const out = rewritePlatformRequest(platform, "/v1internal:streamGenerateContent", original, undefined, "fixture", root, "en");
    if (platform === "antigravity") {
      const reader = antigravityRequestReader();
      reader.write(original);
      const stream = rewriteAntigravityStream(reader, reader.finish(), "fixture", root, "en", 1024 ** 2);
      assert.deepEqual(stream.raw, out.body);
    }
    return { sent: geminiContents(JSON.parse(out.body.toString()))!, report: out.report };
  };
}

for (const platform of ["gemini-cli", "antigravity"]) {
  test(`${platform}: the first omission keeps the preceding text parts in place on replay`, t => {
    const send = fixture(t, platform);
    const before = [{ text: "A".repeat(16384) }, { text: "Compare." }];
    const first = user(...before, image(1), { text: "and" }, image(2));
    assert.deepEqual(send([first]).sent, [first]);
    const history = [first, reply, next];
    const { sent, report } = send(history);
    assert.equal(report.replaced.length, 2);
    const parts = sent[0].parts;
    assert.ok(parts[0].text === before[0].text);
    assert.deepEqual(parts.slice(0, 2), before);
    assert.equal(parts[2].text, autoNote("en"));
    assert.ok(parts[3].text.includes(report.replaced[0].id));
    assert.deepEqual(parts[4], { text: "and" });
    assert.ok(parts[5].text.includes(report.replaced[1].id));
    assert.equal(parts.length, 6);
    assert.deepEqual(send([...history, reply]).sent.slice(0, history.length), sent);
  });

  test(`${platform}: signed images and tool results stay opaque around an editable result`, t => {
    const send = fixture(t, platform);
    const result = { name: "read_file", response: { output: "Image" }, parts: [image(1)] };
    const upload = user({ text: "Inspect." }, { ...image(2), thoughtSignature: "signed" },
      { ...image(3), thought_signature: "" }, { ...image(4), thought: true });
    const call = model({ functionCall: { name: "read_file", args: {} }, thoughtSignature: "signed" });
    const protectedParts = [
      { functionResponse: result, thought_signature: "signed" },
      { functionResponse: result, thoughtSignature: "signed" },
      { functionResponse: { ...result, thought_signature: "signed" } },
      { functionResponse: { ...result, parts: [{ ...image(5), thoughtSignature: "signed" }, image(6)] } },
    ];
    const plain = { functionResponse: { ...result, parts: [image(7)] } };
    const history = [upload, call, model(...protectedParts, plain), reply, next];
    const { sent, report } = send(history);
    assert.equal(report.images, 1);
    assert.equal(report.replaced.length, 1);
    assert.match(report.replaced[0].id, /^IMG-001-/);
    assert.deepEqual(sent.slice(0, 2), history.slice(0, 2));
    assert.deepEqual(sent[2].parts.slice(0, -1), protectedParts);
    const edited = sent[2].parts.at(-1).functionResponse;
    assert.deepEqual(edited.parts, []);
    assert.ok(edited.response.output.startsWith("Image\n" + autoNote("en")));
    assert.ok(edited.response.output.includes(report.replaced[0].id));
  });
}

test("Gemini CLI: a protected sibling keeps its position ahead of the first ordinary upload", t => {
  const send = fixture(t, "gemini-cli");
  const before = [{ text: "Compare." }, { ...image(1), thought_signature: "signed" },
    { inlineData: { ...image(2).inlineData, thoughtSignature: "signed" } }];
  const { sent, report } = send([user(...before, image(3)), reply, next]);
  assert.equal(report.images, 1);
  assert.deepEqual(sent[0].parts.slice(0, before.length), before);
  assert.equal(sent[0].parts[before.length].text, autoNote("en"));
  assert.ok(sent[0].parts.at(-1).text.includes(report.replaced[0].id));
});
