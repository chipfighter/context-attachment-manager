// The same two source MP4s feed both offline CLI arms. Only the old edit
// flashes and sounds within the requested two-frame page [0.3, 0.5).
import assert from "node:assert/strict";
import { decodeVideo } from "../../plugin/src/core/media/video-decode.ts";
import { makeVideoBank, verifySync } from "./c6-scene.ts";

export function edits() {
  const bank = makeVideoBank();
  return [0.4, 0.9].map(time => {
    const cut = bank.find(v => v.flash === time && v.knock === time)!;
    const full = decodeVideo(cut.data, { limit: 20 });
    assert(full.audio && !full.next);
    verifySync(full.frames, full.audio.data, cut);
    return cut.data;
  });
}

export function videoChecks(originals: Buffer[]) {
  const spec = { start: 0.3, limit: 2 };
  const pages = originals.map(data => decodeVideo(data, spec));
  for (const page of pages) {
    assert.deepEqual(page.frames.map(f => f.time), [0.3, 0.4]);
    assert(page.next === 2 && page.audio?.first === 7200 && page.audio.last === 12000);
  }
  assert(!pages[0].audio!.data.equals(pages[1].audio!.data));
  assert(!pages[0].frames[1].data.equals(pages[1].frames[1].data));
  function check(parts: Record<string, any>[], revisions: number[]) {
    let at = 0;
    function label() {
      const p = parts[at++];
      assert.equal(p.type, "input_text");
      return p.text as string;
    }
    assert.match(label(), /^Script completed/);
    for (const [i, revision] of revisions.entries()) {
      const page = pages[revision - 1];
      const heading = label();
      assert(heading.startsWith("Attached video #" + (i + 1) + " revision " + revision + ","));
      assert(heading.includes("page [0.3,0.5)s, partial, next offset 2. 2 consecutive frames"));
      for (const frame of page.frames) {
        assert.equal(label(), "PTS " + frame.pts + " at " + frame.time + "s");
        const image = parts[at++];
        assert(image.type === "input_image" && image.image_url === "data:image/png;base64," + frame.data.toString("base64"));
      }
      assert(label().startsWith("Audio track 1, [0.3,0.5)s, samples [7200,12000) at 24000 Hz"));
      const audio = parts[at++];
      assert(audio.type === "input_audio" && audio.audio_url === "data:audio/wav;base64," + page.audio!.data.toString("base64"));
    }
    assert.equal(parts.length, at);
  }
  return { spec, check };
}
