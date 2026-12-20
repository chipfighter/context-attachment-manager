// Offline app-server protocol check. No caller-supplied URLs, credentials
// or CLI arguments. Run with node spike/transport/v20-replay-host.ts [--enforce | --unknown]
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { isAbsolute, join } from "node:path";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import type { IncomingMessage } from "node:http";
import { findCodexCli } from "../../plugin/src/adapters/codex/codexcli.ts";

type Json = Record<string, any>;
export const replayLimit = 1024 ** 2;
export const toolCount = 11;
export const textStep = (n: number) => n === 5 || n === 8;
export const fixtureTool = (n: number) => textStep(n) ? "inspect_layout" : "capture_screen";
export const layout = (n: number) => Array.from({ length: 180 }, (_, i) =>
  JSON.stringify({ page: n, label: "检查行 " + i, position: 25 * i - n * 12, visible: i % 8 === 0 })).join("\n");
export function loopbackRequest(req: IncomingMessage) {
  return req.socket.remoteAddress === "127.0.0.1" && req.socket.localAddress === "127.0.0.1" &&
    req.headers.host === "127.0.0.1:" + req.socket.localPort && !req.headers.origin &&
    (req.url === "/backend-api/codex/responses" || req.url === "/responses");
}

// Never inherit account, host, package manager, proxy or Node settings.
export function systemEnv() {
  return Object.fromEntries(Object.entries(process.env)
    .filter(([name]) => /^(path|pathext|systemroot|windir|comspec|systemdrive|lang)$/i.test(name)));
}

function arm(name: "native" | "managed", cli: string, mode: "observe" | "enforce" | "unknown") {
  const enforce = mode !== "observe", unknownLimit = mode === "unknown";
  using temp = mkdtempDisposableSync(join(tmpdir(), "cam-v20-loopback-"));
  const child = spawnSync(process.execPath, [join(import.meta.dirname, "issue33-ws-host.ts"), "--replay-" + name], {
    cwd: temp.path, env: { ...systemEnv(), CAM_FIXTURE_CLI: cli, CAM_FIXTURE_ROOT: temp.path,
      CAM_FIXTURE_ENFORCE: enforce ? "1" : "0", CAM_FIXTURE_UNKNOWN: unknownLimit ? "1" : "0",
      TMPDIR: temp.path, TEMP: temp.path, TMP: temp.path,
      HOME: temp.path, USERPROFILE: temp.path },
    windowsHide: true, encoding: "utf8", timeout: 110_000,
  });
  if (child.error) throw child.error;
  if (child.status !== 0) {
    console.error(child.stdout, child.stderr);
    throw Error(name + " app-server fixture failed");
  }
  const events: Json[] = child.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  const requests = events.filter(e => e.phase === "replay" && e.step && e.generate !== false);
  const done = events.find(e => e.phase === "replay" && e.event === "completed");
  const nextTurn = events.filter(e => e.phase === "text-followup");
  const follow = nextTurn.find(e => e.event === "completed");
  const followRequests = nextTurn.filter(e => e.step && e.generate !== false);
  const isolation = events.find(e => e.event === "proxy");
  if (enforce) assert(isolation && isolation.noAuth + isolation.dummyAuth > 0);
  const executions = events.filter(e => e.event === "tool").map(e => e.sequence);
  const expected = Array.from({ length: toolCount }, (_, i) => i + 1);
  assert(done);
  const interrupted = enforce && (name === "native" || done.status === "failed");
  if (interrupted) {
    assert.equal(done.status, "failed");
    assert(requests.some(e => e.denied === 1009) && requests.some(e => e.denied === 413) && done.reported413);
  } else assert.equal(done.status, "completed");
  if (enforce && !interrupted) {
    assert.equal(follow?.status, "completed");
    assert.equal(followRequests.length, 1);
    const [r] = followRequests;
    assert(r.outputs === toolCount && r.orderValid && r.logsValid && !r.images.length && !r.denied);
  }
  assert.deepEqual(executions, interrupted ? expected.slice(0, unknownLimit ? executions.length : 4) : expected,
    "duplicate or missing dynamic tool execution");
  const losses = events.filter(e => e.event === "injected").map(e => e.sequence);
  assert.deepEqual(losses, interrupted || unknownLimit ? [4] : [4, 6, 8]);
  const retries = requests.flatMap((r, i) => {
    if (!r.dropped && !r.denied) return [];
    const next = requests[i + 1];
    if (!next && r.denied) return [];
    assert(next && !next.delta && !next.prev && next.executed === r.executed);
    if (r.dropped) assert(r.delta && next.wire !== r.wire);
    return [{ after: r.executed, from: r.wire, to: next.wire, ms: next.atMs - r.atMs }];
  });
  if (!interrupted && !unknownLimit) assert.deepEqual(retries.map(r => r.to.startsWith("ws") ? "ws" : r.to), ["ws", "ws", "http"]);
  const accepted = requests.filter(e => !e.dropped && !e.denied);
  assert.deepEqual(accepted.map(e => e.executed), [0, ...executions.slice(0, interrupted ? -1 : undefined)]);
  const retired = new Set<number>();
  for (const r of requests) {
    assert(Number.isSafeInteger(r.encoded) && r.encoded > 0 && r.orderValid && r.logsValid);
    assert.equal(!!r.denied, enforce && r.bytes > replayLimit);
    assert(r.images.every((n: number) => n > 0 && !retired.has(n)), "image substitution or resurrection");
    assert.deepEqual(r.images, [...new Set<number>(r.images)].sort((a, b) => a - b));
    if (!r.executed) continue;
    const images = expected.slice(0, r.executed).filter(n => !textStep(n)).length;
    if (!r.delta) {
      assert.equal(r.outputs, r.executed);
      assert(r.images.includes(images));
      if (!r.denied) for (let n = 1; n <= images; n++) if (!r.images.includes(n)) retired.add(n);
      if (name === "native") assert.equal(r.images.length, images);
    } else assert.deepEqual(r.images, textStep(r.executed) ? [] : [images]);
  }
  const firstOver = requests.find(e => e.bytes > replayLimit);
  const http = requests.filter(r => r.wire === "http");
  const upgradesRefused = events.filter(e => e.phase === "replay" && e.status === 426).length;
  assert(events[0].version);
  const pressure = events.filter(e => e.event === "pressure");
  const confirmed = events.filter(e => e.event === "confirmed");
  if (unknownLimit) {
    assert.equal(events[0].httpBudget, 32 * 1024 ** 2);
    assert.equal(firstOver?.denied, 1009);
    assert(pressure.length && !upgradesRefused);
    const allHttp = [...http, ...followRequests.filter(r => r.wire === "http")];
    assert.deepEqual(pressure.map(e => [e.requestStep, e.bytes]),
      allHttp.filter(r => r.denied === 413).map(r => [r.step, r.bytes]));
    assert.equal(new Set(confirmed.map(e => e.requestStep)).size, confirmed.length);
    for (const e of confirmed) assert(allHttp.some(r => !r.denied && r.step === e.requestStep && r.bytes === e.bytes));
    const firstRetry = http.findIndex(r => !r.denied);
    if (firstRetry >= 0) {
      assert(firstRetry > 0 && http[firstRetry].executed === http[0].executed);
      assert(confirmed.some(e => e.requestStep === http[firstRetry].step));
    }
  } else if (!interrupted) {
    assert(http.length === 4 && upgradesRefused === 1);
    if (name === "managed") assert(accepted.filter(r => r.executed >= 4 && !r.delta).every(r => r.images.length === 3));
  }
  return { version: events[0].version, name, executions, status: done.status, turnMs: done.ms, retries, retriesReported: done.retries,
    errorsReported: done.errors, losses, upgradesRefused, reported413: done.reported413,
    ...(unknownLimit ? { httpBudget: events[0].httpBudget,
      pressure: pressure.map(e => e.bytes), confirmed: confirmed.map(e => e.bytes) } : {}),
    httpRequests: http.length, httpTransitions: requests.filter((r, i) => r.wire === "http" && requests[i-1]?.wire !== "http").length,
    ...(enforce ? { blockedConnections: isolation?.blockedConnections, dummyAuth: isolation?.dummyAuth, noAuth: isolation?.noAuth,
      acceptedToolResults: accepted.length - 1, followup: follow ? { status: follow.status,
      errors: follow.errors, reported413: follow.reported413, requests: followRequests
        .map(({ wire, denied, encoded, bytes, outputs, images }) => ({ wire, denied, encoded, bytes, outputs, images })) } : null } : {}),
    overLimitAt: firstOver?.executed ?? null, totalEncoded: requests.reduce((n, r) => n + r.encoded, 0),
    requests: requests.map(({ step, wire, executed, delta, dropped, denied, bytes, encoded, images, outputs }) =>
      ({ step, wire, executed, delta, dropped, denied, bytes, encoded, images, outputs })) };
}

if (import.meta.main) {
  const flag = process.argv[2];
  if (process.argv.length > 3 || (flag !== undefined && flag !== "--enforce" && flag !== "--unknown"))
    throw Error("Use either --enforce or --unknown");
  const cli = findCodexCli();
  if (!cli || !isAbsolute(cli) || /\.cmd$/i.test(cli)) throw Error("An installed Codex binary is required");
  if (flag === "--unknown") {
    const managed = arm("managed", cli, "unknown");
    console.log(JSON.stringify({ replayLimit, enforce: true, unknownLimit: true, managed }, null, 2));
    assert.equal(managed.status, "completed");
  } else {
    const mode = flag === "--enforce" ? "enforce" : "observe";
    const native = arm("native", cli, mode), managed = arm("managed", cli, mode);
    console.log(JSON.stringify({ replayLimit, ...(flag ? { enforce: true } : {}), native, managed }, null, 2));
    assert.equal(native.version, managed.version);
    assert(native.overLimitAt !== null);
    assert.equal(managed.overLimitAt, null);
  }
}
