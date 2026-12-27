import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempDisposableSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const script = join(import.meta.dirname, "project-demo.ts");

test("the offline demo isolates its data, cleans up and keeps owner links out of pipes", () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "t-"));
  function run(lang: string, ...args: string[]) {
    const env = { ...process.env, CAM_LANG: lang, CAM_DATA_DIR: join(temp.path, "existing-cam"),
      TMPDIR: temp.path, TEMP: temp.path, TMP: temp.path };
    const result = spawnSync(process.execPath, [script, ...args], {
      env, encoding: "utf8", windowsHide: true, timeout: 60_000,
    });
    assert.ifError(result.error);
    // Never include captured output in an assertion failure about owner links.
    assert.ok(!result.stdout.includes("http://") && !result.stderr.includes("http://"));
    assert.deepEqual(readdirSync(temp.path), []);
    return result;
  }
  const blocked = run("en", "--panel");
  assert.equal(blocked.status, 1);
  assert.equal(blocked.stdout, "");
  assert.match(blocked.stderr, /interactive terminal/);
  const demo = run("zh");
  assert.equal(demo.status, 0);
  assert.match(demo.stdout, /会话 A.*第 1 版.*会话 B.*第 2 版.*蓝色原图完全一致.*撤销授权.*已清理/s);
});
