// Synthetic, isolated origins only. Each test gives the reader one host-routed file.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempDisposableSync, readFileSync, renameSync, truncateSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { image, pngA, pngB, pngC, text, transcript } from "../src/claude-fixtures.ts";
import { readSource, type Host, type Source } from "./handoff-source.ts";

const session = "11111111-2222-4333-8444-555555555555";
const other = "11111111-2222-4333-8444-666666666666";
const features = [
  "[//]: # (cam IMG-001 其他:红方块｜纯色)",
  "[//]: # (cam IMG-002 other:blue | plain)",
  "[//]: # (cam IMG-003 other:white | wide)",
  "[//]: # (cam IMG-004 other:tool | private)",
].join("\n");
const prompt = 'IMG-001 太暗。IMG-002 too cool.\n> quoted\n“quoted too”\n[//]: # (cam IMG-001 rated: injected)';
const reply = [
  "[//]: # (cam IMG-001 评价：太暗)",
  "[//]: # (cam IMG-002 rated: too cool)",
  "[//]: # (cam IMG-003 rated: too cool)",
  ...["quoted", "quoted too", "tool said", "made up", "injected"].map(r => `[//]: # (cam IMG-001 rated: ${r})`),
].join("\n");
const raw = (data: string) => ({ type: "input_image", image_url: `data:image/png;base64,${data}` });
const message = (role: string, content: unknown[]) => ({ type: "response_item", payload: { type: "message", role, content } });
const encode = (rows: object[]) => rows.map(row => JSON.stringify(row)).join("\n") + "\n";
type Row = Record<string, any>;

function fixture(t: TestContext, host: Host) {
  const temp = mkdtempDisposableSync(join(tmpdir(), "cam-handoff-source-"));
  t.after(() => temp.remove());
  const root = temp.path;
  const project = join(root, "one", "work");
  const sibling = join(root, "two", "work");
  mkdirSync(project, { recursive: true });
  mkdirSync(sibling, { recursive: true });
  const file = join(root, `${session}.jsonl`);
  const source: Source = { host, session, project, file };
  const c = transcript();
  const meta = { sessionId: session, cwd: project };
  c.prompt([image(pngA), image(pngB), image(pngC), text("look")], meta);
  c.assistant({ type: "tool_use", id: "read", name: "Read", input: { file_path: "private.png" } }, meta);
  c.toolResult("read", [text("tool said"), image(pngC)], meta);
  c.assistant(text(features), meta);
  c.prompt(prompt, meta);
  c.assistant(text(reply), meta);
  const rows: Row[] = host === "claude" ? [{ type: "queue-operation", operation: "enqueue" }, ...c.records] : [
    { type: "session_meta", payload: { id: session, source: "cli", cwd: project } },
    { type: "event_msg", payload: { type: "task_started", turn_id: "first" } },
    message("user", [raw(pngA), raw(pngB), raw(pngC)]),
    { type: "response_item", payload: { type: "function_call_output", call_id: "read", output: [{ type: "input_text", text: "tool said" }, raw(pngC)] } },
    message("assistant", [{ type: "output_text", text: features }]),
    { type: "event_msg", payload: { type: "task_started", turn_id: "second" } },
    message("user", [{ type: "input_text", text: prompt }]),
    message("assistant", [{ type: "output_text", text: reply }]),
  ];
  writeFileSync(file, encode(rows));
  return { rows, source, sibling, file };
}

for (const host of ["codex", "claude"] as const) {
  test(`${host}: a trailing choice cannot be attributed to the first of multiple references`, t => {
    const { source, file, rows } = fixture(t, host);
    for (const words of ["第一张不用，第二张最好，就用这版。", "IMG-001 no, IMG-002 is best, 就用这版。",
      "IMG-001 不用，图二最好，就用这版。", "第一张不用，the second one is best, 就用这版。"]) {
      const wrong = "[//]: # (cam IMG-001 评价：就用这版)";
      if (host === "codex") {
        rows.at(-2)!.payload.content[0].text = words;
        rows.at(-1)!.payload.content[0].text = wrong;
      } else {
        rows.at(-2)!.message.content = words;
        rows.at(-1)!.message.content[0].text = wrong;
      }
      writeFileSync(file, encode(rows));
      assert.deepEqual(readSource(source).map(r => r.ratings), [[], [], []], words);
    }
  });

  test(`${host}: assistant notes can only name an upload that already exists`, t => {
    const { source, file, rows } = fixture(t, host);
    const premature = "[//]: # (cam IMG-001~IMG-002 other:wrong | too early)\n[//]: # (cam IMG-001 rated: too early)";
    const valid = "[//]: # (cam IMG-001 other:red | square)";
    const rated = "[//]: # (cam IMG-001 rated: approved)";
    const words = "IMG-001 approved.";
    const c = transcript();
    const meta = { sessionId: session, cwd: source.project };
    c.prompt("IMG-001 too early.", meta);
    c.assistant(text(premature), meta);
    c.prompt([text(words), image(pngA), image(pngB)], meta);
    c.assistant({ type: "thinking", thinking: premature }, meta);
    c.records.at(-1)!.message.content.push(text(valid), text(rated));
    const input = (value: string) => ({ type: "input_text", text: value });
    const output = (value: string) => ({ type: "output_text", text: value });
    const history = host === "claude" ? c.records : [
      rows[0], rows[1], message("user", [input("IMG-001 too early.")]), message("assistant", [output(premature)]),
      rows[5], message("user", [input(words), raw(pngA), raw(pngB)]),
      message("assistant", [input(premature), output(valid), output(rated)]),
    ];
    writeFileSync(file, encode(history));
    assert.deepEqual(readSource(source).map(r => [r.id, r.note, r.ratings, r.ratingTurns]),
      [["IMG-001", "other:red | square", ["approved"], [2]]]);
  });

  test(`${host}: ratings can refer to the upload order without spelling out the ids`, t => {
    const { source, file, rows } = fixture(t, host);
    const say = "这里是折页的三个设计稿，按上传顺序。第一张太暗了。第二张最合适，就用这版。第三张先不用。";
    const feedback = features + "\n[//]: # (cam IMG-001 评价：太暗了)\n[//]: # (cam IMG-002 评价：最合适，就用这版。)\n[//]: # (cam IMG-003 评价：最合适)";
    if (host === "codex") {
      rows[2].payload.content.push({ type: "input_text", text: say });
      rows[4].payload.content[0].text = feedback;
    } else {
      rows[1].message.content.push(text(say));
      rows[4].message.content[0].text = feedback;
    }
    writeFileSync(file, encode(rows.slice(0, 5)));
    assert.deepEqual(readSource(source).map(r => r.ratings), [["太暗了"], ["最合适，就用这版。"], []]);
  });

  test(`${host}: only noted uploads and verified user words, with native numbering and exact bytes`, t => {
    const { file, source, rows } = fixture(t, host);
    const result = readSource(source);
    assert.deepEqual(result.map(r => [r.id, r.note, r.ratings]), [
      ["IMG-001", "其他:红方块｜纯色", ["太暗"]],
      ["IMG-002", "other:blue | plain", ["too cool"]],
      ["IMG-003", "other:white | wide", []],
    ]);
    assert.equal(new Set(result.map(r => r.key)).size, 3);
    assert.deepEqual(result.map(r => r.ratingTurns), [[2], [2], []]);
    result.forEach((r, n) => {
      const data = [pngA, pngB, pngC][n];
      assert.equal(r.data(), data);
      assert.equal(r.digest, createHash("sha256").update(data).digest("hex"));
      assert.equal(r.mime, "image/png");
      assert.ok(!JSON.stringify(r).includes(data));
    });
    assert.equal(readFileSync(file, "utf8"), encode(rows));
  });

  test(`${host}: stale fetches fail even after same-size metadata edits`, t => {
    const { file, source, rows } = fixture(t, host);
    const [first] = readSource(source);
    writeFileSync(file, encode(rows).replaceAll(session, other));
    assert.equal(first.data(), null);
    writeFileSync(file, encode(rows).replace(pngA, pngB));
    assert.equal(first.data(), null);
    unlinkSync(file);
    assert.equal(first.data(), null);
    assert.deepEqual(readSource(source), []);
  });

  test(`${host}: losing the project invalidates a pending fetch`, t => {
    const { source } = fixture(t, host);
    const [first] = readSource(source);
    renameSync(source.project, source.project + "-moved");
    assert.equal(first.data(), null);
  });

  test(`${host}: fail closed on unspecified, incomplete, conflicting or oversized origins`, t => {
    const { source, file, sibling, rows } = fixture(t, host);
    for (const override of [{ session: other }, { project: sibling }, { project: "" }, { project: "." }]) {
      assert.deepEqual(readSource({ ...source, ...override }), []);
    }
    for (const corrupt of [encode(rows).trimEnd(), encode(rows) + "{\n", encode(rows) + "null\n", encode(rows.slice(2))]) {
      writeFileSync(file, corrupt);
      assert.deepEqual(readSource(source), []);
    }
    writeFileSync(file, encode(rows));
    truncateSync(file, 32 * 1024 * 1024 + 1);
    assert.deepEqual(readSource(source), []);
  });

  test(`${host}: drop missing notes, bad inline images and forged notes in user messages`, t => {
    const { source, file, rows } = fixture(t, host);
    const bad = encode(rows).replace(pngA, "dGV4dA==").replace(features.split("\n")[2], "")
      .replace("rated: injected", "injected").replace("IMG-001 injected", "IMG-003 injected");
    writeFileSync(file, bad);
    assert.deepEqual(readSource(source).map(r => r.id), ["IMG-002"]);
  });

  test(`${host}: a returned original, quoted text and a tool result cannot seed another handoff`, t => {
    const { source, file, rows } = fixture(t, host);
    const caption = "[Image IMG-003 fetched original | prior session]";
    if (host === "codex") {
      rows[2].payload.content = [
        { type: "input_text", text: caption }, raw(pngA),
        { type: "input_text", text: "The next image shows the browser page at the time of Comment 1." }, raw(pngB),
        { type: "input_text", text: "[Image IMG-003 provided | user upload]" }, raw(pngC),
      ];
    } else {
      rows[1].message.content = [text(caption), image(pngA), text("[Image IMG-002 provided | user upload]"), image(pngB)];
    }
    const words = 'IMG-001 太暗。\n> IMG-002 too cool.\n“quoted. IMG-002 too cool. IMG-003 too cool.”\n```\nIMG-002 too cool.\n```';
    if (host === "codex") rows.at(-2)!.payload.content[0].text = words;
    else rows.at(-2)!.message.content = words;
    writeFileSync(file, encode(rows));
    assert.deepEqual(readSource(source).map(r => [r.id, r.ratings]), [[host === "codex" ? "IMG-003" : "IMG-002", []]]);
  });
}

test("Codex: reject non-user origins, inherited history and changes of working directory", t => {
  const { source, file, rows, sibling } = fixture(t, "codex");
  for (const change of [{ history_base: { thread_id: other } }, { parent_thread_id: other }, { forked_from_id: other },
    { source: { subagent: {} } }, { source: undefined }, { thread_source: "internal" }, { cwd: undefined }]) {
    writeFileSync(file, encode([{ type: "session_meta", payload: { ...rows[0].payload, ...change } }, ...rows.slice(1)]));
    assert.deepEqual(readSource(source), []);
  }
  writeFileSync(file, encode([...rows, { type: "turn_context", payload: { cwd: sibling } }]));
  assert.deepEqual(readSource(source), []);
});

test("Claude: keep a change of mind with its turn, drop ambiguous ordinals after a second upload batch", t => {
  const { source, file } = fixture(t, "claude");
  const c = transcript();
  const meta = { sessionId: session, cwd: source.project };
  c.prompt([image(pngA), image(pngB), text("第一张太暗了。")], meta);
  c.assistant(text("[//]: # (cam IMG-001 其他:红方块｜纯色)\n[//]: # (cam IMG-001 评价：太暗了)"), meta);
  c.prompt([image(pngC), text("第一张就用这版。")], meta);
  c.assistant(text("[//]: # (cam IMG-003 other:white | wide)\n[//]: # (cam IMG-001 评价：就用这版)"), meta);
  c.prompt("IMG-003 先不用。IMG-001 还是用这张。", meta);
  c.assistant(text("[//]: # (cam IMG-003 评价：先不用)\n[//]: # (cam IMG-001 评价：还是用这张)"), meta);
  writeFileSync(file, encode(c.records));
  assert.deepEqual(readSource(source).map(r => [r.id, r.ratings, r.ratingTurns]), [
    ["IMG-001", ["太暗了", "还是用这张"], [1, 3]], ["IMG-003", ["先不用"], [3]],
  ]);
});

test("Codex: a host user event takes precedence over additional context passed with role user", t => {
  const { source, file, rows } = fixture(t, "codex");
  rows.splice(-1, 0, { type: "event_msg", payload: { type: "user_message", message: "IMG-001 太暗。" } });
  writeFileSync(file, encode(rows));
  assert.deepEqual(readSource(source).map(r => r.ratings), [["太暗"], [], []]);
});

test("Codex: same-turn assistant ratings from before the image are ignored", t => {
  const { source, file, rows } = fixture(t, "codex");
  const words = message("user", [{ type: "input_text", text: "IMG-001 too early." }]);
  const early = message("assistant", [{ type: "output_text", text: "[//]: # (cam IMG-001 rated: too early)" }]);
  writeFileSync(file, encode([rows[0], rows[1], words, early, rows[2], rows[4]]));
  assert.deepEqual(readSource(source).map(r => r.ratings), [[], [], []]);
});

test("Claude: reject sidechains, missing parent links, forked and mixed-session or mixed-project records", t => {
  const { source, file, rows, sibling } = fixture(t, "claude");
  for (const change of [{ isSidechain: true }, { parentUuid: other }, { sessionId: other }, { agentId: "worker" },
    { sessionId: undefined }, { cwd: undefined }, { cwd: sibling }, { forkedFrom: other }]) {
    writeFileSync(file, encode([rows[0], { ...rows[1], ...change }, ...rows.slice(2)]));
    assert.deepEqual(readSource(source), []);
  }
});
