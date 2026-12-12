// Manual #28 boundary replay. No network. Emits three synthetic base64 payloads totaling 106.5 MB before encoding.
// The larger run uses the real non-Codex body reader, including its full JSON allocation. Run on its own.
import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import { tmpdir } from "node:os";
import { BodyTooLarge, readManagedBody, requestLimit } from "../../plugin/src/core/engine/request-body.ts";
import { rewritePlatformRequest } from "../../plugin/src/adapters/protocols/any.ts";

const contents: object[] = [{ role: "user", parts: [{ text: "Check three clips." }] }];
const name = "read_file";
for (let i = 0; i < 3; i++) {
  const path = "/fixture/clip-" + i + ".mp4";
  contents.push({ role: "model", parts: [{ functionCall: { name, args: { path } } }] },
    { role: "model", parts: [{ functionResponse: { name, response: { output: "Read." },
      parts: [{ inlineData: { mimeType: "video/mp4", data: "FIXTURE" } }] } }] });
}
contents.push({ role: "model", parts: [{ text: "Done." }] }, { role: "user", parts: [{ text: "Summarize." }] });
const template = JSON.stringify({ request: { contents, tools: [{ functionDeclarations: [{ name }] }] } }).split("FIXTURE");
const size = 35_500_000;
const block = Buffer.alloc(64 * 1024, "A");
function* chunks() {
  yield Buffer.from(template[0]);
  for (const suffix of template.slice(1)) {
    let left = 4 * Math.ceil(size / 3) - 2;
    for (; left >= block.length; left -= block.length) yield block;
    yield block.subarray(0, left);
    yield Buffer.from("==" + suffix);
  }
}

const load = () => readManagedBody(Readable.from(chunks()) as IncomingMessage, "identity", requestLimit(false), () => {});
const saved = process.env.CAM_MAX_BODY_MIB;
try {
  delete process.env.CAM_MAX_BODY_MIB;
  assert.equal(requestLimit(false), 128 * 1024 ** 2);
  await assert.rejects(load, BodyTooLarge);
  process.env.CAM_MAX_BODY_MIB = "192";
  const incoming = await load();
  assert(!incoming.streamed && incoming.parsed);
  const out = rewritePlatformRequest("antigravity", "/v1internal:streamGenerateContent", incoming.original, undefined,
    null, tmpdir(), "en", incoming.parsed, true);
  assert.equal(out.report.omittedMedia, 3);
  assert(out.raw && out.raw.length < 4096);
  console.log({ defaultLimitMiB: 128, defaultRejected: true, testLimitMiB: 192, before: incoming.original.length,
    after: out.raw.length, processPeakMiB: Math.round(process.resourceUsage().maxRSS / 1024) });
} finally {
  if (saved === undefined) delete process.env.CAM_MAX_BODY_MIB;
  else process.env.CAM_MAX_BODY_MIB = saved;
}
