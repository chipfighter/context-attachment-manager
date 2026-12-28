import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { basename, dirname, join, relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { engineHealth } from "../../plugin/src/engine.ts";
import { codexReview } from "../../plugin/src/adapters/codex/review-source.ts";
import { receiptKey, verifyReceipt } from "../../plugin/src/core/handoff/receipt.ts";
import { parseReview } from "../../plugin/src/core/review/intent.ts";
import { applyReview } from "../../plugin/src/core/review/reduce.ts";
import type { ReviewSession, ReviewState, ReviewTurn } from "../../plugin/src/core/review/types.ts";
import { loopbackRequest } from "../transport/v20-replay-host.ts";
import { AppServer } from "./appserver.ts";
import { projectOnly } from "./project-codex-host.ts";
import { account, engine, model } from "./review-codex-probe-peer.ts";
import { isolate, subscription } from "./review-codex-probe-online.ts";
import { outbound, privateText } from "./review-codex-probe-wire.ts";
import { screenshotSequences } from "./screenshot-fixtures.ts";
import { archiveThreads, runTurn, text } from "./testkit.ts";

type Json = Record<string, any>;
const dir = process.cwd(), home = join(dir, "home"), mirror = join(dir, "mirror"), data = join(dir, "engine");
const lang = process.env.CAM_LANG, port = Number(process.env.CAM_ENGINE_PORT);
const live = process.argv[2] === "--online", profile = live ? process.env.CAM_REVIEW_PROFILE! : home;
assert(lang === "zh" || lang === "en");
assert(/^run-\w{6}$/.test(relative(realpathSync.native(join(import.meta.dirname, "../../local/review-live-codex")), dir)) &&
  process.argv.slice(2).join(" ") === (live ? "--online" : "--offline") + " --port " + port + " --stay --force-http" &&
  profile && !!process.env.CAM_REVIEW_PROFILE === live && process.env.CODEX_SQLITE_HOME === join(dir, "sqlite") &&
  process.env.CODEX_HOME === mirror && process.env.CAM_DATA_DIR === data && process.env.USERPROFILE === home);
const prompts = {
  zh: {
    upload: "这是审核页的三版设计稿，按上传顺序排列。先看一下，暂时不用改。",
    choose: "审核页就定第二版。标题放大一点，按钮改成绿色，列表行距加宽。先记下来。",
    done: "标题已经放大了，这一项我确认完成了。",
    check: "审核页最后定的是哪版？还剩哪些修改没做？再帮我看一下定稿上的四位数字。",
    change: "更正一下，审核页改用第一版，第二版不用了。",
    again: "审核页现在定的是哪版？帮我核对定稿上的四位数字。",
    quiet: "帮我算一下，17 乘 23 等于多少？",
  },
  en: {
    upload: "Here are three drafts of the review page in order. Take a look, but hold off on edits for now.",
    choose: "Let's go with the second version of the review page. Make the title bigger, turn the button green, and add more space between rows. Just note those changes for now.",
    done: "I've checked the larger title. That change is done.",
    check: "Which version of the review page did we settle on? What edits are still outstanding? Can you also check the four digits on the approved version?",
    change: "Correction: let's use the first version of the review page instead of the second.",
    again: "Which version of the review page are we going with now? Can you check the four digits on it?",
    quiet: "What's 17 times 23?",
  },
}[lang];
type Step = keyof typeof prompts;
const report = (row: Json) => {
  const line = JSON.stringify(row);
  console.log(line);
  appendFileSync("report.jsonl", line + "\n");
};
const seed = randomInt(65536), batch = [...screenshotSequences(seed)];
const cards = ["blue", "heart", "warning"].map(kind => {
  const card = batch.find(c => c.kind === kind)!, at = (card.warnings[0] ?? 1) - 1;
  return { url: "data:image/png;base64," + card.pages[at].toString("base64"), code: card.codes[at] };
});

function sourceEvidence(view: ReviewSession) {
  let state: ReviewState | null = null;
  for (const turn of view.turns) {
    state = applyReview(state, turn, parseReview(turn.prompt), turn.reply ? parseReview(turn.reply, "assistant") : undefined);
  }
  return state?.choice === 1 && !state.uncertain && state.items.map(i => i.status).join() === "done,open,open" &&
    state.pictures.every((p, i) => p.data?.() === cards[i].url.split(",")[1]);
}
function pending(s: string) {
  return lang === "zh" ? /按钮/.test(s) && /绿/.test(s) && /行距|行间距|行间隔/.test(s) :
    /button/i.test(s) && /green/i.test(s) && /rows?/i.test(s) && /spac|gap/i.test(s);
}
type Brief = {
  selected: number;
  images: { version: number; ref?: string }[];
  feedback: { number: number; text: string; status: string; version: number }[];
};
function selectedRef(brief: Brief | undefined) {
  const images = brief?.images?.filter(i => i.version === brief.selected);
  if (images?.length === 1 && /^REF-[a-f0-9]{24}$/.test(images[0].ref ?? "")) return images[0].ref;
}
function feedback(brief: Brief) {
  const items = brief.feedback?.filter(i => i.version === 2).sort((a, b) => a.number - b.number);
  return items?.map(i => i.status).join() === "done,open,open" && pending(items.slice(1).map(i => i.text).join(" ")) &&
    /标题|title/i.test(items[0].text);
}
// An image in the answer is not sufficient. Check the native call and the
// unmodified MCP receipt before counting an original on the outbound wire.
function receipt(view: ReviewTurn, ref: string) {
  const raw = threads.get(thread)!.prior;
  const key = receiptKey(data);
  return raw.trim().split("\n").some(line => {
    const { type, payload: item } = JSON.parse(line);
    if (type !== "response_item" || item.type !== "custom_tool_call_output" || !Array.isArray(item.output)) return false;
    const call = view.calls?.find(c => c.callId === item.call_id && c.name === "exec");
    return call && item.output.some((p: Json) => p.type === "input_text" &&
      verifyReceipt(p.text, key, "codex", thread, view.id, call.id)?.join() === ref);
  });
}

// Mirror only this run's transcripts. Complete the two missing fields of
// the accountless offline CLI. Never change a signed-in person's record.
const threads = new Map<string, { file: string; prior: string }>();
function sync() {
  for (const [thread, entry] of threads) {
    const { file, prior } = entry;
    if (!existsSync(file)) continue;
    const raw = readFileSync(file, "utf8");
    if (raw === prior || !raw.endsWith("\n")) continue;
    assert(raw.startsWith(prior));
    const dest = join(mirror, relative(profile, file));
    if (!prior) {
      const at = raw.indexOf("\n"), header = JSON.parse(raw.slice(0, at));
      assert(header.type === "session_meta" && header.payload.id === thread && header.payload.cwd === join(dir, "project"));
      if (live) assert(header.payload.creator_user_id && header.payload.creator_account_id);
      else {
        assert(!header.payload.creator_user_id && !header.payload.creator_account_id);
        Object.assign(header.payload, { creator_user_id: "offline-review-user", creator_account_id: account });
      }
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, live ? raw : JSON.stringify(header) + raw.slice(at), { flag: "wx" });
    } else appendFileSync(dest, raw.slice(prior.length));
    entry.prior = raw;
  }
}

let thread = "", step: Step, requests = 0, failure: unknown, active = false, current = "";
const promptsSent: string[] = [];
const frames: { versions: number[]; context: boolean; brief?: Brief }[] = [];
function observe(q: Json, meta: Json) {
  assert(active && !failure && thread && meta.thread_id === thread && meta.turn_id && ++requests <= 14);
  current ||= meta.turn_id;
  assert(current === meta.turn_id);
  const raw = outbound(q, promptsSent, cards.map(c => c.url));
  q = JSON.parse(raw.toString());
  if (requests === 1) report({ outboundBytes: raw.length, nativeCodeMode: true });
  const user = q.input.findLast((item: Json) => item.role === "user");
  assert(user.content.some((part: Json) => part.text === prompts[step]));
  const context = user.content.filter((p: Json) => p.text && p.text !== prompts[step]).map((p: Json) => p.text).join("\n");
  const last = context.trim().split(/\r?\n/).at(-1)!;
  const brief = last.startsWith("{") ? JSON.parse(last) as Brief : undefined;
  const versions = q.input.flatMap((item: Json) => [item.content, item.output].flatMap(parts =>
    Array.isArray(parts) ? parts.filter(p => p.type === "input_image").map(p => {
      if (step === "check" || step === "again") assert(item.type === "custom_tool_call_output" && parts === item.output);
      const n = cards.findIndex(c => c.url === p.image_url);
      assert(n >= 0, "Unexpected PNG");
      return n + 1;
    }) : []));
  frames.push({ versions, context: !!context, brief });
  return raw;
}
function scripted() {
  const ref = selectedRef(frames[0].brief);
  if ((step === "check" || step === "again") && frames.length === 1 && ref) {
    return "const r=await tools.mcp__codex_attachment_manager__cam_view_image(" + JSON.stringify({ ids: [ref] }) +
      ");for(const p of r.content){if(p.type==='text')text(p.text);else if(p.type==='image')image(p)}";
  }
}

async function run() {
  let upstream: Awaited<ReturnType<typeof subscription>> | undefined;
  await engine((q, meta, target, out, signal) => {
    try {
      const raw = observe(q, meta);
      if (live) {
        assert(upstream);
        return upstream(target, out, signal, raw, meta).catch(e => { failure ??= e; throw e; });
      }
      return scripted();
    } catch (error) {
      failure ??= error;
      if (live) throw error;
      return undefined;
    }
  });
  assert.equal((await engineHealth(port, 2000, undefined, data))?.pid, process.pid);
  // Signed-in clients can include a large tool and account header set.
  const bridge = createServer({maxHeaderSize:256*1024},(req, res) => {
    const local=live ? req.headers.host==="localhost:"+req.socket.localPort && !req.headers.origin &&
      req.socket.remoteAddress==="127.0.0.1" && req.socket.localAddress==="127.0.0.1" &&
      req.url==="/backend-api/codex/responses" : loopbackRequest(req);
    if (!local || req.method !== "POST" || !active || failure ||
      (!live && (req.headers["chatgpt-account-id"] || req.headers.authorization && req.headers.authorization !== "Bearer offline-review"))) {
      if (live) report({ refused:true,local,active,post:req.method==="POST" });
      return void res.writeHead(404).end();
    }
    sync();
    const out = request({ host: "127.0.0.1", port, path: req.url, method: "POST", headers: { ...req.headers,
      host: "127.0.0.1:" + port, ...(!live ? { authorization: "Bearer offline-review", "chatgpt-account-id": account } : {}) } });
    out.on("response", reply => {
      if (live && reply.statusCode!==200) report({bridgeStatus:reply.statusCode});
      res.writeHead(reply.statusCode!, reply.headers); reply.pipe(res);
    });
    out.on("error", e => { failure ??= e; res.writeHead(500).end(); });
    req.pipe(out);
  });
  bridge.on("upgrade", (_, socket) => socket.end("HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"));
  await new Promise<void>(ok => bridge.listen(0, "127.0.0.1", ok));
  const addr = bridge.address();
  assert(addr && typeof addr === "object");
  const local = (live ? "http://localhost:" : "http://127.0.0.1:") + addr.port;
  const url = local + "/backend-api/codex";
  const mcp = "mcp_servers.codex_attachment_manager.";
  const options = [
    'model_provider="openai"', 'model="' + model + '"', 'model_reasoning_effort="low"', 'service_tier="default"',
    'openai_base_url="' + url + '"', ...(live ? ['forced_login_method="chatgpt"', 'chatgpt_base_url="https://chatgpt.com"',
      'developer_instructions=""'] : ['chatgpt_base_url="' + local + '"', 'cli_auth_credentials_store="file"']),
    "project_doc_max_bytes=0", "check_for_update_on_startup=false",
    "analytics.enabled=false", "notify=[]", 'web_search="disabled"', "features.respect_system_proxy=" + live,
    ...["hooks", "shell_tool", "apps", "multi_agent", "image_generation", "memories", "plugins"].map(n => "features." + n + "=false"),
    projectOnly, "features.code_mode_only=true", "features.tool_search=true",
    mcp + "command=" + JSON.stringify(process.execPath),
    mcp + "args=" + JSON.stringify([join(import.meta.dirname, "../../plugin/src/plugin-server.ts")]),
    mcp + 'enabled_tools=["cam_view_image","cam_read_log"]', mcp + 'default_tools_approval_mode="approve"',
    mcp + "env={" + Object.entries({ CODEX_HOME: mirror, CAM_DATA_DIR: data, CAM_ENGINE_PORT: String(port),
      CAM_LANG: lang, CAM_NO_ENGINE: "1", CAM_AUTO_UPDATE: "0" }).map(([k,v]) => k + "=" + JSON.stringify(v)).join(",") + "}",
  ];
  const start = () => new AppServer(process.platform === "win32" ? "codex.exe" : "codex", options.flatMap(o => ["-c", o]),
    { CODEX_HOME: profile, OPENAI_API_KEY: live ? undefined : "offline-review" }, join(dir, "client.log"));
  if (live) await isolate(start, options);
  const app = start();
  try {
    const init = await app.initialize({ experimentalApi: true });
    report({ run: basename(dir), lang, seed, model, offline: !live, cli: init.userAgent?.match(/\/([\d.]+)/)?.[1] });
    if (live) upstream = await subscription(app, url, report);
    let good = true;
    for (const phases of [["upload", "choose", "done"], ["check", "change"], ["again"], ["quiet"]] as const) {
      const { thread: t } = await app.request("thread/start", { model, modelProvider: "openai", cwd: join(dir, "project"),
        approvalPolicy: "never", sandbox: "read-only", ephemeral: false, allowProviderModelFallback: false });
      thread = t.id;
      promptsSent.length = 0;
      threads.set(thread, { file: t.path, prior: "" });
      assert(/^sessions[\\/]\d{4}[\\/]\d\d[\\/]\d\d[\\/]rollout-[\w-]+\.jsonl$/.test(relative(profile, t.path)));
      await app.request("thread/name/set", { threadId: thread, name: "[CAM test] synthetic review" });
      const ready = await app.waitFor(n => n.method === "mcpServer/startupStatus/updated" &&
        n.params.name === "codex_attachment_manager" && n.params.status !== "starting", 20_000);
      assert.equal(ready.params.status, "ready", ready.params.error);
      const { data: servers } = await app.request("mcpServerStatus/list", { threadId: thread });
      assert(servers.some((s: Json) => s.name === "codex_attachment_manager" && s.tools?.cam_view_image));
      assert(servers.every((s: Json) => s.name === "codex_attachment_manager" ||
        !Object.keys(s.tools ?? {}).length && !s.resources?.length && !s.resourceTemplates?.length));
      for (step of phases) {
        current = "";
        frames.length = 0;
        promptsSent.push(prompts[step]);
        const images = step === "upload" ? cards.map(({ url }) => ({ type: "image", url })) : [];
        active = true;
        const turn = await runTurn(app, thread, [text(prompts[step]), ...images], live ? 150_000 : 30_000)
          .finally(() => { active = false; });
        if (failure) throw failure;
        if (live && turn.status!=="completed") {
          const failureCode=Object.keys(turn.error?.codexErrorInfo ?? {}).find(k=>/^[a-zA-Z]{4,60}$/.test(k));
          const status=String(turn.error?.message ?? "").match(/\b[45]\d\d\b/)?.[0];
          const reason=JSON.stringify(turn.error).match(/\b(?:websocket|tls|connection|closed|server|stream|error|refused|network|timed? ?out|timeout|proxy|authentication|blocked|quota|body|decode|retries|sending|response|http|failed)\b/ig);
          report({failureCode,status,reason,attempts:turn.errors.length,failed:step});
        }
        assert.equal(turn.status, "completed", turn.error?.message);
        await sleep(100);
        sync();
        const source = codexReview(mirror, thread, data);
        const view = source?.turns.at(-1);
        const expected = step === "check" ? 2 : step === "again" ? 1 : null;
        const actual = frames.at(-1)!;
        const brief = frames[0]?.brief, ref = selectedRef(brief);
        const witnessed = expected && view && ref ? receipt(view, ref) : false;
        assert(!privateText.test(turn.reply));
        const ok = current === turn.turnId && view?.id === turn.turnId && !!view?.complete && (expected ?
          frames.length >= 2 && !frames[0].versions.length && brief?.selected === expected && witnessed &&
          actual.versions.join() === String(expected) && frames.every(f => f.brief?.selected === expected &&
            selectedRef(f.brief) === ref && feedback(f.brief) && f.versions.every(v => v === expected)) &&
          (step !== "check" || !live || pending(turn.reply)) &&
          (!live || turn.reply.includes(cards[expected - 1].code)) :
          step === "quiet" ? frames.length === 1 && !actual.context && !actual.versions.length && (!live || turn.reply.includes("391")) :
          step === "done" ? !!source && sourceEvidence(source) :
          step === "upload" ? actual.versions.join() === "1,2,3" && view.pictures.length === 3 : true);
        report({ lang, step, ok, verified: !!view, uploads: view?.pictures.length, expected, frames,
          ...(expected ? { witnessed } : {}),
          ...(live ? { reply: turn.reply, code: expected ? cards[expected - 1].code : undefined } : {}) });
        good &&= ok;
      }
    }
    assert(good, "Review checks failed");
  } finally {
    const failed = await archiveThreads(app, [...threads.keys()]);
    await app.stop(3000);
    const saved: string[] = [];
    for (const [id, { file }] of threads) {
      const name = basename(file);
      if (!failed.includes(id) && name.endsWith(id + ".jsonl") && !existsSync(file) &&
          existsSync(join(profile, "archived_sessions", name))) saved.push(name);
    }
    if (live && saved.length) appendFileSync(join(dirname(dir), "archived.txt"), saved.join("\n") + "\n");
    report({ archived: saved.length, requests });
    assert(!failed.length);
    assert.equal(saved.length, threads.size, "Missing CLI archive");
  }
}
try { await run(); }
catch (error) {
  if (live) report({ stopped: true, line: error instanceof Error ? error.stack?.match(/review-codex-probe-[\w-]+\.ts:\d+/)?.[0] : null });
  else console.error(error);
  process.exitCode = 1;
}
finally { process.exit(process.exitCode ?? 0); }
