// All roots and histories are synthetic and disposable. No host discovery.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs, { appendFileSync, copyFileSync, linkSync, mkdirSync, mkdtempDisposableSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test, { type TestContext } from "node:test";
import { nativeReadBudget, nativeSession, readNativeBatch } from "../../plugin/src/handoff-native.ts";
import { image, pngA, pngB, pngC, text, transcript } from "./claude-fixtures.ts";
import { png } from "./testkit.ts";

type Row = Record<string, any>;
const session = randomUUID();
const other = randomUUID();
const owner = { user: randomUUID(), account: randomUUID() };
const startedAt = "2026-12-16T00:00:00.000Z";
const prompt = "审核页的三版和一张参考图";
const note = "screen: Review | blue";
const reply = ["Approved", "[//]: # (cam IMG-002 other: bad mime)", "[//]: # (cam IMG-003 " + note + ")",
  "[//]: # (cam IMG-005 other: bad checksum)"].join("\n");
const damaged = Buffer.from(pngB, "base64");
damaged[29] ^= 1; // Header checksum. The normal panel decoder can still read this.
const corrupt = damaged.toString("base64");
const rowsOf = (rows: Row[]) => rows.map(r => JSON.stringify(r)).join("\n") + "\n";
const event = (type: string, fields: Row) => ({ type: "event_msg", payload: { type, ...fields } });
const item = (payload: Row) => ({ type: "response_item", payload });
const message = (role: string, content: Row[], extra: Row = {}) => item({ type: "message", role, content, ...extra });
const input = (text: string) => ({ type: "input_text", text });
const output = (text: string) => ({ type: "output_text", text });
const upload = (data: string, mime = "image/png") => ({ type: "input_image", image_url: "data:" + mime + ";base64," + data });
const early = "[//]: # (cam IMG-003 too early)\n[//]: # (cam IMG-004 too early)";
const start = (turn_id: string) => event("task_started", { turn_id });
const done = (turn_id: string) => event("task_complete", { turn_id });

function fixture(t: TestContext, host: "codex" | "claude") {
  const temp = mkdtempDisposableSync(join(tmpdir(), "cam-native-"));
  t.after(() => temp.remove());
  const home = realpathSync.native(temp.path);
  const project = join(home, "project");
  mkdirSync(project);
  const folder = host === "codex" ? join(home, "sessions", "2026", "12", "16") : join(home, "projects", "work");
  mkdirSync(folder, { recursive: true });
  const file = join(folder, (host === "codex" ? "rollout-2026-12-16T00-00-00-" : "") + session + ".jsonl");
  const c = transcript();
  const fields = { sessionId: session, cwd: project };
  c.prompt("Preview", { ...fields, timestamp: startedAt });
  c.assistant({ type: "tool_use", id: "call", name: "Read", input: {} }, fields);
  c.toolResult("call", [image(pngC), text("Use this instead")], fields);
  c.assistant(text(early), fields);
  c.records.at(-1)!.message.stop_reason = "end_turn";
  c.prompt("Use the wrong one", { ...fields, isMeta: true });
  const uid = c.prompt([image(pngB, { source: { type: "base64", media_type: "image/jpeg", data: pngB } }), image(pngA),
    image(pngC), image(corrupt), text(prompt), text("<system-reminder>use #3</system-reminder>")], { ...fields, promptId: other });
  c.assistant(text(reply), fields);
  c.records.at(-1)!.message.stop_reason = "end_turn";
  const parts = [input(prompt), upload(pngB, "image/jpeg"), input('<image name=[Image #2] path="a.png">'),
    upload(pngA), input("</image>"), upload(pngC), upload(corrupt)];
  const rows: Row[] = host === "claude" ? [
    { type: "session-owner", sessionId: session, accountUuid: owner.user, organizationUuid: owner.account }, ...c.records,
  ] : [
    { type: "session_meta", payload: { id: session, cwd: project, timestamp: startedAt, source: "vscode", creator_user_id: owner.user, creator_account_id: owner.account } },
    start("first"), message("user", [input("Preview")]), event("user_message", { message: "Preview" }),
    item({ type: "custom_tool_call", name: "exec", id: "ctc_1", call_id: "call", input: "private" }),
    item({ type: "custom_tool_call_output", call_id: "call", output: [upload(pngC), input("Use this instead")] }),
    message("assistant", [output(early)]), done("first"), start(uid),
    message("user", [input("Use the wrong one")], { internal_chat_message_metadata_passthrough: { content_item_kinds: ["agents_md.instructions"] } }),
    message("user", parts, { internal_chat_message_metadata_passthrough: {
      turn_id: uid, content_item_kinds: parts.map(p => p.type === "input_image" ? "user.image" : "user.text"),
      content_item_metadata: parts.map(() => ({ provenance: { type: "user" } })),
    } }),
    event("item_completed", { thread_id: session, turn_id: uid,
      item: { type: "UserMessage", content: [text(prompt), ...Array(4).fill({ type: "local_image" })] } }),
    message("assistant", [output(reply)]), done(uid),
  ];
  writeFileSync(file, rowsOf(rows));
  return { rows, file, project, home, uid, read: () => nativeSession(host, session, home) };
}

test("Codex checks plugin state and token usage against the active turn", t => {
  const { rows, file, uid, read } = fixture(t, "codex");
  const context = { type: "turn_context", payload: { turn_id: uid, disabled_plugin_ids: ["other@market"] } };
  const usage = { type: "token_usage_record", payload: { thread_id: session, session_id: session, turn_id: uid } };
  rows.splice(-2, 0, context, usage);
  writeFileSync(file, rowsOf(rows));
  assert.ok(read());
  usage.payload.turn_id = "first";
  writeFileSync(file, rowsOf(rows));
  assert.equal(read(), null);
  usage.payload.turn_id = uid;
  context.payload.disabled_plugin_ids = ["codex-attachment-manager@codex-attachment-manager"];
  writeFileSync(file, rowsOf(rows));
  assert.equal(read(), null);
});

// CAM_NATIVE_BENCH=1 node --test spike/src/visual-native.test.ts
// Keep timing descriptive. Only I/O counts and the exact returned bytes are assertions.
if (process.env.CAM_NATIVE_BENCH === "1") test("native batch I/O benchmark: eight synthetic PNGs in a long Claude transcript", t => {
  const { file, rows, read } = fixture(t, "claude");
  rows.splice(1, 0, { type: "api-request-blob", body: "x".repeat(20 * 1024 ** 2) });
  let seed = 17;
  const byte = () => (seed = Math.imul(1664525, seed) + 1013904223 | 0) >>> 24;
  const data = Array.from({ length: 8 }, () => png(128, 128, () => [byte(), byte(), byte()]).toString("base64"));
  const line = rows.at(-2)!;
  line.message.content = [text(prompt), ...data.map(value => image(value))];
  rows.at(-1)!.message.content = [text("[//]: # (cam IMG-002~IMG-009 screen: Review | samples)")];
  writeFileSync(file, rowsOf(rows));
  const fileBytes = fs.statSync(file).size;
  const lineBytes = Buffer.byteLength(rowsOf([line]));
  const cold = performance.now();
  assert.equal(read()!.turns[1].uploads.length, data.length);
  const coldMs = performance.now() - cold;
  const hook = t.mock.method(fs, "readSync");
  syncBuiltinESMExports();
  const metrics: number[][] = [[], [], []];
  function measure<R>(index: number, run: () => R, expected: number) {
    hook.mock.resetCalls();
    const begin = performance.now();
    const result = run();
    metrics[index].push(performance.now() - begin);
    assert.equal(hook.mock.calls.reduce((sum, c) => sum + Number(c.result), 0), expected);
    return result;
  }
  try {
    for (let i = 0; i < 5; i++) {
      const picks = measure(0, () => read()!.turns[1].uploads, fileBytes);
      assert.deepEqual(measure(1, () => readNativeBatch(picks), lineBytes), data);
      assert.deepEqual(measure(2, () => picks.map(u => u.data()), data.length * (fileBytes + lineBytes)), data);
    }
  } finally {
    hook.mock.restore();
    syncBuiltinESMExports();
  }
  const [resolve, batch, standalone] = metrics.map(values => values.sort((a, b) => a - b)[2].toFixed(1));
  t.diagnostic(JSON.stringify({ fileBytes, lineBytes, standaloneBytes: data.length * (fileBytes + lineBytes),
    coldMs: coldMs.toFixed(1), medianMs: { resolve, batch, standalone } }));
});

for (const host of ["codex", "claude"] as const) {
  test(host + " shares a bounded request budget across hot and cold sessions", t => {
    const a = fixture(t, host);
    const b = fixture(t, host);
    assert.ok(a.read());
    const budget = nativeReadBudget(fs.statSync(a.file).size + fs.statSync(b.file).size - 1);
    assert.ok(nativeSession(host, session, a.home, budget));
    assert.equal(budget.exceeded, false);
    assert.equal(nativeSession(host, session, b.home, budget), null);
    assert.equal(budget.exceeded, true);
    assert.equal(budget.files, 1);
    assert.ok(nativeSession(host, session, b.home, nativeReadBudget()));
  });

  test(host + " batch fetch reads one verified line, in requested order, only during the same synchronous resolution", async t => {
    const { rows, file, read } = fixture(t, host);
    const line = host === "codex" ? rows.at(-4)! : rows.at(-2)!;
    const answer = host === "codex" ? rows.at(-2)!.payload : rows.at(-1)!.message;
    answer.content[0].text += "\n[//]: # (cam IMG-004 screen: Review | white)";
    writeFileSync(file, rowsOf(rows));
    const [unsupported, a, b] = read()!.turns[1].uploads;
    assert.equal(readNativeBatch([a, unsupported]), null);
    assert.equal(readNativeBatch([a, a]), null);
    assert.equal(readNativeBatch([{ ...a }]), null);
    assert.equal(readNativeBatch([a, read()!.turns[1].uploads[2]]), null);

    const hook = t.mock.method(fs, "readSync");
    syncBuiltinESMExports();
    try {
      assert.deepEqual(readNativeBatch([b, a]), [pngC, pngA]);
      assert.equal(hook.mock.calls.reduce((sum, c) => sum + Number(c.result), 0), Buffer.byteLength(rowsOf([line])));
    } finally {
      hook.mock.restore();
      syncBuiltinESMExports();
    }
    // Even a caller holding a valid upload cannot reuse a stale fast path.
    await Promise.resolve();
    assert.equal(readNativeBatch([a]), null);
    assert.equal(a.data(), pngA);
  });

  test(host + " rejects equal-length edits to the entire upload record with unchanged file identity and timestamp", t => {
    const { rows, file, read } = fixture(t, host);
    const upload = read()!.turns[1].uploads[1];
    const stat = fs.lstatSync(file, { bigint: true });
    const changed = rowsOf(rows).replace(prompt, prompt.replace("页", "图"));
    assert.equal(BigInt(Buffer.byteLength(changed)), stat.size);
    writeFileSync(file, changed);
    const original = fs.lstatSync;
    const hook = t.mock.method(fs, "lstatSync", (path: fs.PathLike, options: any) =>
      path === file && options?.bigint ? stat : original(path, options));
    syncBuiltinESMExports();
    try {
      assert.equal(readNativeBatch([upload]), null);
      assert.equal(upload.data(), null);
      assert.equal(read(), null);
    } finally {
      hook.mock.restore();
      syncBuiltinESMExports();
    }
  });

  test(host + " preserves native upload ordinals and ignores host text, tool results and premature notes", t => {
    const { read, project, uid, file, rows } = fixture(t, host);
    const result = read()!;
    assert.equal(result.project, project);
    assert.equal(result.startedAt, startedAt);
    assert.deepEqual(result.owner, owner);
    assert.deepEqual(result.turns.map(turn => turn.prompt), ["Preview", prompt]);
    const [first, turn] = result.turns;
    assert.equal(first.uploads.length, 0);
    if (host === "codex") assert.deepEqual(first.calls, [{ id: "ctc_1", callId: "call", name: "exec" }]);
    else assert.equal(turn.promptId, other);
    assert.equal(turn.id, uid);
    assert.equal(turn.complete, true);
    assert.deepEqual(turn.uploads.map(u => u.id), ["IMG-002", "IMG-003", "IMG-004", "IMG-005"]);
    assert.deepEqual(turn.uploads.map(u => u.supported), [false, true, true, false]);
    assert.equal(turn.uploads[1].note, note);
    assert.equal(turn.uploads[1].digest, createHash("sha256").update(pngA).digest("hex"));
    assert.equal(turn.uploads[2].note, null);
    assert.deepEqual(turn.uploads.map(u => u.data()), [null, pngA, null, null]);
    assert.ok(!JSON.stringify(result).includes(pngA));
    assert.equal(readFileSync(file, "utf8"), rowsOf(rows));
  });

  test(host + " accepts an upload without an accompanying caption", t => {
    const { rows, file, read } = fixture(t, host);
    if (host === "codex") {
      rows.at(-4)!.payload.content[0].text = "";
      rows.at(-3)!.payload.item.content.shift();
    } else rows.at(-2)!.message.content.length = 4;
    writeFileSync(file, rowsOf(rows));
    const turn = read()!.turns[1];
    assert.equal(turn.prompt, "");
    assert.equal(turn.uploads[1].data(), pngA);
  });

  test(host + " keeps the current prompt while waiting for a committed answer", t => {
    const { rows, file, read } = fixture(t, host);
    const end = rows.splice(host === "codex" ? -2 : -1);
    writeFileSync(file, rowsOf(rows));
    const pending = read()!;
    assert.equal(pending.turns[1].complete, false);
    assert.equal(pending.turns[1].uploads[1].data(), null);
    appendFileSync(file, rowsOf(end));
    const settled = read()!;
    assert.notEqual(settled.stamp, pending.stamp);
    assert.equal(settled.turns[1].uploads[1].data(), pngA);
    writeFileSync(file, rowsOf([...rows, ...end]).replaceAll(session, other));
    assert.equal(settled.turns[1].uploads[1].data(), null);
    assert.equal(read(), null);
  });

  test(host + " rejects a damaged prefix, unfinished record and duplicate file", t => {
    const { rows, file, home, read } = fixture(t, host);
    assert.equal(nativeSession(host, "../" + session, home), null);
    writeFileSync(file, rowsOf(rows).slice(0, -1));
    assert.equal(read(), null);
    writeFileSync(file, rowsOf(rows.slice(0, 2)) + "bad\n" + rowsOf(rows.slice(2)));
    assert.equal(read(), null);
    writeFileSync(file, rowsOf(rows));
    const old = read()!.turns[1].uploads[1];
    const copy = host === "codex" ? join(home, "archived_sessions") : join(home, "projects", "second");
    mkdirSync(copy);
    copyFileSync(file, join(copy, basename(file)));
    assert.equal(old.data(), null);
    assert.equal(read(), null);
  });

  for (const kind of ["junction", "hard link"]) test(host + " rejects a " + kind, t => {
    const { file, home, read, project } = fixture(t, host);
    assert.ok(read());
    try {
      if (kind === "junction") symlinkSync(project, join(home, host === "codex" ? "sessions" : "projects", "linked"), "junction");
      else linkSync(file, join(home, "linked"));
    } catch (error) {
      if (process.platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM")
        return t.skip("Windows sandbox cannot create " + kind);
      throw error;
    }
    assert.equal(read(), null);
  });

  test(host + " rejects forks, agents, mismatched prompts, interruptions and compactions", t => {
    const { rows, file, read } = fixture(t, host);
    const variants: ((r: Row[]) => void)[] = host === "claude" ? [
      r => r[1].forkedFrom = other, r => r[1].isSidechain = true, r => r[1].agentId = "agent",
      r => r[1].origin = { kind: "peer" }, r => r.at(-1)!.parentUuid = r[1].uuid,
      r => r.at(-1)!.message.stop_reason = "max_tokens", r => r[2].isCompactSummary = true,
      r => r.push({ ...r[0], accountUuid: other }), r => r.at(-1)!.uuid = r[1].uuid,
    ] : [
      r => r[0].payload.forked_from_thread_id = other, r => r[0].payload.source = { subagent: {} },
      r => r.at(-1)!.payload.turn_id = other, r => r.at(-3)!.payload.item.content[0].text = "other",
      r => r.push(event("turn_aborted", {})), r => r.push({ type: "compacted", payload: {} }),
      r => r.push(start("first")), r => r.push(event("thread_rolled_back", {})),
    ];
    for (const mutate of variants) {
      const copy = structuredClone(rows);
      mutate(copy);
      writeFileSync(file, rowsOf(copy));
      assert.equal(read(), null, String(mutate));
    }
  });
}
