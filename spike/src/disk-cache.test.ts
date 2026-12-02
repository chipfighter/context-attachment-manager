import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { cachedFile, ORPHAN_GRACE_MS, pruneDiskCaches, prunePlatformOrphans } from "../../plugin/src/core/disk-cache.ts";

test("disk LRU counts allocation blocks and only evicts recognized cache files", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "cam-disk-cache-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const old = new Date(Date.now() - 120_000);
  const put = (file: string) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "-");
    utimesSync(file, old, old);
    return file;
  };
  const digest = "a".repeat(64);
  const pixel = put(join(root, "cache", "pixels", "aa", digest));
  const hot = put(join(root, "cache", "pixels", "bb", "b".repeat(64)));
  const wrongShard = put(join(root, "cache", "pixels", "bb", digest));
  const temp = put(join(root, "platforms", "workbuddy", "images", digest + ".123.tmp"));
  utimesSync(temp, new Date(0), new Date(0));
  const oldAsset = put(join(root, "platforms", "workbuddy", "images", digest));
  const recentAsset = put(join(root, "platforms", "opencode", "images", digest));
  const session = put(join(root, "platforms", "workbuddy", "sessions", digest + ".json"));
  const outside = put(join(root, "outside", digest));
  mkdirSync(join(root, "platforms", "mirror"));
  symlinkSync(dirname(outside), join(root, "platforms", "mirror", "images"), "junction");
  assert.equal(cachedFile(hot, 128, true), true);
  assert.equal(cachedFile(recentAsset, 128, true), true);

  await pruneDiskCaches(root, 4096);
  assert.ok(!existsSync(pixel));
  for (const file of [temp, oldAsset, hot, recentAsset, wrongShard, session, outside]) assert.ok(existsSync(file), file);
});

test("prunePlatformOrphans sweeps old unreferenced blobs and CAM temps while preserving live, recent, and symlinked files", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "cam-orphan-sweep-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const now = Date.now();
  const expired = new Date(now - ORPHAN_GRACE_MS - 60_000);
  const recent = new Date(now - 60_000);
  const put = (file: string, content: string, mtime: Date) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
    utimesSync(file, mtime, mtime);
    return file;
  };

  const liveDigest = "1".repeat(64);
  const refOnlyDigest = "2".repeat(64);
  const orphanDigest = "3".repeat(64);
  const recentOrphanDigest = "4".repeat(64);
  const uuid = "11111111-2222-4333-8444-555555555555";

  const opencode = join(root, "platforms", "opencode");
  put(join(opencode, "sessions", `${"a".repeat(32)}.json`), JSON.stringify({
    images: { [liveDigest]: { id: "IMG-001", mime: "image/png", turn: 1, kind: "upload", width: 8, height: 8 } },
  }), expired);
  put(join(opencode, "refs", `${"A".repeat(24)}.json`), JSON.stringify({
    session: "a".repeat(32),
    id: "IMG-002",
    contentId: refOnlyDigest,
  }), expired);

  const liveBlob = put(join(opencode, "images", liveDigest), "live-base64", expired);
  const refOnlyBlob = put(join(opencode, "images", refOnlyDigest), "ref-base64", expired);
  const orphanBlob = put(join(opencode, "images", orphanDigest), "orphan-base64", expired);
  const recentOrphanBlob = put(join(opencode, "images", recentOrphanDigest), "recent-base64", recent);
  const oldCamTmp = put(join(opencode, "images", `${liveDigest}.${uuid}.tmp`), "partial", expired);
  const recentCamTmp = put(join(opencode, "images", `${orphanDigest}.${uuid}.tmp`), "partial", recent);
  const nonCamTmp = put(join(opencode, "images", `${orphanDigest}.123.tmp`), "foreign", expired);
  const foreignFile = put(join(opencode, "images", "readme.txt"), "keep", expired);

  const outside = put(join(root, "outside", orphanDigest), "outside", expired);
  mkdirSync(join(root, "platforms", "mirror"), { recursive: true });
  symlinkSync(dirname(outside), join(root, "platforms", "mirror", "images"), "junction");

  const result = await prunePlatformOrphans(root, { now, canWrite: () => true, writeGeneration: () => 1 });
  assert.equal(result.deleted, 2);
  assert.ok(!existsSync(orphanBlob), "old unreferenced orphan blob is removed");
  assert.ok(!existsSync(oldCamTmp), "old CAM UUID temp file is removed");
  for (const kept of [liveBlob, refOnlyBlob, recentOrphanBlob, recentCamTmp, nonCamTmp, foreignFile, outside]) {
    assert.ok(existsSync(kept), `expected to keep ${kept}`);
  }
  assert.ok(result.skippedPlatforms.includes("mirror"));
});

test("prunePlatformOrphans fails closed on corrupt sessions/refs, lost write authority, and concurrent writes", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "cam-orphan-guards-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const now = Date.now();
  const expired = new Date(now - ORPHAN_GRACE_MS - 60_000);
  const put = (file: string, content: string) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
    utimesSync(file, expired, expired);
    return file;
  };
  const orphanDigest = "5".repeat(64);

  // Platform 1: corrupt session JSON -> entire platform skipped.
  const brokenSessionOrphan = put(join(root, "platforms", "workbuddy", "images", orphanDigest), "orphan");
  put(join(root, "platforms", "workbuddy", "sessions", `${"b".repeat(32)}.json`), "{not-json");

  // Platform 2: corrupt ref JSON -> entire platform skipped.
  const brokenRefOrphan = put(join(root, "platforms", "goose", "images", orphanDigest), "orphan");
  put(join(root, "platforms", "goose", "refs", `${"B".repeat(24)}.json`), '{"broken":true}');

  // Platform 3: healthy platform with an orphan.
  const healthyOrphan = put(join(root, "platforms", "opencode", "images", orphanDigest), "orphan");
  put(join(root, "platforms", "opencode", "sessions", `${"c".repeat(32)}.json`), JSON.stringify({ images: {} }));

  // Guard 1: retiring / waiting engine (canWrite === false) deletes nothing at all.
  const blocked = await prunePlatformOrphans(root, { now, canWrite: () => false, writeGeneration: () => 1 });
  assert.equal(blocked.deleted, 0);
  assert.ok(existsSync(healthyOrphan));

  // Guard 2: concurrent core write advancing writeGeneration mid-scan aborts unlink.
  let genReads = 0;
  const raced = await prunePlatformOrphans(root, { now, canWrite: () => true, writeGeneration: () => ++genReads });
  assert.equal(raced.deleted, 0);
  assert.ok(existsSync(healthyOrphan), "orphan survives when write generation changes during scan");

  // Guard 3: normal authoritative sweep removes only the healthy platform's orphan and skips corrupt platforms.
  const clean = await prunePlatformOrphans(root, { now, canWrite: () => true, writeGeneration: () => 5 });
  assert.equal(clean.deleted, 1);
  assert.ok(!existsSync(healthyOrphan));
  assert.ok(existsSync(brokenSessionOrphan));
  assert.ok(existsSync(brokenRefOrphan));
  assert.ok(clean.skippedPlatforms.includes("workbuddy"));
  assert.ok(clean.skippedPlatforms.includes("goose"));
});
