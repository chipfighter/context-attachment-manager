// A host can summarize an active turn while the proxy and SDK still have all
// of its originals. References in that summary are not image tool results.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { rewritePlatformRequest } from "../../plugin/src/adapters/protocols/any.ts";
import { callPlatformTool, platformToolsFor } from "../../plugin/src/mcp-core.ts";
import { createCAM, type Format } from "../../sdk/src/index.ts";
import { png } from "./testkit.ts";

const originals = Array.from({ length: 11 }, (_, i) => png(4, 4, () => [i * 20, 0, 0]).toString("base64"));
const url = (data: string) => "data:image/png;base64," + data;

function history(format: Format, text: string, images: string[]) {
  const uploads = images.slice(0, 3), results = images.slice(3);
  const [id, name] = results.length ? ["capture", "screenshots"] : ["check", "status"];
  switch (format) {
    case "openai-responses": {
      const image = (data: string) => ({ type: "input_image", image_url: url(data) });
      return { input: [
        { type: "message", role: "user", content: [{ type: "input_text", text }, ...uploads.map(image)] },
        ...(!results.length ? [{ type: "compaction", encrypted_content: "opaque" }] : []),
        { type: "function_call", call_id: id, name, arguments: "{}" },
        { type: "function_call_output", call_id: id, output: results.length ? results.map(image) : "done" },
      ] };
    }
    case "openai-chat": {
      const image = (data: string) => ({ type: "image_url", image_url: { url: url(data) } });
      return { messages: [
        { role: "user", content: [{ type: "text", text }, ...uploads.map(image)] },
        { role: "assistant", tool_calls: [{ type: "function", id, function: { name, arguments: "{}" } }] },
        { role: "tool", tool_call_id: id, content: results.length ? results.map(image) : "done" },
      ] };
    }
    case "anthropic-messages": {
      const image = (data: string) => ({ type: "image", source: { type: "base64", media_type: "image/png", data } });
      return { messages: [
        { role: "user", content: [{ type: "text", text }, ...uploads.map(image)] },
        { role: "assistant", content: [{ type: "tool_use", id, name, input: {} }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: results.length ? results.map(image) : "done" }] },
      ] };
    }
    case "gemini": {
      const image = (data: string) => ({ inlineData: { mimeType: "image/png", data } });
      return { contents: [
        { role: "user", parts: [{ text }, ...uploads.map(image)] },
        { role: "model", parts: [{ functionCall: { id, name, args: {} } }] },
        { role: "model", parts: [{ functionResponse: { id, name, response: { output: "done" }, parts: results.map(image) } }] },
      ] };
    }
  }
}

for (const [format, platform, path] of [
  ["openai-responses", "opencode", "/v1/responses"],
  ["openai-chat", "workbuddy", "/v1/chat/completions"],
  ["anthropic-messages", "pi", "/v1/messages"],
  ["gemini", "antigravity", "/v1internal:generateContent"],
] as const) {
  test(format + " proxy and SDK keep compacted originals retrievable without replaying them", t => {
    const root = mkdtempSync(join(tmpdir(), "cam-platform-compact-"));
    const previous = process.env.CAM_DATA_DIR;
    process.env.CAM_DATA_DIR = root;
    t.after(() => {
      if (previous === undefined) delete process.env.CAM_DATA_DIR;
      else process.env.CAM_DATA_DIR = previous;
      rmSync(root, { recursive: true, force: true });
    });
    const session = "review";
    const sdk = createCAM().session({ tenant: "test", project: "design", session });
    const tool = sdk.tool(format);
    (tool.function ?? tool.functionDeclarations?.[0] ?? tool).description = platformToolsFor("en")[0].description;
    const request = (text: string, images: string[]) => ({ tools: [tool], ...history(format, text, images) });
    const send = (body: object) => rewritePlatformRequest(platform, path, Buffer.from(JSON.stringify(body)), undefined, session, root, "en");
    const prepare = (body: object) => sdk.prepare(format, body, { chatImageResults: true });
    const full = request("Compare layouts", originals);
    assert.equal(send(full).report.images, 11);
    const { images } = prepare(full);
    assert.equal(images.length, 11);

    const summary = "Summary: compared IMG-001 with IMG-011.\n" + sdk.handoff();
    for (const retained of [[], [originals[0]]]) {
      const compact = request(summary, retained);
      const wire = JSON.stringify(compact);
      for (let attempt = 0; attempt < 2; attempt++) {
        const proxy = send(compact), host = prepare(compact);
        assert.equal(proxy.report.images, retained.length);
        assert.equal(proxy.body.toString(), wire);
        assert.equal(host.stats.skipped, undefined);
        assert.equal(JSON.stringify(host.body), wire);
      }
    }
    const fetched = callPlatformTool(platform, "cam_view_image", { ids: ["IMG-011"], lang: "en" }, root, undefined, { CAM_SESSION_ID: session });
    assert.equal(fetched.content[1].data, originals[10]);
    assert.equal(sdk.fetch([images[10].id])[0].data, originals[10]);
  });
}
