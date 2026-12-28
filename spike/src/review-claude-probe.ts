// node spike/src/review-claude-probe.ts [--preflight] [--lang en] [--keep]
// Two real Claude Code processes, one disposable project. Scripted Messages
// responses test whether the selected PNG actually reaches the wire, not OCR.
import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { claudeIdentity } from "../../plugin/src/adapters/claude/engine.ts";
import { isEntryPoint } from "../../plugin/src/core/entry.ts";
import { receiptKey, verifyReceipt } from "../../plugin/src/core/handoff/receipt.ts";
import { parseReview } from "../../plugin/src/core/review/intent.ts";
import { applyReview } from "../../plugin/src/core/review/reduce.ts";
import type { ReviewState } from "../../plugin/src/core/review/types.ts";
import { reviewNative } from "../../plugin/src/review-native.ts";
import { Session } from "./claude-session.ts";
import { fixture, startFixture } from "./handoff-claude-probe.ts";
import { screenshotSequences } from "./screenshot-fixtures.ts";

type Json = Record<string, any>;
const { blocks, text, tool, transcript, sendMessage } = fixture;
const script = {
  zh: {
    subject: "审核页", upload: "这是审核页的三版设计稿。",
    choose: "审核页选第二版。标题放大一点，按钮改成绿色，列表行距加宽。",
    done: "第一条改好了。",
    ask: "审核页最后选了哪版？还有哪些没改？请核对定稿原图上的四位数字。",
    changes: ["标题放大一点", "按钮改成绿色", "列表行距加宽"],
  },
  en: {
    subject: "review page", upload: "Here are three drafts of the review page.",
    choose: "Use the second version of the review page. Make the title bigger, turn the button green, and increase the row spacing.",
    done: "Item 1 is done.",
    ask: "Which version did we choose for the review page? What changes are still outstanding? Check the four digits on the original image.",
    changes: ["Make the title bigger", "turn the button green", "increase the row spacing"],
  },
};
const rows = (path: string): Json[] => readFileSync(path, "utf8").trim().split("\n").map(line => JSON.parse(line));
const parts = (body: Json): Json[] => body.messages.flatMap((m: Json) => blocks(m.content));
const pictures = (list: Json[]) => list.filter(b => b.type === "image").map(b => b.source.data);

export async function probe(lang: keyof typeof script = "zh", preflight = false, keep = false) {
  const s = script[lang], prompts = [s.upload, s.choose, s.done, s.ask];
  const batch = [...screenshotSequences(randomInt(65536))];
  const originals = ["blue", "heart", "warning"].map(kind => {
    const card = batch.find(c => c.kind === kind)!;
    return card.pages[(card.warnings[0] ?? 1) - 1].toString("base64");
  });
  const folder = join(import.meta.dirname, "../../local");
  mkdirSync(folder, { recursive: true });
  const temp = mkdtempDisposableSync(join(realpathSync.native(folder), "project-claude-review-"));
  const home = temp.path, mirror = join(home, "mirror");
  const owner = { accountUuid: randomUUID(), organizationUuid: randomUUID() };
  const call = "toolu_" + randomUUID();
  const requests: Json[] = [];
  let error: unknown, ref: string | undefined;
  const mock = createServer(async (req, res) => {
    if (req.method !== "POST" || req.url?.split("?")[0] !== "/v1/messages" ||
        req.headers["x-api-key"] !== fixture.key || req.socket.localAddress !== "127.0.0.1")
      return void res.writeHead(403).end();
    try {
      const chunks = [];
      for await (const part of req) chunks.push(part);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const { sessionId, agentId } = claudeIdentity(req.headers);
      const metadata = JSON.parse(body.metadata.user_id);
      assert(sessionId && !agentId && metadata.session_id === sessionId && !metadata.account_uuid);
      assert(body.tools.some((t: Json) => t.name === tool));
      const n = requests.push(body);
      assert(n <= 5 && parts(body).some(p => p.text === prompts[Math.min(n - 1, 3)]));
      if (n === 4 && !preflight) {
        const brief = parts(body).find(p => p.type === "text" && p.text.includes('"selected"'));
        if (brief) {
          const row = JSON.parse(brief.text.trim().split("\n").at(-1));
          assert.equal(row.subject, s.subject);
          assert.equal(row.selected, 2);
          assert.deepEqual(row.feedback.map((f: Json) => [f.number, f.text, f.status, f.version]),
            s.changes.map((change, i) => [i + 1, change, i ? "open" : "done", 2]));
          const hits = row.images.filter((image: Json) => image.version === 2);
          assert.equal(hits.length, 1);
          assert.match(hits[0].ref, /^REF-[0-9a-f]{24}$/);
          ref = hits[0].ref;
        }
      }
      // Distinguish buffered transcript writes from writes triggered by
      // the provider reply. The preflight observer does not hold the proxy.
      if (preflight && (n === 2 || n === 3)) await sleep(250);
      sendMessage(res, body, n === 4 && ref ?
        { type: "tool_use", name: tool, id: call, input: { ids: [ref] } } : text("OK"));
    } catch (err) {
      error ??= err;
      res.writeHead(400).end("{}");
    }
  });
  let engine: Awaited<ReturnType<typeof startFixture>>["engine"] | undefined;
  try {
    if (keep) console.log(home);
    mkdirSync(mirror);
    writeFileSync(join(home, "owner.json"), JSON.stringify(owner));
    writeFileSync(join(mirror, ".credentials.json"), "{}");
    const started = await startFixture(home, mock, lang, new URL("./review-claude-probe-engine.ts", import.meta.url));
    engine = started.engine;
    const { env, cwd, plugin, lifecycle } = started;
    const root = env.CAM_DATA_DIR!;
    const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
      "--model", "sonnet", "--effort", "low", "--tools", "", "--disable-slash-commands", "--no-chrome",
      "--permission-mode", "dontAsk", "--permission-prompts", "none", "--system-prompt", "Local fixture.", "--plugin-dir", plugin];
    async function chat(indices: number[]) {
      const cli = new Session(args, env, cwd, join(home, "events.jsonl"));
      let session = "";
      try {
        for (const i of indices) {
          const media = i ? [] : originals.map(data => ({ type: "image", source: { type: "base64", media_type: "image/png", data } }));
          const { result } = await cli.send([text(prompts[i]), ...media], 60_000);
          if (error) throw error;
          assert(result && !result.is_error && result.subtype === "success", "CLI turn failed");
          assert.deepEqual(result.permission_denials ?? [], []);
          session ||= result.session_id;
          assert.equal(result.session_id, session);
          assert.equal(JSON.parse(requests[i].metadata.user_id).session_id, session);
        }
      } finally { await cli.close(); }
      return session;
    }
    const source = await chat([0, 1, 2]);
    const target = await chat([3]);
    assert.notEqual(source, target);
    const trace = rows(join(home, "prepare.jsonl"));
    assert.equal(trace.length, requests.length);
    const hooks = rows(lifecycle).filter(e => e.body?.event === "prompt");
    assert.equal(hooks.length, 4);
    const matched = requests.map((_, i) => {
      const prompt = hooks[Math.min(i, 3)].body;
      const step = trace.find(row => row.promptId === prompt.promptId && row.initial === (i < 4));
      assert(step?.owner && step.session === prompt.session, "Unverified input at request " + (i + 1) + " " + JSON.stringify(trace));
      return { atPrepare: step.atPrepare, ms: step.ms, offered: step.offered };
    });
    assert.deepEqual(pictures(parts(requests[0])), originals);
    assert(!JSON.stringify(requests[3].messages).includes('"type":"image"'));
    const view = reviewNative(mirror, "claude", source, root)!;
    assert(view && view.project === cwd && view.owner?.user === owner.accountUuid);
    assert.deepEqual(view.turns.map(t => t.prompt), prompts.slice(0, 3));
    let state: ReviewState | null = null;
    for (const turn of view.turns) {
      assert(turn.complete && turn.reply === "OK");
      state = applyReview(state, turn, parseReview(turn.prompt), parseReview(turn.reply, "assistant"));
    }
    assert(state && !state.uncertain && state.choice === 1);
    assert.deepEqual(state.pictures.map(p => p.data?.()), originals);
    assert.deepEqual(state.items.map(item => [item.text, item.status]), s.changes.map((v, i) => [v, i ? "open" : "done"]));
    assert(!existsSync(join(root, "state", "projects", "v1")));
    if (!preflight) {
      assert(ref && requests.length === 5, "No automatic version 2 reference reached the new session");
      const native = transcript(home, target).flatMap(r => blocks(r.message.content));
      const output = native.find(p => p.type === "tool_result" && p.tool_use_id === call);
      assert(output && !output.is_error && output.content.length === 1);
      assert.deepEqual(verifyReceipt(output.content[0].text, receiptKey(root), "claude", target, "", call), [ref]);
      const result = parts(requests[4]).find(p => p.type === "tool_result" && p.tool_use_id === call);
      assert(result && !result.is_error && !JSON.stringify(result).includes("CAM_REF_V1"));
      assert.deepEqual(pictures(result.content), [originals[1]]);
      assert.equal(JSON.parse(requests[4].metadata.user_id).session_id, target);
      assert.equal(JSON.stringify(requests[4].messages).match(/"type":"image"/g)?.length, 1);
    }
    return { version: transcript(home, source)[0].version, lang, preflight, sessions: 2, prompts: hooks.length,
      requests: requests.length, selected: state.choice + 1, open: state.items.filter(i => i.status === "open").length,
      verifiedFetch: !!ref, matched };
  } finally {
    if (engine && engine.exitCode === null) {
      const closed = once(engine, "close");
      engine.kill();
      await closed;
    }
    mock.close();
    mock.closeAllConnections();
    if (!keep) temp.remove();
  }
}
if (isEntryPoint(import.meta.url)) {
  const lang = process.argv.includes("--lang") ? process.argv[process.argv.indexOf("--lang") + 1] : "zh";
  assert(lang === "zh" || lang === "en");
  console.log(await probe(lang, process.argv.includes("--preflight"), process.argv.includes("--keep")));
}
