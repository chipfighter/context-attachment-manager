import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { readUsage, recordUsage } from "../../plugin/src/core/usage.ts";

const rootOf = (t: TestContext) => {
  const root = mkdtempSync(join(tmpdir(), "cam usage-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
};
const now = new Date(2026, 0, 2, 0, 15);
const zero = { requests: 0, images: 0, omitted: 0, bytesReduced: 0, fetched: 0, afterCompaction: 0, handoffImages: 0 };

test("stats use local calendar days, including today, even before the first event", (t) => {
  const root = rootOf(t);
  const empty = readUsage(root, now);
  assert.deepEqual(empty.totals, zero);
  assert.equal(empty.daily.length, 30);
  assert.equal(empty.daily[0].date, "2025-12-04");
  assert.equal(empty.daily.at(-1)?.date, "2026-01-02");
  assert.deepEqual(readdirSync(root), []);
  recordUsage({ images: 2, omitted: 1, requests: 1, bytesReduced: 1500 }, root, new Date(2026, 0, 1, 23, 59));
  recordUsage({ requests: 1, images: 1, handoffImages: 1, bytesReduced: -400 }, root, now);
  recordUsage({ fetched: 2, afterCompaction: 1 }, root, now);
  const out = readUsage(root, now, 2);
  assert.deepEqual(out.totals, { requests: 2, images: 3, omitted: 1, bytesReduced: 1100, fetched: 2, afterCompaction: 1, handoffImages: 1 });
  assert.deepEqual(out.daily[1], { ...zero, date: "2026-01-02", requests: 1, images: 1, bytesReduced: -400, fetched: 2, afterCompaction: 1, handoffImages: 1 });
  assert.equal(out.partial, false);
  assert.equal(readUsage(root, now, 1).totals.bytesReduced, -400);
});

test("only daily counters are stored, expired counters are pruned and no logs or private fields read back", (t) => {
  const root = rootOf(t);
  const dir = join(root, "state", "usage");
  recordUsage({ fetched: 7 }, root, new Date(2025, 11, 3));
  assert.ok(existsSync(dir));
  writeFileSync(join(dir, "other.json"), "never touch");
  const extra = { fetched: 3, secret: "session-title-or-key", thread: "private" };
  recordUsage(extra, root, now);
  recordUsage(extra, root, now);
  assert.deepEqual(readUsage(root, now).totals, { ...zero, fetched: 6 });
  assert.equal(readFileSync(join(dir, "other.json"), "utf8"), "never touch");
  const files = readdirSync(dir).filter(name => name !== "other.json");
  assert.equal(files.length, 1);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, files[0]), "utf8")), { ...zero, fetched: 6 });
  assert.deepEqual(readUsage(root, new Date(2025, 11, 3)).totals, zero);
});

test("broken or untrusted counters cannot reach readers or break a request", (t) => {
  const root = rootOf(t);
  const dir = join(root, "state", "usage");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "2026-01-02.json"), '{"images":"private"}');
  recordUsage({ fetched: 1 }, root, now);
  const out = readUsage(root, now);
  assert.equal(out.partial, true);
  assert.equal(out.totals.fetched, 1);
  assert.doesNotMatch(JSON.stringify(out), /private/);
  const bad = join(root, "bad");
  writeFileSync(bad, "not a folder");
  assert.doesNotThrow(() => recordUsage({ fetched: 1 }, bad));
  assert.equal(readUsage(bad).partial, true);
});

test("a fully occupied day reports incomplete stats without blocking or touching other writers", (t) => {
  const root = rootOf(t);
  const dir = join(root, "state", "usage");
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < 16; i++) writeFileSync(join(dir, "2026-01-02" + (i ? "." + i : "") + ".json.tmp"), "pending");
  recordUsage({ fetched: 1 }, root, now);
  assert.equal(readUsage(root, now).partial, true);
  assert.equal(readFileSync(join(dir, "2026-01-02.json.tmp"), "utf8"), "pending");
  assert.equal(readUsage(root, new Date(2026, 0, 3), 1).partial, false);
});

test("separate engine and MCP writers do not lose concurrent counts", async (t) => {
  const root = rootOf(t);
  const module = new URL("../../plugin/src/core/usage.ts", import.meta.url).href;
  const program = `import { recordUsage } from ${JSON.stringify(module)};
    for (let i = 0; i < 40; i++) recordUsage({ fetched: 1 }, process.argv[1], new Date(2026,0,2));`;
  await Promise.all(Array.from({ length: 4 }, () => new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", program, root], { windowsHide: true });
    child.once("error", reject);
    child.once("exit", code => code === 0 ? resolve() : reject(new Error("usage writer " + code)));
  })));
  assert.deepEqual(readUsage(root, now).totals, { ...zero, fetched: 160 });
});

test("cam stats reads the same local counters and exposes only sanitized daily numbers", (t) => {
  const root = rootOf(t);
  const cli = fileURLToPath(new URL("../../plugin/src/cam.ts", import.meta.url));
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, "stats", ...args], {
    env: { ...process.env, CAM_LANG: "en", CODEX_HOME: root, CAM_DATA_DIR: root }, encoding: "utf8", windowsHide: true,
  });
  assert.match(run().stdout, /No activity/);
  assert.deepEqual(readdirSync(root), []);
  recordUsage({ images: 5, omitted: 2, requests: 1, bytesReduced: -2400 }, root);
  const json = run("--json", "--days", "7");
  assert.equal(json.status, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout), readUsage(root, new Date(), 7));
  assert.match(run().stdout, /-2\.4 KB/);
  assert.notEqual(run("--days", "31").status, 0);
  assert.notEqual(run("--unknown").status, 0);
});
