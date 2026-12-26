// Default tests use opaque protocol bytes. Opt in to render actual cuts with FFmpeg.
import assert from "node:assert/strict";
import test from "node:test";
import { png } from "../src/testkit.ts";
import { exercise, scenes } from "./a1-replay.ts";

test("A1: no version can be recovered from a reused filename alone", () => {
  const cuts = [1, 2, 3].map(i => ({
    mp3: Buffer.alloc(512, i), mp4: Buffer.alloc(4096, i), png: png(4, 4, () => [i, 80, 90]),
  }));
  const { overwrite, separate, limits } = exercise(cuts, Buffer.alloc(2048, 7));
  assert.equal(overwrite.followUp.avOmitted, 0);
  assert.equal(separate.followUp.avOmitted, 6);
  assert.equal(overwrite.followUp.imagesRetrieved, 3);
  assert.equal(overwrite.comparison.firstAVFrom, "request-history");
  assert.equal(separate.comparison.firstAVFrom, "fixture-files");
  assert.equal(limits.missingHistoryRestored, false);
});

test("A1: 24 same-turn edits, 24 distinct images, four soundtracks and a silent control",
  { skip: process.env.CAM_TEST_VIDEO !== "1", timeout: 240000 }, () => {
    const { overwrite, separate, unique, cacheHitRate, modelRequests } = scenes();
    assert.deepEqual(unique, { png: 24, mp3: 4, mp4: 24 });
    assert.equal(overwrite.sameTurn.mediaCopies, 900);
    assert.equal(overwrite.sameTurn.before, overwrite.sameTurn.after);
    assert.equal(overwrite.followUp.imagesRetrieved, 24);
    assert.equal(separate.followUp.avOmitted, 48);
    assert.equal(overwrite.followUp.avOmitted, 0);
    assert.ok(separate.followUp.after < separate.followUp.before);
    assert.equal(cacheHitRate, null);
    assert.equal(modelRequests, 0);
  });
