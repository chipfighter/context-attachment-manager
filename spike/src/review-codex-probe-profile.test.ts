import assert from "node:assert/strict";
import { mkdirSync, mkdtempDisposableSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";
import { test } from "node:test";
import { dedicatedHome } from "./review-codex-probe-profile.ts";

test("the daily, default, parent and nested CLI directories are never eligible", () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "cam-profile-"));
  const daily = [join(temp.path, ".codex"), join(temp.path, "active")];
  const nested = join(daily[1], "nested");
  for (const path of [...daily, nested]) mkdirSync(path);
  for (const path of [undefined, "", "relative", parse(temp.path).root, temp.path, ...daily, nested]) {
    assert.throws(() => dedicatedHome(path, daily, new Set()), /CAM_REVIEW_CODEX_HOME/);
  }
  assert.deepEqual(readdirSync(daily[0]), []);
  assert.deepEqual(readdirSync(daily[1]), ["nested"]);
});

test("an independent profile outside the checkout accepts only earlier probe archives", () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "cam-profile-"));
  const home = join(temp.path, "review"), daily = [join(temp.path, "daily")];
  const active = join(home, "sessions", "2026", "12", "28");
  mkdirSync(active, { recursive: true });
  assert(dedicatedHome(home, daily, new Set()));
  const archive = join(home, "archived_sessions"), name = "rollout-fixture.jsonl";
  mkdirSync(archive);
  writeFileSync(join(archive, name), "");
  assert.throws(() => dedicatedHome(home, daily, new Set()), /other sessions/);
  assert(dedicatedHome(home, daily, new Set([name])));
  writeFileSync(join(active, name), "");
  assert.throws(() => dedicatedHome(home, daily, new Set([name])), /other sessions/);
});
