// Offline Antigravity read_file experiment. Requires ffmpeg on PATH.
// Compare released CAM with substituting a path in known, already-consumed
// fixture results. The second case models a proposal, not a shipped adapter.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rewritePlatformRequest } from "../../plugin/src/adapters/protocols/any.ts";
import { CORE_FETCH_REF_MARKER } from "../../plugin/src/core/request-index.ts";

const dir = mkdtempSync(join(tmpdir(), "cam-media-replay-"));
try {
  const fixtures = [
    { name: "clip.mp4", mimeType: "video/mp4", source: "testsrc2=size=320x180:rate=15", codec: "mpeg4" },
    { name: "tone.mp3", mimeType: "audio/mpeg", source: "sine=frequency=440", codec: "libmp3lame" },
  ];
  for (const f of fixtures) {
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", f.source, "-t", "2", "-c", f.codec, join(dir, f.name)]);
  }
  const read = (f: typeof fixtures[number]) => ({
    inlineData: { mimeType: f.mimeType, data: readFileSync(join(dir, f.name)).toString("base64") },
  });
  const readCall = (f: typeof fixtures[number]) => ({
    role: "model", parts: [{ functionCall: { name: "read_file", args: { path: f.name } } }],
  });
  const result = (output: string, parts: ReturnType<typeof read>[]) => ({
    role: "model", parts: [{ functionResponse: { name: "read_file", response: { output }, parts } }],
  });
  const originals = fixtures.map(read);
  const user = (text: string) => ({ role: "user", parts: [{ text }] });
  const history = fixtures.flatMap((f, i) => [readCall(f), result(f.name, [originals[i]])]);
  type Message = { role: string; parts: Record<string, any>[] };
  function foldPreviousReads(contents: Message[]) {
    const lastAction = contents.findLastIndex(message => message.role === "model"
      && message.parts.some(part => part.text || part.functionCall));
    return contents.map((message, i) => {
      if (i === 0 || i >= lastAction || message.parts.length !== 1) return message;
      const preceding = contents[i - 1];
      const call = preceding.parts.length === 1 && preceding.parts[0].functionCall;
      const response = message.parts[0].functionResponse;
      if (call?.name !== "read_file" || response?.name !== "read_file" || response.parts?.length !== 1) return message;
      // Only this experiment's two known files may be opened, never a path supplied by the request.
      const fixture = fixtures.find(f => f.name === call.args?.path);
      if (!fixture || !existsSync(join(dir, fixture.name))) return message;
      const inline = response.parts[0].inlineData;
      if (inline?.mimeType !== fixture.mimeType || inline.data !== read(fixture).inlineData.data) return message;
      const output = `${response.response.output}\nEarlier ${fixture.mimeType}. Use read_file on ${fixture.name} to revisit.`;
      return { ...message, parts: [{ ...message.parts[0], functionResponse: {
        ...response, response: { ...response.response, output }, parts: [],
      } }] };
    });
  }
  const send = (contents: unknown[]) => {
    const body = { request: { contents, tools: [{ functionDeclarations: [
      { name: "read_file" }, { name: "cam_view_image", description: CORE_FETCH_REF_MARKER },
    ] }] } };
    return rewritePlatformRequest("antigravity", "/v1internal:streamGenerateContent",
      Buffer.from(JSON.stringify(body)), undefined, "fixture-session", dir, "en").body;
  };
  const prompt = user("Read the clip and the tone.");
  const reply = { role: "model", parts: [{ text: "Reviewed both." }] };
  const later = user("Summarize your findings.");
  const messages = [prompt, ...history, reply, later];
  const normal = send(messages);
  const folded = send(foldPreviousReads(messages));
  assert.deepEqual(foldPreviousReads([prompt, ...history.slice(0, 2)]), [prompt, ...history.slice(0, 2)]);
  const sameTurn = send(foldPreviousReads([prompt, ...history]));
  assert.ok(!sameTurn.includes(originals[0].inlineData.data) && sameTurn.includes(originals[1].inlineData.data));
  for (const [i, f] of fixtures.entries()) {
    assert.ok(normal.includes(originals[i].inlineData.data), `released adapter forwarded ${f.name}`);
    assert.ok(!folded.includes(originals[i].inlineData.data));
    // Simulate the client's native tool re-reading one file. Compare the
    // actual outgoing payload to the bytes of the original tool result.
    const recalled = send(foldPreviousReads([...messages, readCall(f), result(f.name, [read(f)])]));
    const response = JSON.parse(recalled.toString()).request.contents.at(-1).parts[0].functionResponse;
    assert.deepEqual(response.parts, [originals[i]]);
    assert.ok(!recalled.includes(originals[1 - i].inlineData.data));
  }
  unlinkSync(join(dir, fixtures[0].name));
  writeFileSync(join(dir, fixtures[1].name), "changed fixture");
  assert.deepEqual(send(foldPreviousReads(messages)), normal);
  console.log(JSON.stringify({ releasedRequestBytes: normal.length, proposedRequestBytes: folded.length,
    verifiedRereads: fixtures.map(f => f.name) }));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
