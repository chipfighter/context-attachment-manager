// node spike/src/claude-fetch-probe.ts [--auto]
// Exercise the real Claude CLI and MCP service with local, synthetic Messages responses.
// --auto also checks the CLI's reported mode. No remote classifier runs in this fixture.
// The observer in the temporary plugin records the input seen after tool.call, before execution.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeIdentity } from "../../plugin/src/adapters/claude/engine.ts";
import { isEntryPoint } from "../../plugin/src/core/entry.ts";
import { Session } from "./claude-session.ts";
import { fixture, startFixture } from "./handoff-claude-probe.ts";
import { testImages } from "./testkit.ts";

const { tool, key, text, blocks, sendMessage, transcript } = fixture;
type Json = Record<string, any>;

function observe(plugin: string, url: string) {
  const file = join(plugin, "hooks", "register.js");
  const code = readFileSync(file, "utf8");
  const pre = "on('classic.PreToolUse', { tool: FETCH_TOOL }, async ($, e, next) => {";
  assert(code.includes(pre), "expected CAM's PreToolUse hook");
  writeFileSync(file, code.replace(pre, `${pre}
    await $.http.fetch(${JSON.stringify(url + "/observed")}, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ session: await $.session.id(), input: e })
    })`));
}

export async function probe(mode: "dontAsk" | "auto") {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "cam-fetch-")));
  const images = [testImages.redSquare(), testImages.blueCircle()].map(buf => buf.toString("base64"));
  const calls = images.map(() => "toolu_" + randomUUID());
  const input = { ids: ["IMG-001"] };
  const observed: Json[] = [];
  const sessions: string[] = [];
  const counters = [0, 0];
  let error: unknown;
  const mock = createServer(async (req, res) => {
    if (req.method !== "POST" || (req.url !== "/observed" &&
        (req.url?.split("?")[0] !== "/v1/messages" || req.headers["x-api-key"] !== key))) {
      res.writeHead(403).end();
      return;
    }
    try {
      const parts = [];
      for await (const chunk of req) parts.push(chunk);
      const body = JSON.parse(Buffer.concat(parts).toString("utf8"));
      assert.equal(req.socket.localAddress, "127.0.0.1");
      if (req.url === "/observed") {
        observed.push(body);
        res.writeHead(200).end("{}");
        return;
      }
      const { sessionId, agentId } = claudeIdentity(req.headers);
      assert(sessionId && !agentId);
      const meta = JSON.parse(body.metadata.user_id);
      assert.equal(meta.session_id, sessionId);
      assert(!meta.account_uuid);
      assert.deepEqual(body.tools.map((t: Json) => t.name), [tool]);
      if (!sessions.includes(sessionId)) sessions.push(sessionId);
      const i = sessions.indexOf(sessionId);
      assert(i < 2);
      const phase = counters[i]++;
      const list = body.messages.flatMap((m: Json) => blocks(m.content));
      if (phase === 0) {
        assert.ok(list.some((b: Json) => b.type === "image" && b.source.data === images[i]));
        sendMessage(res, body, text("OK"));
      } else if (phase === 1) {
        sendMessage(res, body, { type: "tool_use", name: tool, id: calls[i], input });
      } else {
        assert.equal(phase, 2);
        assert.deepEqual(list.find((b: Json) => b.type === "tool_use" && b.id === calls[i])?.input, input);
        const result = list.find((b: Json) => b.type === "tool_result" && b.tool_use_id === calls[i]);
        assert(result && !result.is_error, "Claude refused the fetch or the MCP call failed");
        const fetched = blocks(result.content).filter(b => b.type === "image");
        assert.equal(fetched.length, 1);
        assert.ok(fetched[0].source.data === images[i], "wrong image in model request");
        sendMessage(res, body, text("OK"));
      }
    } catch (err) {
      error ??= err;
      res.writeHead(400).end("{}");
    }
  });
  let engine, cli;
  try {
    const started = await startFixture(home, mock, "en");
    engine = started.engine;
    const { env, cwd, plugin } = started;
    observe(plugin, env.ANTHROPIC_BASE_URL!);
    cli = new Session(["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
      "--model", "sonnet", "--effort", "low", "--tools", "", "--no-chrome", "--permission-mode", mode,
      "--permission-prompts", "none", "--system-prompt", "Local fixture.", "--plugin-dir", plugin],
      env, cwd, join(home, "events.jsonl"));
    const send = async (content: Json[]) => {
      const { result } = await cli!.send(content, 45000);
      if (error) throw error;
      assert.equal(result?.subtype, "success", `Claude did not accept the local ${mode} session`);
      assert(!result.is_error && !result.permission_denials?.length);
      return result.session_id;
    };
    let next;
    for (const [i, data] of images.entries()) {
      if (i === 1) {
        next = await send([text("/clear")]);
        assert(next && next !== sessions[0]);
      }
      const id = await send([text("Here is the new draft."), { type: "image", source: { type: "base64", media_type: "image/png", data } }]);
      assert.equal(id, sessions[i]);
      if (next) assert.equal(id, next);
      assert.equal(await send([text("Reopen my first image.")]), id);
      const rows = transcript(home, id).flatMap(row => blocks(row.message.content));
      assert.deepEqual(rows.find(b => b.type === "tool_use" && b.id === calls[i])?.input, input);
      const result = rows.find(b => b.type === "tool_result" && b.tool_use_id === calls[i]);
      assert(result && !result.is_error);
      assert.ok(blocks(result.content).some(b => b.type === "image" && b.source.data === data), "wrong image in Claude transcript");
    }
    assert.deepEqual(counters, [3, 3]);
    const reportedModes = [...new Set(cli.events.filter(event => event.type === "system" && event.subtype === "init")
      .map(event => event.permissionMode))];
    assert.deepEqual(reportedModes, [mode], "CLI did not use the requested permission mode");
    assert.deepEqual(observed, calls.map((id, i) => ({
      session: sessions[i], input: { tool, tool_use_id: id, ...input },
    })), "the input changed between tool.call and PreToolUse");
    return { version: transcript(home, sessions[0])[0].version, mode, sessions: sessions.length, checked: observed.length };
  } finally {
    await cli?.close();
    if (engine && engine.exitCode === null) {
      const closed = once(engine, "close");
      engine.kill();
      await closed;
    }
    mock.close();
    mock.closeAllConnections();
    rmSync(home, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  }
}

if (isEntryPoint(import.meta.url)) console.log(await probe(process.argv.includes("--auto") ? "auto" : "dontAsk"));
