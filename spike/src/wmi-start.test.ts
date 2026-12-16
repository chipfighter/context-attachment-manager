// Regression for #24. The Windows launcher must not parse long, user-specific input as PowerShell commands.
import assert from "node:assert/strict";
import childProcess, { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempDisposableSync, readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { startOutsideJob, windowsCommandLine } from "../../plugin/src/engine.ts";

const sample = "中文/α/東京 😀\r\n'\"$()\`=;" + "x".repeat(16_384);

test("WMI input is data only and only a single successful result counts as a launch", async t => {
  const calls: { args: string[]; input: string }[] = [];
  let output = "started 0 4231\r\n", code = 0;
  const hook = t.mock.method(childProcess, "spawn", (file: string, args: string[], options: any) => {
    assert.equal(file, "powershell.exe");
    assert.equal(options.windowsHide, true);
    const proc = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
    let input = "";
    proc.stdin.on("data", chunk => { input += chunk; });
    proc.stdin.on("end", () => {
      calls.push({args, input});
      proc.stdout.end(output);
      proc.emit("close", code);
    });
    return proc;
  });
  syncBuiltinESMExports();
  t.after(() => { hook.mock.restore(); syncBuiltinESMExports(); });
  const command = ["node.exe", "D:\\a folder\\example.ts", "O'Brien"];
  const cwd = "D:\\测试";
  assert.equal(await startOutsideJob(command, cwd, { TEST: sample, EMPTY: "", OMIT: undefined }), 4231);
  assert.ok(calls[0].input.startsWith("{"), "stdin must contain JSON, not executable commands");
  assert.deepEqual(JSON.parse(calls[0].input), { commandLine: windowsCommandLine(command), cwd, vars: ["TEST=" + sample, "EMPTY="] });
  code = 1;
  assert.equal(await startOutsideJob(["other"], "E:\\", {}), null);
  assert.deepEqual(calls[1].args, calls[0].args, "PowerShell command must be independent of the payload");
  code = 0;
  for (output of ["started 0 0", "started 21 123", "error\nstarted 0 123", "started 0 123\nstarted 0 123"])
    assert.equal(await startOutsideJob(command, cwd, {}), null);
});

test("Windows PowerShell stops before process creation if startup flags are missing", { skip: process.platform !== "win32" }, async t => {
  const original = childProcess.spawn;
  const results: string[] = [];
  const hook = t.mock.method(childProcess, "spawn", (file: string, args: string[], options: any) => {
    assert.equal(file, "powershell.exe");
    const stub = `
      function New-CimInstance { [pscustomobject]@{ShowWindow=0; CreateFlags=$null} }
      function Invoke-CimMethod { [Console]::WriteLine('unexpected create'); exit 1 }
    `;
    const proc = original(file, [...args.slice(0, -1), stub + args.at(-1)], options);
    proc.stdout!.on("data", chunk => results.push(chunk.toString()));
    return proc;
  });
  syncBuiltinESMExports();
  t.after(() => { hook.mock.restore(); syncBuiltinESMExports(); });
  assert.equal(await startOutsideJob(["cam-test-only"], tmpdir(), { TEST: sample }), null);
  assert.equal(results.join("").trim(), "failed startup");
});

test("Windows PowerShell passes a long Unicode environment through WMI without a console", { skip: process.platform !== "win32" }, async t => {
  const tmp = mkdtempDisposableSync(join(tmpdir(), "cam-wmi-"));
  t.after(() => tmp.remove());
  const result = join(tmp.path, "result.json");
  const child = `
    const fs = require('node:fs'), hash = require('node:crypto').createHash('sha256');
    const digest = hash.update(process.env.CAM_TEST_PAYLOAD || '').digest('hex');
    const out = process.argv[2];
    fs.writeFileSync(out + '.tmp', JSON.stringify({ pid: process.pid, digest, arg: process.argv[1] }));
    fs.renameSync(out + '.tmp', out);
    setTimeout(() => {}, 20_000);
  `.replaceAll("\n", " ");
  const arg = "交接 O'Brien";
  // Keep the launcher's working directory outside the disposable output folder.
  const pid = await startOutsideJob([process.execPath, "-e", child, arg, result], tmpdir(), {
    SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, CAM_TEST_PAYLOAD: sample,
  });
  assert.ok(pid, "did not start via WMI");
  t.after(() => { try { process.kill(pid); } catch { /* exited */ } });
  for (let n = 0; n < 100 && !existsSync(result); n++) await delay(50);
  assert.deepEqual(JSON.parse(readFileSync(result, "utf8")), { pid, digest: createHash("sha256").update(sample).digest("hex"), arg });
  const children = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    `$ErrorActionPreference='Stop'; Get-CimInstance Win32_Process -Filter 'ParentProcessId=${pid}' | ForEach-Object { $_.Name }`],
    { windowsHide: true, encoding: "utf8", timeout: 10_000 });
  assert.doesNotMatch(children, /conhost\.exe/i);
});
