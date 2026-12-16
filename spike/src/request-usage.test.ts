import assert from "node:assert/strict";
import test from "node:test";
import { requestUsage } from "../../plugin/src/core/engine/request-usage.ts";

test("usage counts image occurrences and signed decoded sizes, keeping only numbers", () => {
  const report = {
    images: 5, replaced: [{ mode: "plain" }, { mode: "duplicate" }], copies: ["same", "same"],
    compacted: { listed: 15, resent: ["pinned"] }, pdfs: { replaced: ["doc"] }, omittedMedia: 3, handoff: { images: 2 },
  };
  assert.deepEqual(requestUsage(report, 100, 125), {
    requests: 1, images: 5, omitted: 4, handoffImages: 2, bytesReduced: -25,
  });
  for (const flag of ["blocked", "skipped", "fallback"]) {
    assert.equal(requestUsage({ ...report, [flag]: true }, 100, 100), undefined);
  }
});

test("a multimodal edit can have no incoming image", () => {
  for (const report of [
    { compacted: { resent: ["image"] } }, { restoredFetches: 2 }, { pdfs: { replaced: ["doc"] } }, { omittedMedia: 1 },
  ]) assert.deepEqual(requestUsage(report, 120, 80), {
    requests: 1, images: 0, omitted: 0, handoffImages: 0, bytesReduced: 40,
  });
  assert.equal(requestUsage({ handoff: { images: 1 } }, 100, 125)?.handoffImages, 1);
  assert.equal(requestUsage({ images: 1 }, 100, 100)?.bytesReduced, 0);
});

test("attachment text costs bytes on every request even when there are no images", () => {
  for (const report of [
    { compacted: { listed: 5, resent: [] } }, { handoff: { images: 0 } }, { featureAt: 0 },
  ]) assert.deepEqual(requestUsage(report, 100, 125), {
    requests: 1, images: 0, omitted: 0, handoffImages: 0, bytesReduced: -25,
  });
  assert.equal(requestUsage({ images: 0, auto: true, replaced: [], decodedAfter: 125 }, 100, 125), undefined);
});
