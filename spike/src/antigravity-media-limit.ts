// Manual #28 boundary replay. No network. Emits three synthetic base64 payloads totaling 106.5 MB before encoding.
// Run on its own to measure the peak for the proxy's streaming reader and rewrite.
import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import { tmpdir } from "node:os";
import { readManagedBody, requestLimit } from "../../plugin/src/core/engine/request-body.ts";
import { rewriteAntigravityStream } from "../../plugin/src/adapters/protocols/any.ts";
import { antigravityRequestReader } from "../../plugin/src/adapters/protocols/gemini/request-reader.ts";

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
function* chunks() {
  yield Buffer.from(template[0]);
  for (const [i, suffix] of template.slice(1).entries()) {
    // Distinct originals so deduplication cannot mask the cost of retaining all three.
    const block = Buffer.alloc(64 * 1024, "AQg"[i]);
    let left = 4 * Math.ceil(size / 3) - 2;
    for (; left >= block.length; left -= block.length) yield block;
    yield block.subarray(0, left);
    yield Buffer.from("==" + suffix);
  }
}

const saved = process.env.CAM_MAX_BODY_MIB;
try {
  delete process.env.CAM_MAX_BODY_MIB;
  const limit = requestLimit(true);
  assert.equal(limit, 256 * 1024 ** 2);
  const reader = antigravityRequestReader();
  const incoming = await readManagedBody(Readable.from(chunks()) as IncomingMessage, "identity", limit, () => {}, () => reader);
  assert(incoming.streamed && incoming.decodedBytes > 128 * 1024 ** 2);
  assert.equal(reader.payloads.size, 3);
  const metadata = Buffer.byteLength(incoming.parsed.text);
  assert(metadata < 4096, "large media reached JSON.parse");
  const out = rewriteAntigravityStream(reader, incoming.parsed, null, tmpdir(), "en", limit);
  assert.equal(out.report.omittedMedia, 3);
  assert(out.raw.length < 4096);
  const results = JSON.parse(out.raw.toString()).request.contents.filter((item: any) => item.parts[0].functionResponse);
  assert.equal(results.length, 3);
  for (const item of results) assert.deepEqual(item.parts[0].functionResponse.parts, []);
  console.log({ defaultLimitMiB: limit / 1024 ** 2, before: incoming.decodedBytes, metadata,
    after: out.raw.length, processPeakMiB: Math.round(process.resourceUsage().maxRSS / 1024) });
} finally {
  if (saved === undefined) delete process.env.CAM_MAX_BODY_MIB;
  else process.env.CAM_MAX_BODY_MIB = saved;
}
