// Run: node spike/transport/v20-log-host.ts [--unknown] [--mcp [--slow]]
// Isolated real app-server, scripted Responses peer. No model, credentials, or caller-supplied URLs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { findCodexCli } from "../../plugin/src/adapters/codex/codexcli.ts";
import { replayLimit, systemEnv } from "./v20-replay-host.ts";

type Json = Record<string, any>;
const logCount = 25;
const read = "cam_read_log";
const server = join(import.meta.dirname, "../../plugin/src/plugin-server.ts");
const namespace = "mcp__codex_attachment_manager";
// In --mcp mode this file also runs as a Node preload for the actual plugin server.
// Observe the isolated stdio stream without altering any request or response.
if (process.argv[1] === server && process.env.CAM_FIXTURE_PROBE === "1") {
  if(process.env.CAM_FIXTURE_SLOW==="1")await new Promise(resolve=>setTimeout(resolve,1750));
  createInterface({ input: process.stdin, crlfDelay: Infinity }).on("line", line => {
    const { method, params } = JSON.parse(line);
    if (method !== "tools/call") return;
    const m = params._meta ?? {}, turn = m["x-codex-turn-metadata"] ?? {};
    appendFileSync(join(process.env.CAM_DATA_DIR!, "probe.jsonl"), JSON.stringify({
      name: params.name, keys: Object.keys(m), threadIds: [m.threadId, m.sessionId, turn.thread_id, turn.session_id],
      turn: turn.turn_id, call: !!m.callId, item: !!m.itemId, threadEnv: !!process.env.CODEX_THREAD_ID,
    }) + "\n");
  });
  process.stdin.pause();
}

const range = { start: 175, count: 3 };
const lines = 352;
const line = (batch: number, n: number) =>
  `run ${batch} test ${n} path/to/test-case-${n}.ts ............ ok elapsed=${n + 1}ms`.padEnd(127, ".");
// Codex itself clips the first result on the wire. The rest fit individually
// but exceed 1 MiB together after the connection drops at the last one.
const logs = Array.from({ length: logCount }, (_, i) =>
  Array.from({ length: i ? lines : 1024 }, (_, j) => line(i + 1, j + 1)).join("\n"));
const excerpt = (batch: number) => Array.from({ length: range.count }, (_, i) => line(batch, range.start + i) + "\n").join("");

export async function logTrial(managed: boolean, sessionsDir: string, dir: string) {
  // Import only inside the isolated child after CODEX_HOME and CAM_DATA_DIR are pinned.
  const { selectionDirOf } = await import("../../plugin/src/core/paths.ts");
  const { readVerifiedThreadHistory } = await import("../../plugin/src/adapters/codex/thread-index.ts");
  const { toolsFor, callTool } = await import("../../plugin/src/mcp-codex.ts");
  assert.equal(dir, selectionDirOf());
  const mcp = process.env.CAM_FIXTURE_MCP === "1";
  const key = "mcp_servers.codex_attachment_manager.";
  // Direct stdio configuration in the isolated profile only. Do not install, update, or start a proxy.
  const config = mcp ? [
    key + "command=" + JSON.stringify(process.execPath),
    key + "cwd=" + JSON.stringify(process.cwd()),
    key + "args=" + JSON.stringify(["--import", import.meta.url, server]),
    key + 'default_tools_approval_mode="approve"',
    key + 'env={CAM_FIXTURE_PROBE="1",CAM_AUTO_UPDATE="0",CAM_NO_ENGINE="1",CAM_FIXTURE_SLOW="' +
      (process.env.CAM_FIXTURE_SLOW==="1"?"1":"0")+'",CODEX_HOME=' +
      JSON.stringify(dirname(sessionsDir)) + ",CAM_DATA_DIR=" + JSON.stringify(dirname(dir)) + "}",
  ] : [];
  const tools: Json[] = [{ type: "function", name: "run_tests", description: "Run a synthetic test batch",
    inputSchema: { type: "object", properties: { sequence: { type: "integer" } }, required: ["sequence"], additionalProperties: false } }];
  if (managed && !mcp) {
    const tool = toolsFor("en").find(tool => tool.name === read);
    assert(tool, "CAM log tool missing");
    const { name, description, inputSchema } = tool;
    tools.push({ type: "function", name, description, inputSchema });
  }
  const order = new Map<string, number>();
  let clipped = "", chunk = "", id = "", batch = 0;
  let namespaceBlock = "";
  function page() {
    return { id, start: range.start, offset: 0, totalLines: lines,
      text: excerpt(batch), next: { start: range.start + range.count, offset: 0 } };
  }
  function observe(req: Json, outputs: Json[], accepted: boolean) {
    const notices = req.input.filter((i: Json) => i.type === "message" && i.role === "developer");
    const deferred = notices
      .flatMap((i: Json) => i.content).find((p: Json) => p.text?.split("\n").includes("- " + namespace));
    if (deferred && !namespaceBlock) namespaceBlock = deferred.text;
    const declarations = req.input.filter((i: Json) => i.type === "additional_tools").flatMap((i: Json) => i.tools);
    // In Code Mode the dynamic function declarations live inside functions.exec.
    const declared = deferred ? "deferred MCP" : declarations.some((t: Json) => t.name === "functions" && t.tools?.some((f: Json) =>
      f.name === "exec" && f.description?.includes("cam_read_log(args:"))) ? "functions.exec" :
      [...declarations, ...(req.tools ?? [])].some(t => t.name === read) ? "function" : null;
    const omitted: number[] = [];
    let valid = true, retrieved = false;
    for (const { output, call_id } of outputs) {
      const n = order.get(call_id);
      if (!n || (n <= logCount && typeof output !== "string")) { valid = false; continue; }
      if (n === logCount + 1) {
        if (mcp && !chunk && Array.isArray(output)) {
          const result = output.at(-1);
          if (result?.type === "input_text" && result.text === JSON.stringify(page())) chunk = JSON.stringify(output);
        }
        retrieved = !!chunk && (mcp ? JSON.stringify(output) : output) === chunk;
        valid &&= retrieved;
      } else if (n === 1) {
        if (!clipped) clipped = output;
        valid &&= output === clipped && clipped.includes("tokens truncated") &&
          clipped.startsWith(line(1, 1)) && clipped.endsWith(line(1, 1024)) && !clipped.includes(line(1, 512));
      } else if (output !== logs[n - 1]) {
        const ref = output.match(/LOG-[0-9a-f]{32}/)?.[0];
        valid &&= !!ref && n < logCount && !output.includes(excerpt(n));
        omitted.push(n);
        if (accepted && ref && !id) { id = ref; batch = n; }
        if (batch === n && id !== ref) valid = false;
      }
    }
    return { declared, valid, omitted, retrieved, clippedBytes: Buffer.byteLength(clipped) };
  }
  function call(sequence: number, step: number) {
    const call_id = "call_" + step;
    const base = { call_id, status: "completed" };
    if (sequence > logCount) {
      assert(id, "Expected a reference from an accepted replay");
      if (mcp) {
        order.set(call_id, sequence);
        // Only interpolate the validated LOG token and fixed numeric range.
        const input = [
          'const t = ALL_TOOLS.find(t => t.name === "' + namespace + '__cam_read_log");',
          'if (!t) throw Error("CAM log reader missing");',
          'const r = await tools[t.name](' + JSON.stringify({ id, ...range }) + ');',
          'text(r.content[0].text);',
        ].join("\n");
        return { ...base, type: "custom_tool_call", namespace: "functions", name: "exec", id: "ctc_" + step, input };
      }
    }
    return { ...base, type: "function_call", name: sequence <= logCount ? "run_tests" : read, id: "fc_" + step,
      arguments: JSON.stringify(sequence <= logCount ? { sequence } : { id, ...range }) };
  }
  function execute(p: Json, sequence: number, callId: string | undefined, threadId: string) {
    assert.equal(p.tool, sequence <= logCount ? "run_tests" : read);
    assert.deepEqual(p.arguments, sequence <= logCount ? { sequence } : { id, ...range });
    assert(callId && p.callId === callId && !order.has(callId));
    assert(p.threadId === threadId && p.turnId);
    order.set(callId, sequence);
    if (p.tool === read) {
      // Simulate the MCP metadata mapping from the host's dynamic item/tool/call.
      const reply = callTool(p.tool, p.arguments, { threadId, turnId: p.turnId, callId,
        "x-codex-turn-metadata": { thread_id: threadId, turn_id: p.turnId } }, sessionsDir);
      assert(!reply.isError && reply.content.length === 1 && reply.content[0].type === "text");
      chunk = reply.content[0].text;
      assert.deepEqual(JSON.parse(chunk), page());
    }
    return { success: true, contentItems: [{ type: "inputText", text: p.tool === read ? chunk : logs[sequence - 1] }] };
  }
  function originals(threadId: string) {
    const history = readVerifiedThreadHistory(sessionsDir, threadId);
    const results = history.filter(r => r.type === "response_item" &&
      (r.payload.type === "function_call_output" || r.payload.type === "custom_tool_call_output"));
    const exact = results.length === order.size && results.every(({ payload }, i) =>
      order.get(payload.call_id) === i + 1 && (i < logCount ? payload.output === logs[i] :
        (mcp ? JSON.stringify(payload.output) : payload.output) === chunk));
    if (!mcp) return { exact };
    const file = join(dirname(dir), "probe.jsonl");
    const seen = existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map(s => JSON.parse(s)) : [];
    const turn = history.find(r => r.type === "event_msg" && r.payload.type === "task_started")?.payload.turn_id;
    const matched = !!namespaceBlock && history.some(({ payload }) => payload.role === "developer" &&
      payload.internal_chat_message_metadata_passthrough?.turn_id === turn &&
      payload.content?.some((p: Json) => p.type === "input_text" && p.text === namespaceBlock));
    const bound = !!turn && seen.length === 1 && seen[0].name === read && seen[0].turn === turn && seen[0].call &&
      seen[0].item && seen[0].threadIds.every((value: string) => value === threadId);
    return { exact, mcp: { calls: seen.length, matched, bound, keys: seen[0]?.keys, threadEnv: seen[0]?.threadEnv } };
  }
  return { logCount, tools, observe, call, execute, originals, config, mcp };
}

function arm(name: "native" | "managed", cli: string, unknown = false, mcp = false, slow=false) {
  using temp = mkdtempDisposableSync(join(tmpdir(), "cam-v20-log-"));
  const child = spawnSync(process.execPath, [join(import.meta.dirname, "issue33-ws-host.ts"), "--replay-" + name], {
    cwd: temp.path, env: { ...systemEnv(), CAM_FIXTURE_CLI: cli, CAM_FIXTURE_ROOT: temp.path,
      CAM_FIXTURE_ENFORCE: "1", CAM_FIXTURE_LOGS: "1", CAM_FIXTURE_UNKNOWN: unknown ? "1" : "0",
      CAM_FIXTURE_MCP: mcp ? "1" : "0", CAM_FIXTURE_SLOW:slow?"1":"0",
      TMPDIR: temp.path, TEMP: temp.path, TMP: temp.path, HOME: temp.path, USERPROFILE: temp.path },
    windowsHide: true, encoding: "utf8", timeout: 110_000,
  });
  if (child.error) throw child.error;
  if (child.status !== 0) {
    console.error(child.stdout, child.stderr);
    throw Error(name + " app-server fixture failed");
  }
  const events: Json[] = child.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  const requests = events.filter(e => e.step && e.generate !== false);
  const executed = events.filter(e => e.event === "tool");
  const done = events.find(e => e.phase === "replay" && e.event === "completed");
  const proxy = events.find(e => e.event === "proxy");
  const managed = name === "managed";
  assert(events[0].version && proxy && proxy.noAuth + proxy.dummyAuth > 0);
  const originals = events.find(e => e.event === "originals");
  assert(done && originals?.exact, "app-server did not preserve the original results");
  if (mcp) {
    assert(originals.mcp.matched, "Missing MCP namespace on the wire or in the recorded turn");
    assert(originals.mcp.bound, "Expected one read from the same MCP thread and turn. " +
      JSON.stringify({calls:originals.mcp.calls,status:done.status,executed:executed.length,
        frames:requests.slice(-8).map(r=>[r.executed,r.bytes,r.denied,r.logs?.omitted?.length])}));
  }
  assert.deepEqual(executed.map(e => e.name), [...Array(logCount).fill("run_tests"), ...(managed && !mcp ? [read] : [])]);
  assert.deepEqual(events.filter(e => e.event === "injected").map(e => e.sequence), [logCount]);
  const late=mcp&&!requests[0].logs.declared;
  if(slow)assert(late,"The slow fixture must start before the deferred MCP appears");
  if(!late)assert.equal(!!requests[0].logs.declared, managed);
  const deltas = requests.filter(e => e.delta && e.executed <= logCount);
  assert.deepEqual(deltas.map(e => e.executed), logs.map((_, i) => i + 1));
  assert(deltas.every(e => !e.logs.omitted.length));
  for (const r of requests) {
    assert(r.orderValid && r.logs.valid && r.outputs === (r.delta ? 1 : r.executed), "tool output changed or missing");
    assert.equal(!!r.denied, r.bytes > replayLimit);
  }
  const full = requests.filter(r => r.executed === logCount && !r.delta);
  if(late)assert(deltas.some(e=>e.logs.declared==="deferred MCP"));
  assert(full.every(r => r.logs.declared === (late?"deferred MCP":requests[0].logs.declared)));
  const refused = full.filter(r => r.denied);
  if (!managed || unknown) {
    assert(refused.some(r => r.denied === 1009) && refused.some(r => r.denied === 413));
    if (unknown) {
      assert.equal(events[0].httpBudget, 32 * 1024 ** 2);
      assert.deepEqual(events.filter(e => e.event === "pressure").map(e => e.requestStep),
        refused.filter(e => e.denied === 413).map(e => e.step));
    }
  } else assert.equal(refused.length, 0);
  const replay = full.find(r => !r.denied);
  const follow = requests.filter(r => r.phase === "text-followup");
  if (managed) {
    assert.equal(done.status, "completed");
    assert(replay?.logs.omitted.length && replay.logs.declared);
    assert(requests.some(r => r.phase === "replay" && !r.denied && r.logs.retrieved));
    assert(events.some(e => e.phase === "text-followup" && e.event === "completed" && e.status === "completed"));
    assert.equal(follow.length, 1);
    assert(follow[0].wire === "http" && !follow[0].denied && follow[0].logs.retrieved);
    assert.equal(follow[0].logs.declared, replay.logs.declared);
    assert(replay.logs.omitted.every((n: number) => follow[0].logs.omitted.includes(n)));
  } else {
    assert(done.status === "failed" && done.reported413 && !replay);
    assert(requests.every(r => !r.logs.omitted.length));
  }
  return { version: events[0].version, status: done.status, retries: done.retries, declared: requests[0].logs.declared,
    tests: logCount, late, reads: mcp ? originals.mcp.calls : executed.length - logCount, originalsExact: true, blockedConnections: proxy.blockedConnections,
    firstLogBytes: Buffer.byteLength(logs[0]), firstLogWireBytes: deltas[0].logs.clippedBytes,
    refusals: refused.map(({ denied, bytes }) => ({ denied, bytes })),
    ...(replay ? { replay: { wire: replay.wire, bytes: replay.bytes, omitted: replay.logs.omitted, declared: replay.logs.declared },
      mcpMetadata: mcp ? originals.mcp : "mapped from app-server item/tool/call",
      retrieved: range, followupBytes: follow[0].bytes } : {}) };
}

if (import.meta.main) {
  const flags = process.argv.slice(2);
  const unknown = flags.includes("--unknown"), mcp = flags.includes("--mcp");
  const slow=flags.includes("--slow");
  if (flags.length !== Number(unknown) + Number(mcp)+Number(slow)||(slow&&!mcp))
    throw Error("Use node spike/transport/v20-log-host.ts [--unknown] [--mcp [--slow]]");
  const cli = findCodexCli();
  if (!cli || !isAbsolute(cli) || /\.cmd$/i.test(cli)) throw Error("An installed Codex binary is required");
  const native = unknown || mcp ? undefined : arm("native", cli);
  const managed = arm("managed", cli, unknown, mcp,slow);
  if (native) assert.equal(native.version, managed.version);
  console.log(JSON.stringify({ replayLimit, unknown, native, managed }, null, 2));
}
