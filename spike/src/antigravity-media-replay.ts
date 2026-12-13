// Offline Antigravity read_file replay. The client reads only synthetic fixtures. CAM sees ordinary requests.
// Run from the repository root with ffmpeg on PATH: node spike/src/antigravity-media-replay.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { rewritePlatformRequest } from "../../plugin/src/adapters/protocols/any.ts";
import { CORE_FETCH_REF_MARKER } from "../../plugin/src/core/request-index.ts";

const dir = mkdtempSync(join(resolve(tmpdir()), "cam-media-replay-"));
try {
  const video = { name: "clip.mp4", mimeType: "video/mp4", source: "testsrc2=size=320x180:rate=15", codec: "mpeg4" };
  const audio = { name: "tone.mp3", mimeType: "audio/mpeg", source: "sine=frequency=440", codec: "libmp3lame" };
  type Fixture = typeof video;
  const generate = (f: Fixture) => execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-y", "-f", "lavfi",
    "-i", f.source, "-t", "2", "-c", f.codec, f.name], { cwd: dir, windowsHide: true });
  generate(video);
  generate(audio);
  // Antigravity App 2.39 sends the MP4 processing hints alongside inlineData, but none for MP3.
  const read = (f: Fixture) => ({
    inlineData: { mimeType: f.mimeType, data: readFileSync(join(dir, f.name)).toString("base64") },
    ...(f.mimeType === "video/mp4" ? { videoMetadata: { contentLayers: ["FRAMES", "AUDIO"] }, mediaProcessing: "STATIC" } : {}),
  });
  type Media = ReturnType<typeof read>;
  const clip = read(video), tone = read(audio);
  const user = (text: string) => ({ role: "user", parts: [{ text }] });
  const call = (name: string, args: object) => ({ role: "model", parts: [{ functionCall: { name, args } }] });
  const result = (name: string, output: string, media?: Media) => ({
    role: "model", parts: [{ functionResponse: { name, response: { output }, ...(media ? { parts: [media] } : {}) } }],
  });
  type Message = { parts: { functionResponse?: ReturnType<typeof result>["parts"][number]["functionResponse"] }[] };
  const binaryOutput = (media: Media) => "Showing binary file of type " + media.inlineData.mimeType;
  const readPair = (f: Fixture, media?: Media) => [
    call("read_file", { Path: join(dir, f.name) }), result("read_file", media ? binaryOutput(media) : "Error: file not found", media),
  ];
  const fetchImage = { name: "cam_view_image", description: CORE_FETCH_REF_MARKER };
  function send(contents: unknown[], extra: { name: string }[] = [fetchImage]) {
    const request = { contents, tools: [{ functionDeclarations: [{ name: "read_file" }, ...extra] }] };
    const raw = Buffer.from(JSON.stringify({ request }));
    const { body } = rewritePlatformRequest("antigravity", "/v1internal:streamGenerateContent",
      raw, undefined, "fixture-session", dir, "en");
    return { raw, body, contents: JSON.parse(body.toString()).request.contents as Message[] };
  }
  // Compare every read result in place. A copied payload elsewhere must not mask a missing or stale one.
  function check(sent: ReturnType<typeof send>, expected: (Media | null | "error")[]) {
    const results = sent.contents.flatMap(m => m.parts.flatMap(p =>
      p.functionResponse?.name === "read_file" ? [p.functionResponse] : []));
    assert.equal(results.length, expected.length);
    for (const [i, want] of expected.entries()) {
      const parts = results[i].parts ?? [];
      if (want && want !== "error") {
        assert.equal(parts.length, 1, `read result ${i + 1} must have one original`);
        assert.ok(isDeepStrictEqual(parts[0], want), "media bytes, type or metadata changed");
        assert.ok(results[i].response.output === binaryOutput(want), "binary output label changed");
      } else {
        assert.equal(parts.length, 0, `read result ${i + 1} still carries media`);
        const output = results[i].response.output;
        assert.ok(want === "error" ? output === "Error: file not found" :
          output.startsWith("Showing binary file of type ") && output.includes("read_file"), "missing error, file type or re-read hint");
      }
    }
  }

  const first = [user("Read the clip and the tone."), ...readPair(video, clip)];
  const batch = [...first, ...readPair(audio, tone)];
  const single = send(first), both = send(batch);
  check(single, [clip]);
  check(both, [clip, tone]);
  assert.ok(single.body.equals(single.raw) && both.body.equals(both.raw), "first reads changed");
  assert.ok(send(batch).body.equals(both.body), "retry changed");
  check(send([...first, ...readPair(video, read(video))]), [clip, clip]);

  const sameTurn = send([...batch, call("inspect_metadata", {}), result("inspect_metadata", "2 s")],
    [fetchImage, { name: "inspect_metadata" }]);
  check(sameTurn, [clip, tone]);
  assert.ok(sameTurn.body.equals(sameTurn.raw), "a later tool must not evict this turn's media");
  const messages = [...batch, { role: "model", parts: [{ text: "Reviewed both." }] }, user("Summarize your findings.")];
  const later = send(messages);
  check(later, [null, null]);
  check(send(messages, []), [null, null]);
  assert.ok(later.body.length < later.raw.length && !later.body.includes(clip.inlineData.data) && !later.body.includes(tone.inlineData.data));
  assert.ok(send(messages).body.equals(later.body), "folded retry changed");
  for (const f of [video, audio]) {
    const replay = send([...messages, ...readPair(f, read(f))]);
    check(replay, [null, null, f === video ? clip : tone]);
    assert.ok(JSON.stringify(replay.contents.slice(0, messages.length)) === JSON.stringify(later.contents), "re-read changed prefix");
  }

  // A changed or missing file becomes visible to CAM only when the app returns a new read result.
  generate({ ...audio, source: "sine=frequency=880" });
  const changed = read(audio);
  assert.ok(changed.inlineData.data !== tone.inlineData.data);
  unlinkSync(join(dir, video.name));
  assert.ok(send(messages).body.equals(later.body), "a filesystem change alone changed the rewrite");
  check(send([...messages, ...readPair(audio, changed)]), [null, tone, changed]);
  check(send([...messages, ...readPair(video)]), [clip, null, "error"]);

  console.log(JSON.stringify({ firstBatchBytes: both.body.length, sameTurnBytes: sameTurn.body.length,
    originalRequestBytes: later.raw.length, rewrittenRequestBytes: later.body.length,
    verifiedRereads: [video.mimeType, audio.mimeType], changedAndMissingRestored: true }));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
