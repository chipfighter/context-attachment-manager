// node spike/src/project-codex-probe.ts --offline --natural
// --online --natural consumes subscription usage. The initial enrollment
// thread is local even in live runs. No model thread inherits its history.
import assert from "node:assert/strict";
import { once } from "node:events";
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, dirname, join } from "node:path";
import { buffer } from "node:stream/consumers";
import { codexHome } from "../../plugin/src/adapters/codex/codexconfig.ts";
import { PLUGIN_ID, SERVER_NAME } from "../../plugin/src/adapters/codex/install.ts";
import { decodeBody, encodeBody, outboundProxy } from "../../plugin/src/core/engine/transport.ts";
import { closeConnections, sendUpstream } from "../../plugin/src/core/engine/upstream.ts";
import type { ProjectStore } from "../../plugin/src/core/project/store.ts";
import { projectPeer } from "../../plugin/src/handoff-scope.ts";
import { forwardHeaders, routeOf } from "../../plugin/src/proxy.ts";
import { AppServer } from "./appserver.ts";
import { actions, base, cli, hash, localProfile, model, naturalInstructions, projectOnly, scripted, session,
  withIdentity, witnesses, type Json } from "./project-codex-host.ts";
import { preflight, subscription, subscriptionProfile } from "./project-codex-online.ts";
import { prepareQuestions, questions } from "./project-codex-questions.ts";
import { text } from "./testkit.ts";

const endpoint = "/backend-api/codex/responses", host = "chatgpt.com";
const names = actions.map(a => "mcp__" + SERVER_NAME + "__" + a).sort();
const privateData = /AGENTS\.md|<skills_instructions>|<environment_context>|<permissions instructions>|\b[a-z]:[\\/]|(?:\/Users|\/home|\/mnt|\/tmp|\/private|\/var)\/|\.codex[\\/]|Bearer \S+|data:(?:image|audio)\/\w+;base64,/i;
const imageUrl = /^data:(image\/png|audio\/wav);base64,([A-Za-z0-9+/]+=*)$/;

// Rebuild only the synthetic conversation. Keep Code Mode's native tool
// declaration. Never substitute a scripted invocation or a missing result.
function outbound(q: Json, prompts: string[], rows: Json[], media: Set<string>, observed: Set<string>) {
  // Depending on the host catalog, declarations can be root tools or a
  // functions namespace within the developer's additional_tools message.
  let declared = 0, deferred = false;
  function onlyCodeMode(entries: Json[]): Json[] {
    const allowed: Json[] = [];
    for (const entry of entries) {
      if (entry.name === "functions" && entry.type === "namespace") {
        allowed.push({ ...entry, tools: onlyCodeMode(entry.tools) });
      } else if (entry.name === "wait" && entry.type === "function") allowed.push(entry);
      else if (entry.name === "exec" && entry.type === "custom") {
        assert(entry.description.includes("ALL_TOOLS"));
        const declarations = [...String(entry.description).matchAll(/^### \x60([^\x60]+)\x60$/gm)].map(m => m[1]);
        if (!declarations.length) deferred = true;
        else {
          if (declarations.length !== names.length) console.log(JSON.stringify({ declared: declarations.length,
            matched: declarations.filter(d => names.includes(d)).length,
            extra: declarations.filter(d => !names.includes(d)).map(d => /^[a-z0-9_]+$/.test(d) && !d.startsWith("mcp__") ?
              d.split("__")[0] : "other") }));
          assert.deepEqual(declarations.sort(), names);
        }
        declared++;
        allowed.push(entry);
      }
    }
    return allowed;
  }
  const tools = q.tools && onlyCodeMode(q.tools);
  const input: Json[] = [];
  for (const i of q.input as Json[]) {
    if (i.type === "additional_tools" && i.role === "developer") {
      input.push({ ...i, tools: onlyCodeMode(i.tools) });
      continue;
    }
    if (i.type === "message") {
      if (deferred && i.role === "developer" && i.content.some((p: Json) =>
        p.text?.startsWith("<tools>") && p.text.split("\n").includes("- mcp__" + SERVER_NAME))) {
        input.push({ role: "developer", type: "message", content: [{ type: "input_text",
          text: "<tools>\nDeferred tool namespaces:\n- mcp__" + SERVER_NAME + "\n</tools>" }] });
        deferred = false;
      }
      if (i.role === "user" && i.content.length === 1 && prompts.includes(i.content[0].text)) {
        input.push({ role: "user", type: "message", content: [{ type: "input_text", text: i.content[0].text }] });
      } else if (i.role === "assistant") input.push(i);
      continue;
    }
    assert(["reasoning", "custom_tool_call", "custom_tool_call_output", "function_call", "function_call_output"].includes(i.type));
    if (i.type === "custom_tool_call" || i.type === "function_call") assert(["exec", "wait"].includes(i.name));
    if (i.type.endsWith("_output")) {
      const call = input.find(c => c.call_id === i.call_id && ["custom_tool_call", "function_call"].includes(c.type));
      assert(call);
      for (const part of Array.isArray(i.output) ? i.output : []) {
        if (part.type === "input_text") continue;
        const value = part.image_url ?? part.audio_url;
        const match = imageUrl.exec(value);
        assert(match);
        const digest = hash(match[2]);
        const matching = rows.filter(r => !r.error && r.parts.some((p: Json) => p.hash === digest && p.mime === match[1]));
        // A later exec can relay an earlier clip from the same thread. Its
        // exact bytes still have to match a native read and the fixture.
        const source = matching.find(r => r.item === call.id) ?? matching.at(-1);
        if (!media.has(digest) || !source) {
          console.log(JSON.stringify({ blocked: match[1], original: media.has(digest), witnessed: !!source }));
          throw Error("Unverified media");
        }
        observed.add(source.item + ":" + digest);
      }
    }
    input.push(i);
  }
  assert(declared === 1 && !deferred, "Missing Code Mode tools");
  assert.deepEqual(input.filter(i => i.role === "user").map(i => i.content[0].text), prompts);
  const body = { model, stream: true, store: q.store, input, tools, tool_choice: q.tool_choice, reasoning: q.reasoning,
    include: q.include, parallel_tool_calls: q.parallel_tool_calls, instructions: naturalInstructions,
    prompt_cache_key: q.prompt_cache_key, service_tier: q.service_tier };
  const raw = JSON.stringify(body, (key, v) => {
    if (typeof v === "string" && !((key === "audio_url" || key === "image_url") && imageUrl.test(v))) {
      assert(!privateData.test(v), "Non-fixture input");
    }
    return v;
  });
  return Buffer.from(raw);
}

type Prior = { completed: number; first: number; turns: number; requests: number; input: number; output: number };
export async function natural(dir: string, store: ProjectStore, live: boolean, prior?: Prior) {
  assert(cli && process.argv.slice(2).join(" ") === (live ? "--online --natural" : "--offline --natural"));
  if (live) assert(process.platform === "win32");
  const f = await prepareQuestions(dir, store);
  const home = live ? codexHome() : join(dir, "mirror");
  const target = live ? { host, port: 443, secure: true, via: outboundProxy(process.env, undefined, host) } : null;
  const record = (row: Json) => {
    const value = JSON.stringify(row);
    console.log(value);
    if (live) appendFileSync(join(dirname(dir), basename(dir) + "-natural.jsonl"), value + "\n");
  };
  const { completed, first, ...usage } = prior ?? { completed: 0, first: f.first, turns: 0, requests: 0, input: 0, output: 0 };
  assert([first, completed, ...Object.values(usage)].every(n => Number.isSafeInteger(n) && n >= 0) &&
    first <= 1 && completed <= 7 && usage.turns >= completed && usage.turns + 8 - completed <= 12 && usage.requests < 35);
  const media = new Set([...f.covers.map(c => c.digest), f.expected.digest]);
  await withIdentity(dir, home, async (port, identities) => {
    let thread = "", busy = false, active = false, setup = true, failed = false, seq = 0;
    let app: AppServer, account: string | undefined, script: string[] = [], prompts: string[] = [];
    const observed = new Set<string>();
    const proxy = createServer({ maxHeaderSize: 256 * 1024 }, async (req, res) => {
      if (!active || busy || failed || req.url !== endpoint || req.method !== "POST" || req.headers.origin ||
          req.socket.remoteAddress !== "127.0.0.1" || req.headers.host !== "localhost:" + req.socket.localPort) {
        res.writeHead(404).end();
        return;
      }
      busy = true;
      let stage = "identity";
      try {
        const enc = req.headers["content-encoding"];
        const q = JSON.parse(decodeBody(await buffer(req), enc)!.toString());
        const meta = JSON.parse(String(req.headers["x-codex-turn-metadata"]));
        assert(thread && meta.thread_id === thread && meta.turn_id && q.model === model &&
          q.reasoning?.effort === "low" && !q.previous_response_id && q.stream && (!q.service_tier || q.service_tier === "default"));
        if (live) {
          const route = routeOf(endpoint, req.headers);
          assert(route?.host === host);
          const source = projectPeer(route, req.headers);
          assert(source?.host === "codex" && source.account && (!account || source.account === account) &&
            source.session === thread && source.turn === meta.turn_id);
          account = source.account;
          identities.observe(source, q);
        } else identities.observe({ host: "codex", session: thread, turn: meta.turn_id, account: "project-offline-account" }, q);
        stage = "filter";
        // The inventory request and its result never leave this process.
        if (setup && script.length === 2) return scripted(res, ++seq, script.shift());
        if (setup && script.length === 1) {
          const output = q.input.findLast((i: Json) => i.type === "custom_tool_call_output").output;
          const inventory: string[] = JSON.parse(output[1].text);
          const extras = inventory.filter(s => !names.includes(s));
          if (extras.length) record({ extraNamespaces: extras.map(s => s.startsWith("mcp__") || !/^[a-z0-9_]+$/.test(s)
            ? "unknown" : s.split("__")[0]) });
          assert.deepEqual(inventory.sort(), names);
        }
        const rows = witnesses(dir).filter(r => r.thread === hash(thread));
        // Admit a model-selected interval only after independently rendering
        // that exact view from the synthetic SDK publication.
        for (const row of rows) {
          if (row.error || row.args.id !== f.expected.audio || row.name !== "cam_project_read") continue;
          const audio = row.parts.find((p: Json) => p.type === "audio");
          if (!audio || media.has(audio.hash)) continue;
          const { id, ...view } = row.args;
          const { parts } = await store.preview(id, view);
          assert(parts.length === 1 && parts[0].type === "audio" && audio.hash === hash(parts[0].data));
          media.add(audio.hash);
        }
        const raw = outbound(q, prompts, rows, media, observed);
        if (!live && q.tools) {
          const additional = { type: "additional_tools", role: "developer", tools: [
            { type: "namespace", name: "functions", tools: q.tools }] };
          outbound({ ...q, input: [additional, ...q.input], tools: undefined }, prompts, rows, media, observed);
        }
        if (setup || !target) {
          scripted(res, ++seq, script.shift());
          return;
        }
        stage = "budget";
        const current = await subscription(app);
        assert((!current || current === account) && usage.turns <= 12 && usage.requests < 35 &&
          usage.input < 350000 && usage.output < 10000);
        const headers = forwardHeaders(req.headers, host), body = encodeBody(raw, enc);
        headers["x-codex-turn-metadata"] = JSON.stringify({ thread_id: thread, session_id: thread, turn_id: meta.turn_id });
        for (const [name, value] of Object.entries(headers)) {
          if (name !== "authorization") assert(!privateData.test(String(value)) && !/%(?:2f|5c)/i.test(String(value)));
        }
        headers["content-length"] = String(body.length);
        stage = "subscription";
        usage.requests++;
        record({ dispatch: usage.requests, turn: usage.turns });
        const answer = await sendUpstream(target, { method: "POST", path: endpoint, headers, body }, AbortSignal.timeout(60000));
        const reply = await buffer(answer.body);
        if (answer.status !== 200) {
          const response = decodeBody(reply, answer.headers["content-encoding"] as string | undefined)?.toString() ?? "";
          const hints = response.match(/missing|required|invalid|unsupported|tools?|additional_tools|reasoning|store|stream|originator|namespace|description|prompt_cache_key|tool_choice|instructions|service_tier|authorization|models?|headers?|disallowed|not allowed|quota|rate limit|capacity|timeout/gi);
          record({ status: answer.status, hints });
          throw Error("Provider declined the request");
        }
        stage = "response";
        const sse = decodeBody(reply, answer.headers["content-encoding"] as string | undefined)!.toString();
        const line = sse.split(/\r?\n/).find(s => s.startsWith("data:") && s.includes('"response.completed"'));
        const result = line && JSON.parse(line.slice(5)).response, u = result?.usage;
        assert(result?.model === model && Number.isSafeInteger(u?.input_tokens) && Number.isSafeInteger(u.output_tokens));
        usage.input += u.input_tokens;
        usage.output += u.output_tokens;
        for (const item of result.output) {
          if (item.type.endsWith("_call")) assert((item.type === "custom_tool_call" && item.name === "exec") ||
            (item.type === "function_call" && item.name === "wait"));
        }
        res.writeHead(answer.status, answer.headers).end(reply);
      } catch (error) {
        failed = true;
        if (!live) console.error(error);
        else if (error instanceof Error) record({ guard: error.name, line: error.stack?.match(/project-codex-natural\.ts:(\d+)/)?.[1] });
        record({ stop: stage, usage });
        res.writeHead(400).end("probe stopped");
      } finally { busy = false; }
    });
    proxy.on("upgrade", (_, s) => { s.on("error", () => {}); s.end("HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"); });
    proxy.listen(0, "127.0.0.1");
    await once(proxy, "listening");
    try {
      const addr = proxy.address();
      assert(addr && typeof addr === "object");
      const local = "http://localhost:" + addr.port, url = local + "/backend-api/codex";
      const launch = live ? await subscriptionProfile(dir, home, port, url, true) : await localLaunch(dir, port, local);
      const list = "text((await tools.mcp__" + SERVER_NAME + "__cam_project_list({})).content[0].text)";
      const read = (id: string, view = {}) => "for(const p of (await tools.mcp__" + SERVER_NAME +
        "__cam_project_read(" + JSON.stringify({ id, ...view }) + ")).content){if(p.type==='image')image(p);if(p.type==='audio')audio(p);}";
      async function start(run: () => Promise<void>) {
        app = launch();
        await session(dir, app, live ? async () => {
          const owner = await preflight(app, url);
          assert(!account || !owner || owner === account);
        } : null, async id => {
          thread = id;
          prompts = [];
          await run();
          thread = "";
        }, true);
      }
      async function ask(prompt: string, offline: string[]) {
        assert(!active && !failed && thread && usage.turns < 12);
        const before = witnesses(dir).length;
        if (!setup) usage.turns++;
        script = setup || !live ? [...offline] : [];
        prompts.push(prompt);
        active = true;
        const { turn } = await app.request("turn/start", { threadId: thread, model, effort: "low", serviceTier: "default", input: [text(prompt)] });
        const done = await app.waitFor(n => n.method === "turn/completed" && n.params.turn.id === turn.id, 140_000);
        active = false;
        assert(!failed && done.params.turn.status === "completed" && !script.length);
        const rows = witnesses(dir).slice(before);
        assert(rows.every(r => actions.includes(r.name) && r.consistent && r.thread === hash(thread) &&
          r.turn === hash(turn.id) && r.plugin === PLUGIN_ID && !r.fork));
        const answer = app.notifications.findLast(n => n.method === "item/completed" && n.params.turnId === turn.id &&
          n.params.item.type === "agentMessage")?.params.item.text ?? "";
        assert(!privateData.test(answer));
        return { rows, answer };
      }
      await start(async () => {
        const { rows } = await ask("Check access.", ["text(ALL_TOOLS.map(t=>t.name))", list]);
        const pending = store.state().peers.find(p => p.host === "codex");
        assert(pending && !pending.access && rows.length === 1 && rows[0].error && rows[0].parts[0].text.includes(pending.fingerprint));
        store.manage({ op: "access", key: pending.key, access: { list: ["audio", "image"], read: ["audio", "image"],
          publish: [], decide: false, expires: Date.now() + 1_800_000 } });
      });
      setup = false;
      record({ live, model, effort: "low", tools: names.length, sdk: true, setup: "local only", completed, usage });
      for (const lang of ["zh", "en"] as const) {
        for (const after of [false, true]) {
          const choice = await f.choose((first + Number(after) + Number(lang === "en")) % 2);
          const steps = (after ? [3] : [0, 1, 2]).filter(i => (lang === "en" ? 4 : 0) + i >= completed);
          if (!steps.length) continue;
          await start(async () => {
            for (const i of steps) {
              const targetId = i === 1 ? choice.id : i === 2 ? f.expected.audio : undefined;
              const trial = targetId ? [read(targetId)] : [list];
              if (!live && i === 2) trial.push(read(f.expected.audio, { start: 0.5, end: 1.5 }));
              const { rows, answer } = await ask(questions[lang][i], trial);
              const calls = rows.map(r => ({ action: r.name, error: r.error, target: r.args.id === choice.id ? "chosen" :
                r.args.id === f.expected.audio ? "chime" : r.args.id ? "other" : undefined,
                forwarded: r.parts.filter((p: Json) => p.hash && observed.has(r.item + ":" + p.hash)).map((p: Json) => p.type) }));
              if (!live) {
                assert(rows.length === trial.length && rows.every(r => !r.error));
                if (targetId) assert(calls[0].forwarded.length === 1 && rows[0].args.id === targetId);
                else assert.equal(JSON.parse(rows[0].parts[0].text).decisions[0].id, choice.id);
                if (i === 2) assert.deepEqual(calls[1].forwarded, ["audio"]);
              }
              record({ lang, phase: ["decision", "detail", "audio", "changed"][i], calls, ...(live ? { answer } : {}),
                expected: i === 1 ? choice.detail : i === 2 ? [f.expected.count, f.expected.pitch] : [choice.title, choice.version],
                usage });
            }
          });
          record({ lang, after, archived: true });
        }
      }
    } finally {
      proxy.closeAllConnections();
      proxy.close();
      closeConnections();
      record({ usage });
    }
  });
}

async function localLaunch(dir: string, port: string, local: string) {
  const { env, catalog } = await localProfile(dir, port, true);
  const options = [...base, projectOnly, "openai_base_url=" + JSON.stringify(local + "/backend-api/codex"),
    "chatgpt_base_url=" + JSON.stringify(local), "features.respect_system_proxy=false",
    'cli_auth_credentials_store="file"', "model_catalog_json=" + JSON.stringify(catalog)];
  return () => new AppServer(cli!, options.flatMap(s => ["-c", s]), env, join(dir, "app.log"));
}
