// End-to-end transcript and reader tests. No media fixtures or external files.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { nativeRequest, requestIdentity, rewriteBody } from "../../plugin/src/adapters/codex/engine.ts";
import { WsTurn } from "../../plugin/src/adapters/codex/ws.ts";
import { logToolFor } from "../../plugin/src/adapters/codex/tool-logs.ts";
import { nativeToolFor } from "../../plugin/src/adapters/codex/native-reader.ts";
import { readNativeAudio } from "../../plugin/src/adapters/codex/native-audio.ts";
import { rewriteWsInput } from "../../plugin/src/adapters/codex/ws-input.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { line, red, startThread, THREAD, turn } from "./testfixtures.ts";

type Row = Record<string, any>;
const text = (text: string) => ({ type: "input_text", text });
const audio = (n: number) => {
  const header = Buffer.from("52494646a402000057415645666d74201000000001000100803e0000007d0000020010006461746180020000", "hex");
  return { type: "input_audio", audio_url: "data:audio/wav;base64," + Buffer.concat([header, Buffer.alloc(640, n)]).toString("base64") };
};
const ask = (id: string) => ({ type: "message", role: "user", id, content: [text("listen " + id)] });
const action = (id: string) => ({ type: "custom_tool_call", name: "exec", id: "ctc_" + id, call_id: id, input: "text(1)" });
const result = (id: string, ...parts: Row[]) => ({ type: "custom_tool_call_output", id: "out_" + id, call_id: id, output: parts });
const reply = (id: string) => ({ type: "message", role: "assistant", id, content: [{ type: "output_text", text: "done" }] });
const setup = (id: string) => turn(id) + line("turn_context", { turn_id: id, disabled_plugin_ids: [] });
const entries = (...items: Row[]) => items.map(item => line("response_item", item)).join("");
const compact = (...replacement_history: Row[]) => line("compacted", { replacement_history });
const ids = (input: Row[]): string[] => JSON.stringify(input).match(/AUD-\d+-\d+-[a-f0-9]{24}/g) ?? [];
const tool = nativeToolFor("en");
const tools = [{ type: "function", name: tool.name, parameters: tool.inputSchema }];
const selection = { threadId: THREAD, unchecked: {}, auto: true, autoSince: "now" };
function session(t: TestContext, history: string, meta = {}) {
  const temp = mkdtempDisposableSync(join(tmpdir(), "cam-native-"));
  t.after(() => temp.remove());
  const sessions = join(temp.path, "sessions"), dir = join(temp.path, "selection");
  const file = startThread(sessions, THREAD, meta, 0, setup("first") + history);
  writeSelection(selection, dir);
  const send = (input: Row[], turnId = "first", more = {}, limit?: number) => {
    const before = readFileSync(file), raw = Buffer.from(JSON.stringify({ model: "synthetic-audio", input, tools, ...more }));
    const { body, report } = rewriteBody(raw, undefined, THREAD, sessions, dir, turnId, null, undefined,
      limit === undefined ? {} : { replayBudget: { dir, limit, stage() {} } });
    assert.ok(before.equals(readFileSync(file)));
    if (report.nativeAudio && !report.images) assert.equal(report.nativeAudio.savedBytes, raw.length - body.length);
    return { input: JSON.parse(body.toString()).input as Row[], report, raw, body };
  };
  const read = (id: string, which = "fetch", turn = "first", saved = selection) =>
    readNativeAudio(sessions, dir, saved, turn, { id }, "ctc_" + which, "nested");
  return { file, sessions, dir, send, read };
}

const play = (id: string, ...samples: number[]) => [action(id), result(id, ...samples.map(audio))];
const heard = (input: Row[]) => input.flatMap(item => Array.isArray(item.output)
  ? item.output.filter((part: Row) => part.type === "input_audio").map((part: Row) => part.audio_url) : []);
const sounds = (...samples: number[]) => samples.map(n => audio(n).audio_url);
const source = [ask("q"), ...play("original", 1, 2, 3, 4), action("pause"), result("pause", text("notes"))];

test("alternating replay prefixes keep one copy per clip without advertising another read", t => {
  const sequence = Array.from({ length: 12 }, (_, i) => play("r" + i, ...(i % 2 ? [1] : [2, 3])));
  const all = [...source, ...sequence.flat()];
  const { send, read } = session(t, entries(...all, action("fetch")));
  const originals = ids(send(source).input);
  for (let i = 0; i < sequence.length; i++) {
    const prefix = all.slice(0, source.length + 2 * (i + 1));
    const out = send(prefix);
    assert.deepEqual(heard(out.input), i === 0 ? sounds(2, 3) : i % 2 ? sounds(2, 3, 1) : sounds(1, 2, 3));
    assert.deepEqual(out.input.at(-1), prefix.at(-1));
    assert.deepEqual(ids(out.input).slice(0, 4), originals);
    assert.equal(JSON.stringify(out.input).match(/cam_read_audio/g)?.length, i ? 1 : 2); // absent originals only
    assert.ok(send(prefix, "first", {}, 1_000_000).body.equals(out.body));
  }
  assert.equal(read(originals[1])?.data, sounds(2)[0].split(",")[1]);
});

test("three-way comparisons expire on the next non-audio result, user input or turn", t => {
  const run = [...source, ...play("one", 1), ...play("two", 2), ...play("three", 3), ...play("four", 4)];
  const textOnly = [action("later"), result("later", text("done"))];
  const restart = [...play("new", 1), ask("steer"), ...play("again", 2)];
  const next = [ask("next"), ...play("last", 3)];
  const { send } = session(t, entries(...run, ...textOnly, ...restart) + setup("later") + entries(...next));
  assert.deepEqual(heard(send(run).input), sounds(2, 3, 4));
  const done = send([...run, ...textOnly]);
  assert.deepEqual(heard(done.input), []);
  assert.equal(JSON.stringify(done.input).match(/cam_read_audio/g)?.length, 4); // one per distinct clip
  assert.deepEqual(heard(send([...run, ...textOnly, ...restart]).input), sounds(2));
  assert.deepEqual(heard(send([...run, ...textOnly, ...restart, ...next], "later").input), sounds(3));
});

test("no partial group, false duplicate, failed call or invalid result can extend a comparison", t => {
  const prior = [...source, ...play("pair", 1, 2)];
  for (const [tail, expected] of [
    [play("overlap", 2, 3), sounds(2, 3)],
    [play("same", 1, 2), sounds(1, 2)],
    [play("different", 5), sounds(5)],
    [[{ ...action("bad"), isError: true }, result("bad", audio(3)), ...play("last", 4)], sounds(3, 4)],
  ] as const) {
    const input = [...prior, ...tail];
    const { send } = session(t, entries(...input));
    assert.deepEqual(heard(send(input).input), expected);
  }
  const input = [...prior, ...play("last", 3)];
  const { send } = session(t, entries(...input));
  const altered = input.with(-1, result("last", audio(6)));
  const sent = send(altered);
  assert.deepEqual(heard(sent.input), sounds(6));
  assert.doesNotMatch(sent.body.toString(), /相同原声|same audio/);
});

test("comparison headroom includes the manifest, drops whole groups, and corrects copy labels", t => {
  const cut = { type: "compaction", id: "cut" };
  const replay = [...play("pair", 1, 2), ...play("last", 3)];
  const input = [cut, ...replay];
  const { send } = session(t, entries(...source) + compact(cut) + entries(...replay));
  const full = send(input);
  assert.deepEqual(heard(full.input), sounds(1, 2, 3));
  assert.equal(full.report.nativeAudio.listed, 4);
  assert.equal(full.body.toString().match(/本次已附相同原声|same audio attached/g)?.length, 3);
  assert.deepEqual(send(input, "first", {}, full.body.length).body, full.body);
  const tight = send(input, "first", {}, full.body.length - 1);
  assert.deepEqual(heard(tight.input), sounds(3));
  assert.equal(tight.body.toString().match(/本次已附相同原声|same audio attached/g)?.length, 1);
  assert.match(tight.body.toString(), /此前已附，本次未附|previously attached, not attached now/);
  assert.doesNotMatch(tight.body.toString(), /避免|avoid alternating replays/);
  assert.ok(tight.body.length < full.body.length);
});

test("identical clips in a compacted list keep their own readable IDs and cite the first entry", t => {
  const first = [ask("q"), ...play("one", 1, 2, 2), ...play("two", 2), action("notes"), result("notes", text("done"))];
  const cut = { type: "compaction", id: "cut" };
  const tail = play("other-tool", 2);
  const { send, read } = session(t, entries(...first) + compact(cut) + entries(...tail, action("fetch")));
  const originals = ids(send(first).input);
  assert.equal(new Set(originals).size, 4);
  for (const input of [[cut], [cut, ...tail]]) {
    const listed = send(input).input;
    assert.deepEqual(ids(listed), originals);
    const manifest = listed.find(item => item.role === "developer")!.content[0].text;
    const rows = manifest.split("\n").slice(1);
    assert.equal(rows.length, 4);
    for (const [i, id] of originals.entries()) {
      assert.ok(rows[i].startsWith(`#${i + 1} ${id} `));
      assert.equal(/与清单第 2 项相同|same as entry #2/.test(rows[i]), i >= 2);
      assert.equal(/本次已附相同原声|same audio attached now/.test(rows[i]), i > 0 && input.length > 1);
      assert.doesNotMatch(rows[i], /cam_read_audio|避免|回听|replay|avoid/i);
    }
  }
  assert.deepEqual(originals.map(id => read(id)?.data), sounds(1, 2, 2, 2).map(url => url.split(",")[1]));
});

test("extra audio only uses space left after image labels", t => {
  const image = { type: "input_image", image_url: "data:image/png;base64," + red.toString("base64") };
  const input = [...source, action("pic"), result("pic", image), ...play("pair", 1, 2), ...play("last", 3)];
  const { send } = session(t, entries(...input));
  const full = send(input, "first", {}, 1_000_000);
  assert.ok(full.body.length > full.raw.length - full.report.nativeAudio.savedBytes);
  const tight = send(input, "first", {}, full.body.length - 1);
  assert.deepEqual(heard(tight.input), sounds(3));
  assert.deepEqual(heard(full.input), sounds(1, 2, 3));
  assert.ok(tight.body.includes(image.image_url));
});

test("a retry uses its own cutoff, and a replay is a fresh audio occurrence even for identical samples", t => {
  const first = [ask("q"), action("a"), result("a", text("A"), audio(1), text("B"), audio(2))];
  const follow = [...first, action("more"), result("more", text("ok"))];
  const repeat = [...follow, action("fetch"), result("fetch", audio(1))];
  const next = [...repeat, reply("done"), ask("again")];
  const { send, read } = session(t, entries(...repeat, reply("done")) + setup("later") + entries(ask("again"), action("second")));
  assert.deepEqual(send(first).input, first);
  const after = send(follow);
  const [a,b] = ids(after.input);
  assert.equal(ids(after.input).length, 2);
  assert.deepEqual(send(follow).body, after.body);
  const again = send(repeat);
  assert.deepEqual(ids(again.input), [a,b]);
  assert.deepEqual(again.input.at(-1), repeat.at(-1));
  const retired = ids(send(next, "later").input);
  assert.deepEqual(retired.slice(0, 2), [a,b]);
  assert.equal(new Set(retired).size, 3);
  assert.equal(read(a, "second", "later")?.data, audio(1).audio_url.split(",")[1]);
  assert.equal(read(b, "second", "later")?.data, audio(2).audio_url.split(",")[1]);
  assert.equal(read(a, "second", "later", { ...selection, autoSince: "changed" }), undefined);
  assert.throws(() => read(a, "fetch", "first"));
});

for (const type of ["compaction", "context_compaction"]) {
  test(type + " exposes missing audio by its original ID without reinserting audio or crossing an invocation", t => {
    const first = [ask("q"), action("a"), result("a", audio(1)), action("b"), result("b", audio(2))];
    const cut = { type, id: "cut" };
    const { send, read, sessions, dir } = session(t, entries(...first) + compact(cut) + entries(action("fetch")));
    const before = ids(send(first).input);
    assert.equal(before.length, 1);
    const next = send([cut]);
    const refs = ids(next.input);
    assert.equal(refs.length, 2);
    assert.equal(refs[0], before[0]);
    assert.equal(next.input[0].id, "cut");
    assert.equal(next.input[1].role, "developer");
    assert.equal(next.report.nativeAudio.listed, 2);
    assert.equal(read(refs[1])?.data, audio(2).audio_url.split(",")[1]);
    assert.equal(read(refs[1], "a"), undefined);
    assert.equal(ids(send([{ ...cut, id: "wrong" }]).input).length, 0);
    if (type === "compaction") {
      const ws = rewriteWsInput(JSON.stringify({ type: "response.create", input: [cut], tools }),
        { threadId: THREAD, turnId: "first", sessionsDir: sessions, dir });
      assert.ok(ws.ok);
      assert.deepEqual(ids(JSON.parse(ws.text).input), refs);
    }
  });
}

test("a local summary anchors the audio list after the verified user message", t => {
  const message = "Earlier recording retained for review.";
  const summary = { type: "message", role: "user", content: [text(message)] };
  const before = [ask("q"), action("a"), result("a", audio(1)), reply("done")];
  const { send, read } = session(t, entries(...before) +
    line("compacted", { message, replacement_history: [summary] }) + entries(action("fetch")));
  const listed = send([summary]).input;
  assert.deepEqual(listed[0], summary);
  assert.equal(listed[1]?.role, "developer");
  assert.equal(ids(listed).length, 1);
  assert.equal(read(ids(listed)[0])?.data, audio(1).audio_url.split(",")[1]);
  assert.deepEqual(ids(send([{ ...summary, content: [text("different")] }]).input), []);
});

test("a full socket frame cannot expose the audio list under a conflicting owner", async t => {
  const cut = { type: "compaction", id: "cut" };
  const { sessions, dir } = session(t, entries(ask("q"), action("a"), result("a", audio(1))) + compact(cut));
  const main = { thread_id: THREAD, turn_id: "first" };
  async function list(header: Row, frame: Row) {
    const headers = { "x-codex-turn-metadata": JSON.stringify({ ...main, ...header }) };
    const native = nativeRequest(headers, requestIdentity(headers));
    const socket = new WsTurn({ threadId: THREAD, sessionsDir: sessions, dir, native });
    const client_metadata = { ...main, "x-codex-turn-metadata": JSON.stringify({ ...main, ...frame }) };
    const request = { type: "response.create", client_metadata, input: [cut], tools };
    const sent = await socket.prepare(Buffer.from(JSON.stringify(request)));
    return ids(JSON.parse(sent.data.toString()).input);
  }
  assert.equal((await list({}, {})).length, 1);
  const resumed = { turn_trigger: "resume_interrupted_task" };
  assert.deepEqual(await list(resumed, resumed), await list({}, {}));
  const edited = { turn_trigger: "edit_user_message" };
  assert.deepEqual(await list(edited, edited), await list({}, {}));
  assert.deepEqual(await list(edited, { ...edited, root_turn_id: "other" }), []);
  assert.deepEqual(await list(resumed, { ...resumed, agent_path: "/root/child" }), []);
  for (const conflict of [{ agent_path: "/root/child" }, { root_turn_id: "other" }, { turn_trigger: "composer_predictions" }]) {
    assert.deepEqual(await list(conflict, {}), []);
    assert.deepEqual(await list({}, conflict), []);
  }
});

test("audio manifest consumes the same replay budget as historical tool output", t => {
  const cut = { type: "context_compaction", id: "cut" };
  const log = logToolFor("en");
  const call = { type: "function_call", call_id: "layout", name: "inspect_layout", arguments: "{}" };
  const output = { type: "function_call_output", call_id: "layout", output: "row data\n".repeat(1500) };
  const tail = [call, output, action("later"), result("later", text("done"))];
  const { sessions, dir } = session(t, entries(ask("q"), action("a"), result("a", audio(1))) + compact(cut) + entries(...tail));
  const body = Buffer.from(JSON.stringify({ input: [cut, ...tail], tools: [...tools,
    { type: "function", name: log.name, parameters: log.inputSchema }] }));
  const send = (limit: number) => rewriteBody(body, undefined, THREAD, sessions, dir, "first", null, undefined,
    { replayBudget: { dir, limit, stage() {} } });
  const full = send(1_000_000);
  assert.equal(full.report.nativeAudio.listed, 1);
  assert.deepEqual(send(full.body.length).body, full.body);
  const tight = send(full.body.length - 1);
  assert.equal(tight.report.omittedLogs, 1);
  assert.ok(tight.body.length < full.body.length);
  assert.deepEqual(ids(JSON.parse(tight.body.toString()).input), ids(JSON.parse(full.body.toString()).input));
});

test("a user upload matches a unique turn when the host strips its message ID", t => {
  const upload = { type: "message", role: "user", content: [text("listen"), audio(1)],
    internal_chat_message_metadata_passthrough: { turn_id: "first" } };
  const named = { ...upload, id: "question" };
  const cut = { type: "compaction", id: "cut" };
  const next = [action("a"), result("a", text("ok"))];
  for (const [original, retained] of [[named, upload], [upload, named]]) {
    const { send, read } = session(t, entries(original, ...next) + compact(retained, cut) + entries(action("fetch")));
    const before = ids(send([original, ...next]).input);
    assert.equal(before.length, 1);
    assert.deepEqual(ids(send([retained, ...next]).input), before);
    assert.deepEqual(send([retained, cut]).input, [retained, cut]);
    const missing = send([cut]);
    assert.deepEqual(ids(missing.input), before);
    assert.equal(read(before[0])?.data, audio(1).audio_url.split(",")[1]);
  }
});

test("conflicting or ambiguous user identities leave retained audio intact and out of the manifest", t => {
  const upload = { type: "message", role: "user", content: [text("listen"), audio(1)],
    internal_chat_message_metadata_passthrough: { turn_id: "first" } };
  const named = { ...upload, id: "question" }, second = { ...upload, id: "second" };
  const cut = { type: "compaction", id: "cut" };
  const next = [action("a"), result("a", text("ok"))];
  for (const [original, retained] of [
    [[named], [second]], [[named, second], [upload]], [[named], [upload, upload]],
    [[upload], [named, second]], [[upload, named], [upload]],
    [[named], [{ type: "message", role: "user", content: upload.content }]],
  ]) {
    const { send } = session(t, entries(...original, ...next) + compact(...retained, ...next, cut));
    const wire = [...retained, ...next, cut];
    assert.deepEqual(send(wire).input, wire);
  }
});

test("media-only trims retain the original part order, survive a second trim, and never hide the newest result", t => {
  const first = [ask("q"), action("old"), result("old", text("1"), audio(1), text("2"), audio(2))];
  const trimmed = [first[0], first[1], result("old", text("1"), text("2"), audio(2))];
  const latest = [action("new"), result("new", audio(3))];
  const next = [...trimmed, ...latest];
  const { send, read } = session(t, entries(...first) + compact(...trimmed) + entries(...latest) +
    compact(...next) + entries(action("fetch")));
  const once = send(trimmed);
  assert.deepEqual(once.input.at(-1), trimmed.at(-1));
  const twice = send(next);
  assert.equal(twice.report.nativeAudio.omitted, 1);
  assert.equal(twice.report.nativeAudio.listed, 1);
  assert.deepEqual(twice.input.at(-1), latest.at(-1));
  const refs = ids(twice.input);
  assert.equal(refs[0], ids(once.input)[0]);
  assert.deepEqual(refs.map(id => read(id)?.data), [1,2].map(n => audio(n).audio_url.split(",")[1]));
});

test("missing capability, bad pairs, altered samples, protected video, and disabled turns keep original audio", t => {
  const good: Row[] = [ask("q"), action("a"), result("a", audio(1)), action("b"), result("b", text("ok"))];
  const { send, file } = session(t, entries(...good));
  for (const extra of [{ tools: [] }, { previous_response_id: "other" }, { tool_choice: "none" }])
    assert.deepEqual(send(good, "first", extra).input, good);
  for (const bad of [
    good.with(1, { ...action("a"), input: "other" }),
    good.with(2, result("a", audio(3))),
    good.with(2, { ...result("a", audio(1)), signature: "opaque" }),
    good.with(3, { ...action("b"), status: "incomplete" }),
    [...good, action("a")],
  ]) assert.deepEqual(send(bad).input, bad);
  const mixed = good.with(2, result("a", audio(1), { type: "input_image", image_url: "data:image/png;base64,AQID" }));
  assert.equal(session(t, entries(...mixed)).send(mixed).report.nativeAudio, undefined);
  const bad = good.with(2, result("a", audio(1), { type: "input_audio", audio_url: "data:audio/wav;base64,AQID" }));
  assert.deepEqual(session(t, entries(...bad)).send(bad).input, bad);
  assert.equal(session(t, entries(...good), { parent_thread_id: "other" }).send(good).report.nativeAudio, undefined);
  assert.equal(session(t, entries(...good), { agent_path: "/root/worker" }).send(good).report.nativeAudio, undefined);
  const tail = [action("c"), result("c", text("ok"))];
  appendFileSync(file, line("turn_context", { turn_id: "first", disabled_plugin_ids: ["codex-attachment-manager"] }) + entries(...tail));
  assert.deepEqual(send([...good, ...tail]).input, [...good, ...tail]);
});

test("stale audio IDs cannot read replacement content, a different task or a later scope", t => {
  const input = [ask("q"), action("a"), result("a", audio(1)), action("b"), result("b", text("ok"))];
  const { file, send, read } = session(t, entries(...input, action("fetch")));
  const [id] = ids(send(input).input);
  assert.ok(read(id));
  assert.equal(read(id, "fetch", "first", { ...selection, auto: false }), undefined);
  assert.equal(read(id + "a"), undefined);
  writeFileSync(file, readFileSync(file, "utf8").replace(audio(1).audio_url, audio(2).audio_url));
  assert.equal(read(id), undefined);
});

const resume = { turn_id: "resume", root_turn_id: "resume" };
const resumedTask = (extra = {}) => line("event_msg", { type: "task_started", ...resume,
  turn_attribution: { ...resume, turn_trigger: "resume_interrupted_task", ...extra } });
const resumeContext = (extra = {}) => line("turn_context", { ...resume, disabled_plugin_ids: [], ...extra });
const notice = { type: "message", role: "developer", id: "startup", internal_chat_message_metadata_passthrough: resume,
  content: [text("<tools>\nDeferred tool namespaces:\n- mcp__codex_attachment_manager\n</tools>")] };
const update = { type: "configuration_update", reasoning: { effort: "high" } };

test("resuming after trims with no user input verifies startup without retiring the latest audio", t => {
  const first = [ask("q"), action("a"), result("a", audio(1))];
  const latest = [action("b"), result("b", audio(2))];
  const retained = [...first, ...latest];
  const interrupted = { type: "message", role: "developer", content: [text("Interrupted")] };
  const { send, read, dir } = session(t, entries(...first) + compact(...first) + entries(...latest) +
    compact(...retained) + entries(interrupted) + resumedTask() + entries(notice) + line("world_state", {}) +
    resumeContext() + line("event_msg", { type: "item_completed" }) + entries(update, action("fetch")));
  mkdirSync(join(dir, "readers"));
  writeFileSync(join(dir, "readers", String(process.pid)), "cam_read_log/1\ncam_read_audio/1");
  const wire = [...retained, interrupted, notice, update];
  const before = ids(send(retained).input);
  const sent = send(wire, "resume", { tools: [{ type: "custom", name: "exec", description: "audio(item) ALL_TOOLS" }] });
  assert.equal(sent.report.nativeAudio.omitted, 1);
  assert.deepEqual(ids(sent.input), before);
  assert.deepEqual(sent.input.slice(3), wire.slice(3));
  assert.equal(read(before[0], "fetch", "resume")?.data, audio(1).audio_url.split(",")[1]);
  assert.deepEqual(send(wire, "resume").input, sent.input);
  assert.deepEqual(send(wire, "resume", { tools: [] }).input, wire);
});

test("a resume requires its own matching startup and enabled context before any later action", t => {
  const prior = [ask("q"), action("a"), result("a", audio(1)), reply("done")];
  const start = resumedTask() + entries(notice);
  const wire: Row[] = [...prior, notice, update];
  for (const prefix of [
    start, start + resumeContext({ turn_id: "other" }), start + resumeContext({ root_turn_id: "other" }),
    start + resumeContext({ disabled_plugin_ids: ["codex-attachment-manager@test"] }) + resumeContext(),
    start + resumeContext() + line("event_msg", { type: "item_completed" }) +
      resumeContext({ disabled_plugin_ids: ["codex-attachment-manager"] }),
    start + entries(action("later")) + resumeContext(), start + turn("other") + resumeContext(),
    start + compact({ type: "compaction", id: "late" }) + resumeContext(),
    ...[{ parent_turn_id: "parent" }, { turn_trigger: "composer_predictions" }, { turn_id: "other" }]
      .map(extra => resumedTask(extra) + entries(notice) + resumeContext()),
  ]) {
    const { send } = session(t, entries(...prior) + prefix + entries(update));
    assert.deepEqual(send(wire, "resume").input, wire);
  }
  const { send } = session(t, entries(...prior) + start + resumeContext() + entries(update));
  const stripped = wire.with(-2, { type: notice.type, role: notice.role, content: notice.content });
  assert.equal(send(stripped, "resume").report.nativeAudio.omitted, 1);
  for (const input of [wire.slice(0, -1), wire.with(-1, { ...update, reasoning: { effort: "low" } }),
    wire.with(-2, { ...notice, id: "other" }), wire.with(-2, { ...notice, content: [text("different")] }),
    wire.with(-2, { ...notice, internal_chat_message_metadata_passthrough: { turn_id: "other" } })])
    assert.deepEqual(send(input, "resume").input, input);
  for (const items of [[notice], [update]]) {
    const { send } = session(t, entries(...prior) + resumedTask() +
      (items[0] === notice ? entries(notice) + resumeContext() : resumeContext() + entries(update)));
    assert.equal(send([...prior, ...items], "resume").report.nativeAudio.omitted, 1);
  }
});

test("a dedicated compaction retires a completed exchange, never a failed or disabled one", t => {
  const history = [ask("q"), action("a"), result("a", audio(1)), reply("done")];
  const input = [...history, { type: "compaction_trigger" }];
  const done = line("event_msg", { type: "task_complete", turn_id: "first" });
  const disabled = line("turn_context", { turn_id: "compact", disabled_plugin_ids: ["codex-attachment-manager"] });
  for (const [suffix, count] of [[done + turn("compact"), 1], [turn("compact"), 0],
    [done + turn("compact") + disabled, 0]] as const) {
    const { send } = session(t, entries(...history) + suffix);
    assert.equal(ids(send(input, "compact").input).length, count);
  }
});

test("a fresh tool declaration in the summary is checked against that summary, not the old turn", t => {
  const exec = { type: "custom", name: "exec", description: "audio(item) ALL_TOOLS" };
  const notice = (turn_id: string) => ({ type: "message", role: "developer", id: "tools-" + turn_id,
    internal_chat_message_metadata_passthrough: { turn_id },
    content: [text("<tools>\nDeferred tool namespaces:\n- mcp__codex_attachment_manager\n</tools>")] });
  const prior = [notice("first"), ask("q"), action("a"), result("a", audio(1)), reply("done")];
  const cut = { type: "compaction", id: "summary" };
  const { dir, send } = session(t, entries(...prior) + setup("compact") + compact(notice("compact"), cut) +
    setup("after") + entries(ask("next")));
  mkdirSync(join(dir, "readers"));
  writeFileSync(join(dir, "readers", String(process.pid)), "cam_read_log/1\ncam_read_audio/1");
  const check = (id: string) => send([notice(id), cut, ask("next")], "after", { tools: [exec] });
  assert.equal(check("compact").report.nativeAudio.listed, 1);
  assert.equal(check("first").report.nativeAudio, undefined);
});

test("a retry cannot borrow audio from a later trim with the same retained prefix", t => {
  const first = [ask("q"), action("a"), result("a", audio(1))];
  const late = [action("late"), result("late", audio(2))];
  const { send } = session(t, entries(...first, ...late) + compact(...first));
  assert.deepEqual(send(first).input, first);
});

test("a media trim can preserve an earlier summary marker and receive a fresh tools header", t => {
  const cut = { type: "compaction", id: "cut" }, header = { type: "additional_tools", role: "developer", tools };
  const second = [action("b"), result("b", text("B"), audio(2))];
  const trimmed = [cut, second[0], result("b", text("B"))];
  const { send } = session(t, entries(ask("q"), action("a"), result("a", audio(1))) + compact(cut) +
    entries(...second) + compact(...trimmed));
  const out = send([header, ...trimmed]);
  assert.equal(out.report.nativeAudio.listed, 2);
  assert.equal(ids(out.input).length, 2);
  assert.equal(ids(send([cut]).input).length, 1);
});
