// Drive each actual result position through the production relay without an
// account or a model. Recreate the final transcript seen in the live trial.
import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { scene } from "../transport/media-cycle-fixture.ts";
import { audioFixture } from "./media-relay-fixture.ts";

type Json = Record<string, any>;
test("24 same-file edits keep prior delivery distinct from absence through the final comparison", {
  skip: process.env.CAM_TEST_ASTRA_VOICE !== "1" || process.platform !== "win32", timeout: 180000,
}, async () => {
  using tmp = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-same-turn-"));
  const { takes, targets } = scene(join(tmp.path, "blind"), 93721);
  using f = audioFixture(tmp.path);
  const file = "mix.wav", turn = f.begin("Listen to every mix.wav and compare earlier versions.");
  assert((await turn.edit()).commit());
  const exited = new Map<number, string>();
  let repeats = 0;
  for (let n = 1; n <= 24; n++) {
    f.save(takes[n-1].data);
    await turn.call(targets(n).map(i => i === n ? { file } : { file, revision: i })).finish();
    const before = readFileSync(f.path);
    const edit = await turn.edit();
    assert(edit.commit());
    const input: Json[] = JSON.parse(edit.raw.toString()).input;
    const rows = input.filter(r => r.type === "custom_tool_call_output");
    assert.equal(rows.length, n);
    for (let i = 1; i <= n; i++) {
      const output: Json[] = rows[i-1].output;
      const audio = output.filter(part => part.type === "input_audio");
      const kept = i % 4 === 0 || i > (n <= 10 ? 0 : n <= 18 ? 8 : 16);
      if (kept) {
        assert(!exited.has(i));
        assert.deepEqual(audio.map(p => Buffer.from(p.audio_url.split(",")[1], "base64")),
          targets(i).map(t => takes[t-1].data));
        if (i < n) repeats += audio.length;
      } else {
        assert.equal(audio.length, 0);
        const text = output.at(-1)!.text;
        assert.match(text, /^Audio attached here in an earlier completed request\. Omitted only from this replay\./);
        assert(text.includes("#1 revision " + i + " ["));
        if (exited.has(i)) assert.equal(text, exited.get(i));
        exited.set(i, text);
      }
    }
    assert.equal(edit.counts.missing, 0);
    assert.equal(edit.counts.omitted, exited.size);
    assert(edit.complete?.());
    assert(before.equals(readFileSync(f.path)));
  }
  assert.deepEqual([exited.size, repeats, f.status().versions], [12, 216, 24]);
  for (const id of [6, 10, 11, 13, 14, 15]) assert(exited.has(id));
  const raw = readFileSync(f.path, "utf8");
  assert.doesNotMatch(raw, /Audio attached here|data:audio|input_audio/);
  assert.equal(raw.split("Reference only.").length - 1, 24);
  // A new call can bring back the exact affected set in any order.
  const order = [14, 6, 10, 11, 15, 13];
  await turn.call(order.map(revision => ({ file, revision }))).finish();
  const recall = await turn.edit();
  assert(recall.commit());
  const parts: Json[] = JSON.parse(recall.raw.toString()).input.at(-1).output;
  assert.deepEqual(parts.filter(p => p.type === "input_audio").map(p => Buffer.from(p.audio_url.split(",")[1], "base64")),
    order.map(i => takes[i-1].data));
  assert.equal(recall.counts.omitted, 12);
});
