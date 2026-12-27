import assert from "node:assert/strict";
import test from "node:test";
import { nativeComparison, planNativeReplay, type NativeGroup } from "../../plugin/src/core/media/native-replay.ts";
import { NATIVE_PLAYBACK_LIMIT } from "../../plugin/src/core/media/native-source.ts";

const group = (id: string, ...digests: string[]): NativeGroup => ({
  clips: digests.map((digest, part) => ({
    part, clip: { id: id + part, digest, bytes: NATIVE_PLAYBACK_LIMIT, mime: "audio/wav", durationMs: 1000 },
  })),
  recent: true, progressed: true,
});

test("comparison audio uses at most two extra playback limits, without splitting a group", () => {
  const original = group("src", "a", "b", "c");
  const pair = group("pair", "a", "b"), last = { ...group("last", "c"), progressed: false };
  const groups = [original, pair, last];
  assert.deepEqual(nativeComparison(groups).extra, [pair]);
  pair.clips[0].clip.bytes++;
  assert.deepEqual(nativeComparison(groups).extra, []);
  pair.clips[0].clip.bytes--;
  pair.clips[0].clip.mime = "audio/mpeg";
  assert.deepEqual(nativeComparison(groups).extra, []);
});

test("both languages distinguish attached copies from a comparison which no longer fits", () => {
  const original = group("src", "a", "b"), a = group("a", "a");
  const groups = [original, a, { ...group("b", "b"), progressed: false }];
  const comparison = nativeComparison(groups);
  for (const lang of ["zh", "en"] as const) {
    const full = planNativeReplay(groups, comparison.extra, comparison, lang);
    const tight = planNativeReplay(groups, [], comparison, lang);
    const attached = lang === "zh" ? /已附相同原声/ : /same audio attached/;
    const missing = lang === "zh" ? /本次未附/ : /not attached/;
    assert.match(full.omitted.get("src0")!, attached);
    assert.match(tight.omitted.get("src0")!, missing);
    assert.match(tight.omitted.get("src1")!, attached);
    assert.match(tight.omitted.get("a0")!, missing);
    for (const plan of [full, tight]) {
      const labels = [...plan.omitted.values()].join("\n");
      assert.doesNotMatch(labels, /cam_read_audio/);
      assert.doesNotMatch(labels, /避免|沿用|已听|回听|avoid|prior observations|heard|replay/i);
    }
  }
});
