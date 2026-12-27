// Opt-in only. The installed launcher runs our temporary source copy for
// this CLI process. Keep the subscriber profile and marketplace untouched.
// Verify auto-recharge is off before running. The quota checks are snapshots.
import assert from "node:assert/strict";
import { once } from "node:events";
import { cpSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { codexHome } from "../../plugin/src/adapters/codex/codexconfig.ts";
import { PLUGIN_ID, SERVER_NAME } from "../../plugin/src/adapters/codex/install.ts";
import { decodeBody, encodeBody, outboundProxy } from "../../plugin/src/core/engine/transport.ts";
import { closeConnections, sendUpstream } from "../../plugin/src/core/engine/upstream.ts";
import { forwardHeaders, routeOf } from "../../plugin/src/proxy.ts";
import { systemEnv } from "../transport/v20-replay-host.ts";
import { AppServer } from "./appserver.ts";
import { actions, base, cli, hash, instructions, model, observer, projectOnly, session, verifyOutput, withIdentity, witnesses, type Json } from "./project-codex-host.ts";
import type { Fixture, verify } from "./project-codex-probe.ts";
import { text } from "./testkit.ts";

const host = "chatgpt.com", endpoint = "/backend-api/codex/responses";
const report = (v: Json) => console.log(JSON.stringify(v));

export async function subscription(app: AppServer) {
  const { account } = await app.request("account/read", { refreshToken: false });
  assert(account?.type === "chatgpt" && ["plus", "pro", "prolite", "promax"].includes(account.planType));
  const limits = await app.request("account/rateLimits/read", {});
  const bucket = limits.rateLimits, c = bucket?.credits;
  assert(limits.ordinaryUsageAllowed === true && c?.hasCredits === false && c.unlimited === false &&
    (c.balance == null || /^0(\.0+)?$/.test(c.balance)), "Requires included usage only");
  const buckets = [bucket, ...Object.values(limits.rateLimitsByLimitId ?? {})
    .filter((v: any) => v?.normalModelSlug === model || v?.limitId === model)] as Json[];
  assert(buckets.every(b => b?.primary && [b.primary, b.secondary].filter(Boolean)
    .every(w => Number.isFinite(w.usedPercent) && w.usedPercent >= 0 && w.usedPercent <= 90) &&
    !b.rateLimitReachedType && !b.spendControlReached), "Insufficient quota");
  return limits.accountId;
}

export async function subscriptionProfile(dir: string, home: string, port: string, url: string, natural = false) {
  const data = join(dir, "engine");
  const launcher = join(dir, "project.cmd"), plugin = join(dir, "plugin");
  cpSync(join(import.meta.dirname, "../../plugin"), plugin, { recursive: true });
  for (const path of [dir, process.execPath, home]) assert(!/[%"!\r\n]/.test(path));
  writeFileSync(launcher, [
    "@echo off", ...(natural ? ["set CAM_PROJECT_NATURAL=1"] : []), 'if /i not "%~nx1"=="plugin-server.ts" exit /b 64',
    'set "CAM_PROJECT_FIXTURE=' + dir + '"', 'set "CAM_ENGINE_PORT=' + port + '"',
    'set "CAM_DATA_DIR=' + data + '"', 'set "CODEX_HOME=' + home + '"', "set CAM_NO_ENGINE=1", "set CAM_AUTO_UPDATE=0",
    '"' + process.execPath + '" --import "' + observer.replaceAll("%", "%%") + '" "' + join(plugin, "src/plugin-server.ts") + '"', "",
  ].join("\r\n"));
  const env = { ...Object.fromEntries(Object.keys(process.env).map(k => [k, undefined])), ...systemEnv(),
    CODEX_HOME: home, CAM_DATA_DIR: data, CAM_NO_ENGINE: "1", CAM_AUTO_UPDATE: "0", CAM_LANG: "en",
    CODEX_MCP_NODE_PATH: launcher, NO_PROXY: "localhost,127.0.0.1" };
  const options = [...base, ...(natural ? [projectOnly] : []),
    'forced_login_method="chatgpt"', 'chatgpt_base_url="https://chatgpt.com"', "features.respect_system_proxy=true",
    "openai_base_url=" + JSON.stringify(url)];
  // Read the CLI's merged registry without starting a thread. A regex on
  // the user TOML misses inherited plugin settings and quoted identifiers.
  const probe = new AppServer(cli!, options.flatMap(s => ["-c", s]), env, join(dir, "app.log"));
  try {
    await probe.initialize({ experimentalApi: true });
    const { config } = await probe.request("config/read", { includeLayers: false });
    for (const kind of ["plugins", "mcp_servers"]) {
      for (const name of Object.keys(config[kind] ?? {})) {
        if (kind === "plugins" && name === PLUGIN_ID) continue;
        assert(/^[\w@-]+$/.test(name));
        options.push(kind + "." + name + ".enabled=false");
      }
    }
  } finally { await probe.stop(3000); }
  return () => new AppServer(cli!, options.flatMap(s => ["-c", s]), env, join(dir, "app.log"));
}

export async function preflight(app: AppServer, url: string) {
  const { config } = await app.request("config/read", { includeLayers: false });
  assert(config.model_provider === "openai" && config.openai_base_url === url && config.forced_login_method === "chatgpt" &&
    config.model === model && config.model_reasoning_effort === "low" && config.service_tier === "default" && config.web_search === "disabled");
  assert(Object.values(config.mcp_servers ?? {}).every((s: any) => s.enabled === false));
  assert(Object.entries(config.plugins ?? {}).every(([k, v]) => k === PLUGIN_ID || (v as Json).enabled === false));
  const { data } = await app.request("model/list", { modelProvider: "openai", includeHidden: false, limit: 100 });
  assert(data.some((m: Json) => m.model === model && m.inputModalities.includes("audio") &&
    m.supportedReasoningEfforts.some((o: Json) => o.reasoningEffort === "low")));
  return subscription(app);
}

type Step = [string, Json];
function trials(f: Fixture) {
  const answer = (s: Fixture["clip"]) => s.count + " " + (s.rising ? "HIGHER" : "LOWER");
  const trial = (steps: Step[], task: string, expected: string, deny = false) => {
    const relay = "for(const p of r.content){if(p.type==='image')image(p);else if(p.type==='audio')audio(p);else text(p.text);}";
    const code = steps.map(([action, args]) => "{const r=await tools.mcp__" + SERVER_NAME +
      "__cam_project_" + action + "(" + JSON.stringify(args) + ");" + relay + "}").join("\n");
    const prompt = "Run exactly this single functions.exec script once. No other calls or output. Then " + task + "\n" + code;
    return { steps, expected, deny, prompt };
  };
  const hear = "the number of beeps and whether the last pitch is higher or lower than the first, e.g. 2 HIGHER";
  return [
    trial([["list", {}]], "reply PENDING if owner approval is required.", "PENDING", true),
    trial([["list", {}], ["decide", { slot: "cover", id: f.image, base: 0 }], ["publish", { file: f.file }]],
      "reply SAVED if the selection and publication succeeded.", "SAVED"),
    trial([["read", { id: f.image }], ["read", { id: f.pdf, page: 2 }], ["read", { id: f.log, firstLine: 2, lastLine: 2 }]],
      "reply only with the central shape's color and shape in uppercase English, four PDF digits, and the log code, separated by spaces.",
      "BLUE CIRCLE " + f.code + " " + f.line),
    trial([["read", { id: f.audio, start: 0, end: 4 }]], "reply only with " + hear + ".", answer(f.clip)),
    trial([["read", { id: f.video, start: 0, end: 4, frames: 2, sound: true }]],
      "reply only with the two frame colors in order in uppercase English, then " + hear + ". Use spaces.",
      f.colors.join(" ").toUpperCase() + " " + answer(f.soundtrack)),
    trial([["read", { id: f.image }]], "reply DENIED if permission is missing.", "DENIED", true),
  ];
}

export async function online(dir: string, f: Fixture, check: typeof verify) {
  assert(cli && process.platform === "win32" && process.argv.length === 3 && process.argv[2] === "--online");
  const home = codexHome(), tests = trials(f);
  const target = { host, port: 443, secure: true, via: outboundProxy(process.env, undefined, host) };
  const usage = { requests: 0, input: 0, output: 0 };
  await withIdentity(dir, home, async (port, identities) => {
    let thread = "", busy = false, stopped = false, active = -1;
    let app: AppServer, account: string | null;
    const forwarded = new Set<string>();
    const peer = createServer({ maxHeaderSize: 256 * 1024 }, async (req, res) => {
      if (stopped || busy || active < 0 || req.method !== "POST" || req.url !== endpoint || req.headers.origin ||
        req.socket.remoteAddress !== "127.0.0.1" || req.headers.host !== "localhost:" + req.socket.localPort) {
        res.writeHead(404).end();
        return;
      }
      busy = true;
      let stage = "scope";
      try {
        const enc = req.headers["content-encoding"], meta = JSON.parse(String(req.headers["x-codex-turn-metadata"]));
        const body = JSON.parse(decodeBody(await buffer(req), enc)!.toString());
        assert(thread && meta.thread_id === thread && meta.turn_id && !meta.parent_thread_id && !meta.forked_from_thread_id);
        assert(body.model === model && body.reasoning?.effort === "low" && body.stream && !body.previous_response_id &&
          (!body.service_tier || body.service_tier === "default"));
        assert(routeOf(endpoint, req.headers)?.host === host && req.headers["chatgpt-account-id"] &&
          /^Bearer (?!sk-)\S+$/.test(req.headers.authorization ?? "") && !req.headers["x-api-key"]);
        const current = req.headers["chatgpt-account-id"];
        assert(typeof current === "string" && (!account || account === current));
        identities.observe({ host: "codex", session: thread, turn: meta.turn_id, account: current }, body);
        stage = "synthetic input";
        const rows = witnesses(dir);
        const input = body.input.filter((item: Json) => item.type !== "message" || item.role === "assistant" ||
          item.content.every((p: Json) => tests.some(t => t.prompt === p.text)));
        assert(input.some((i: Json) => i.role === "user" && i.content.some((p: Json) => p.text === tests[active].prompt)));
        for (const [index, item] of input.entries()) {
          if (item.type !== "custom_tool_call_output") continue;
          const call = input[index - 1];
          assert(call?.name === "exec" && call.call_id === item.call_id);
          verifyOutput(item.output, rows.filter(r => r.item === call.id));
          forwarded.add(call.id);
        }
        const raw = Buffer.from(JSON.stringify({ ...body, input, instructions, client_metadata: undefined, metadata: undefined }));
        assert(!/AGENTS\.md|<skills_instructions>|<environment_context>|\b[a-z]:\\\\|\b[a-z]:\/Users\//i.test(raw.toString()));
        stage = "quota";
        assert(await subscription(app) === account && usage.requests < 13 && usage.input < 150000 && usage.output < 4000);
        const headers = forwardHeaders(req.headers, host), sent = encodeBody(raw, enc);
        headers["x-codex-turn-metadata"] = JSON.stringify({ thread_id: thread, session_id: thread, turn_id: meta.turn_id });
        headers["content-length"] = String(sent.length);
        stage = "upstream";
        usage.requests++;
        const response = await sendUpstream(target, { method: "POST", path: endpoint, headers, body: sent }, AbortSignal.timeout(60000));
        const reply = await buffer(response.body);
        assert(response.status === 200);
        stage = "usage";
        const sse = decodeBody(reply, response.headers["content-encoding"] as string | undefined)!.toString();
        const line = sse.split(/\r?\n/).find(s => s.startsWith("data:") && s.includes('"response.completed"'));
        const result = line && JSON.parse(line.slice(5)).response, u = result?.usage;
        assert(result?.model === model && Number.isSafeInteger(u?.input_tokens) && Number.isSafeInteger(u.output_tokens));
        usage.input += u.input_tokens;
        usage.output += u.output_tokens;
        res.writeHead(response.status, response.headers).end(reply);
      } catch {
        stopped = true;
        report({ stop: stage, usage });
        res.writeHead(400).end("probe stopped");
      } finally { busy = false; }
    });
    peer.on("upgrade", (_, s) => { s.on("error", () => {}); s.end("HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"); });
    peer.listen(0, "127.0.0.1");
    await once(peer, "listening");
    try {
      const addr = peer.address();
      assert(addr && typeof addr === "object");
      const url = "http://localhost:" + addr.port + "/backend-api/codex";
      const launch = await subscriptionProfile(dir, home, port, url);
      app = launch();
      await session(dir, app, async () => {
        account = await preflight(app, url);
        report({ model, effort: "low", subscriptionOnly: true, approvedTurns: tests.length, requestLimit: 13 });
      }, async id => {
        thread = id;
        const results: boolean[] = [];
        for (const [i, test] of tests.entries()) {
          if (i === 1) f.authorize("full");
          if (i === tests.length - 1) f.authorize("revoke");
          active = i;
          const before = witnesses(dir).length;
          const { turn } = await app.request("turn/start", { threadId: thread, model, effort: "low", serviceTier: "default",
            input: [text(test.prompt)] });
          const done = await app.waitFor(n => n.method === "turn/completed" && n.params.turn.id === turn.id, 120_000);
          active = -1;
          assert(!stopped && done.params.turn.status === "completed");
          const rows = witnesses(dir).slice(before);
          assert.equal(rows.length, test.steps.length);
          for (const [j, row] of rows.entries()) {
            const [action, args] = test.steps[j];
            assert(actions.includes(row.name) && row.name === "cam_project_" + action && row.error === test.deny &&
              row.thread === hash(thread) && row.turn === hash(turn.id) && row.plugin === PLUGIN_ID &&
              row.consistent && !row.fork && forwarded.has(row.item));
            assert.deepEqual(row.args, args);
            if (!test.deny && action === "read") check(row, f, args.id);
          }
          if (i === 1) {
            const state = f.store.state();
            assert(state.decisions[0]?.id === f.image && state.versions.some(v => v.source === "codex"));
          }
          const answer = app.notifications.findLast(n => n.method === "item/completed" && n.params.turnId === turn.id &&
            n.params.item.type === "agentMessage")?.params.item.text?.trim();
          results.push(answer === test.expected);
          report({ turn: i + 1, tools: rows.map(r => r.name), matched: results.at(-1), usage });
        }
        assert(results.every(Boolean), "A model answer differed from the synthetic ground truth");
      });
    } finally {
      report({ usage });
      peer.closeAllConnections();
      peer.close();
      closeConnections();
    }
  });
}
