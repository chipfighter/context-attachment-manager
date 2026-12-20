// Run: node spike/transport/v20-declarations-host.ts [--transitions]
// Real app-server, synthetic short turns. No model, account, installation or remote peer.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { findCodexCli } from "../../plugin/src/adapters/codex/codexcli.ts";
import type { AppServer } from "../src/appserver.ts";
import { systemEnv } from "./v20-replay-host.ts";

type Json = Record<string, any>;
const names = ["cam_view_image", "cam_read_log"];
const modes = ["native", "directMcp", "bridge", "imageOnly", "mcp", "dynamic"];
const service = "codex_attachment_manager";
const line = "- mcp__" + service + "\n";
const size = (data: unknown) => Buffer.byteLength(JSON.stringify(data));
const hash = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");

export async function trial(mode: string, home: string, data: string) {
  assert(modes.includes(mode));
  const mcp = mode === "mcp" || mode === "imageOnly" || mode === "directMcp";
  const key = "mcp_servers." + service + ".";
  const server = join(import.meta.dirname, "../../plugin/src/plugin-server.ts");
  const config = mcp ? [
    key + "command=" + JSON.stringify(process.execPath),
    key + "cwd=" + JSON.stringify(process.cwd()),
    key + "args=" + JSON.stringify([server]),
    key + 'default_tools_approval_mode="approve"',
    key + 'env={CAM_AUTO_UPDATE="0",CAM_NO_ENGINE="1",CODEX_HOME=' + JSON.stringify(home) +
      ",CAM_DATA_DIR=" + JSON.stringify(data) + "}",
    ...(mode === "imageOnly" ? [key + 'enabled_tools=["cam_view_image"]'] : []),
  ] : [];
  const tools: Json[] = [];
  if (mode === "dynamic") {
    const { toolsFor } = await import("../../plugin/src/mcp-codex.ts");
    for (const { name, description, inputSchema } of toolsFor("en"))
      if (names.includes(name)) tools.push({ type: "function", name, description, inputSchema });
  }

  // Probe discovery only after all measured requests. Neither name nor argument appears
  // in the user's short prompts. Nonexistent references must yield no data.
  function probe(step: number) {
    const input = [
      'const result = [];',
      'for (const [name,args] of [["cam_view_image",{ids:["IMG-999"]}],["cam_read_log",{id:"LOG-00000000000000000000000000000000",start:1,count:1}]]) {',
      '  const full = "mcp__codex_attachment_manager__" + name;',
      '  if (!ALL_TOOLS.some(t => t.name === full)) { result.push("absent"); continue; }',
      '  const r = await tools[full](args);',
      '  result.push(r.isError && r.content.every(p => p.type === "text") ? "refused" : "unexpected");',
      '}',
      'text("CHECK=" + result.join(","));',
    ].join("\n");
    return { type: "custom_tool_call", namespace: "functions", name: "exec", input,
      call_id: "call_" + step, id: "ctc_" + step, status: "completed" };
  }
  function inspect(req: Json) {
    const input: Json[] = req.input;
    const declarations = [...(req.tools ?? []), ...input.filter(i => i.type === "additional_tools").flatMap(i => i.tools)];
    const blocks = input.filter(i => i.type === "message" && i.role === "developer").flatMap(i => i.content)
      .filter(p => p.type === "input_text" && p.text.startsWith("<tools>\n")).map(p => p.text);
    const notice = blocks.join("\n"), stripped = notice.replace(line, "");
    const output = input.find(i => i.type === "custom_tool_call_output")?.output;
    const check = Array.isArray(output) ? output.find(p => p.text?.startsWith("CHECK="))?.text : undefined;
    const settings = input.filter(i => i.type === "configuration_update");
    return {
      declarationBytes: declarations.length ? size(declarations) : 0, digest: hash(declarations), root: req.tools?.length ?? 0,
      noticeBytes: size(notice) - 2, namespaceBytes: size(notice) - size(stripped), rest: hash(stripped),
      settingsBytes: settings.reduce((sum, item) => sum + size(item) + 1, 0),
      names: names.filter(name => JSON.stringify(req).includes(name)), check,
    };
  }
  async function list(app: AppServer, threadId: string) {
    if (!mcp) return {};
    const status = await app.request("mcpServerStatus/list", { threadId }, 10000);
    const server = status.data.find((s: Json) => s.name === service);
    const local = names.map(name => server?.tools?.[name]).filter(Boolean);
    return { count: local.length, schemas: local.map(t => size(t.inputSchema)), definitions: local.map(t => size(t)) };
  }
  return { config, tools, probe, inspect, list, transition: process.env.CAM_FIXTURE_TRANSITION };
}

function launch(cli: string, mode: string, transition = "") {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-v20-declarations-"));
  const child = spawnSync(process.execPath, [join(import.meta.dirname, "issue33-ws-host.ts"),
    mode === "native" || mode === "directMcp" ? "--replay-native" : "--replay-managed"], {
    cwd: tmp.path, env: { ...systemEnv(), CAM_FIXTURE_CLI: cli, CAM_FIXTURE_ROOT: tmp.path,
      CAM_FIXTURE_ENFORCE: "1", CAM_FIXTURE_DECLARATIONS: mode, CAM_FIXTURE_TRANSITION: transition,
      HOME: tmp.path, USERPROFILE: tmp.path, TMPDIR: tmp.path, TEMP: tmp.path, TMP: tmp.path },
    windowsHide: true, encoding: "utf8", timeout: 90000,
  });
  if (child.error) throw child.error;
  if (child.status !== 0) {
    console.error(child.stdout, child.stderr);
    throw Error(mode + " declaration probe failed");
  }
  const events: Json[] = child.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  const proxy = events.find(e => e.event === "proxy");
  assert(proxy && proxy.noAuth + proxy.dummyAuth > 0);
  return events;
}

function run(cli: string, mode: string) {
  const events = launch(cli, mode);
  const done = events.filter(e => e.event === "completed");
  assert.equal(done.length, 4);
  assert(done.every(e => e.status === "completed" && !e.errors && !e.retries));
  const requests = events.filter(e => e.step && e.generate !== false);
  const [first, next, full, , result] = requests;
  const reasons = events.filter(e => e.reason).map(e => e.reason);
  if (reasons.length) console.error(mode, reasons);
  assert.equal(requests.length, 5);
  assert(first.wire.startsWith("ws") && next.wire.startsWith("ws") && full.wire === "http");
  const incremental = first.wire === next.wire && next.prev === "resp_" + first.step;
  const closed = events.slice(0, events.indexOf(next))
    .some(e => e.event === "peer-close" && e.wire === first.wire && e.code === 1000);
  const listed = events.find(e => e.event === "listed");
  const found = mode === "imageOnly" ? 1 : mode === "mcp" || mode === "directMcp" ? 2 : 0;
  assert.equal(listed?.count ?? 0, found, mode + " MCP tool list");
  const check = names.map((_, i) => i < found ? "refused" : "absent");
  assert.equal(result.declarations.check, "CHECK=" + check.join(","), mode + " MCP calls");
  return { version: events[0].version, mode, first, next, full, incremental, closed, listed, check };
}

function transition(cli: string, mode: "image" | "tools") {
  const events = launch(cli, "mcp", mode);
  const done = events.filter(e => e.event === "completed");
  const requests = events.filter(e => e.step && e.generate !== false);
  const [first, next, third, result] = requests;
  const report = {
    mode, version: events[0].version,
    requests: requests.map(({ wire, prev, bytes, images, declarations }) => ({ wire, prev, bytes, images, check: declarations.check })),
    reasons: events.filter(e => e.reason).map(e => e.reason),
    turns: done.map(({ status, retries, errors }) => ({ status, retries, errors })),
  };
  console.log(JSON.stringify(report));
  assert.equal(done.length, 3);
  assert(done.every(e => e.status === "completed" && !e.errors && !e.retries));
  assert(first.wire === next.wire && next.prev === "resp_" + first.step);
  if (mode === "image") {
    assert.equal(requests.length, 3);
    assert(third.wire === "http" && !third.prev);
    assert.deepEqual(third.images, [1]);
  } else {
    assert.equal(requests.length, 4);
    assert(third.wire === first.wire && third.prev === "resp_" + next.step);
    assert(result.wire === first.wire && result.prev === "resp_" + third.step);
    assert.equal(result.declarations.check, "CHECK=refused,refused");
  }
}

if (import.meta.main) {
  const transitions = process.argv[2] === "--transitions";
  if (process.argv.length !== (transitions ? 3 : 2)) throw Error("Use --transitions or no arguments");
  const cli = findCodexCli();
  if (!cli || !isAbsolute(cli) || /\.cmd$/i.test(cli)) throw Error("An installed Codex binary is required");
  if (transitions) {
    transition(cli, "tools");
    transition(cli, "image");
  } else compare(cli);
}

function compare(cli: string) {
  const rows = modes.map(mode => run(cli, mode));
  const baseline = rows[0].first.declarations;
  const summary = rows.map(({ mode, version, first, next, full, incremental, closed, listed, check }) => {
    assert(version && version === rows[0].version);
    for (const { declarations: d } of [first, ...(incremental ? [] : [next]), full]) {
      assert.equal(d.rest, baseline.rest);
      assert.equal(d.digest, first.declarations.digest);
      assert.equal(d.namespaceBytes > 0, !!listed?.count, mode + " deferred namespace missing or unexpected");
      if (mode !== "dynamic") assert.equal(d.digest, baseline.digest);
      assert.deepEqual(d.names, mode === "dynamic" ? names : []);
    }
    if (incremental) {
      assert.equal(next.declarations.declarationBytes + next.declarations.noticeBytes, 0);
      assert.deepEqual(next.declarations.names, []);
    }
    const d = first.declarations;
    return { mode, wsBytes: [first.bytes, next.bytes], frameBytes: [first.encoded, next.encoded], httpBytes: full.bytes,
      prewarmed: !!first.prev, settingsBytes: d.settingsBytes, incremental, closedBeforeNext: closed,
      declarationBytes: d.declarationBytes, noticeBytes: d.noticeBytes,
      extra: d.declarationBytes - baseline.declarationBytes + d.namespaceBytes,
      explicit: d.names, localSchemas: listed?.schemas, localDefinitions: listed?.definitions, check };
  });
  console.log(JSON.stringify({ version: rows[0].version, names, summary }, null, 2));
}
