import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempDisposableSync, readFileSync, readdirSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { rewriteBody } from "../../plugin/src/adapters/codex/engine.ts";
import { logToolFor } from "../../plugin/src/adapters/codex/tool-logs.ts";
import { selectionDirOf } from "../../plugin/src/core/paths.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { callTool, toolsFor } from "../../plugin/src/mcp-codex.ts";

type Json = Record<string, any>;
const threadId = "2078b01a-1564-4001-9000-000000000001", other = "2078b01a-1564-4001-9000-000000000002";
const timestamp = "2026-01-02T13:00:00.000Z";
const line = (type: string, payload: Json) => JSON.stringify({ type, timestamp, payload }) + "\n";
const task = (turn_id: string, disabled_plugin_ids?: string[]) =>
  line("event_msg", { type: "task_started", turn_id }) + line("turn_context", { turn_id, disabled_plugin_ids });
const selection = { threadId, unchecked: {}, auto: true, autoSince: timestamp, autoAt: timestamp };
const tool = toolsFor("en").find(t => t.name === "cam_read_log")!;
const reader = { type: "function", name: tool.name, parameters: tool.inputSchema };
const requestMeta = (turn_id = "turn") => ({
  threadId, callId: "read", "x-codex-turn-metadata": { thread_id: threadId, turn_id },
});
const evidence = "worker-21 rejected chunk 612";
const original = "starting\n" + "result=passed\n".repeat(600) + evidence + "\n" + "result=passed\n".repeat(600) + "finished\n";
const call = (call_id: string) => ({ type: "function_call", name: "run_tests", arguments: '{"suite":"sync"}', call_id, id: "item-" + call_id });
const output = (call_id: string, output: string) => ({ type: "function_call_output", call_id, output });

function fixture(t: TestContext, text = original) {
  const root = mkdtempDisposableSync(join(tmpdir(), "cam-log-"));
  const sessions = join(root.path, "sessions"), dir = selectionDirOf(root.path);
  const file = join(sessions, "rollout-2026-01-02T13-00-00-" + threadId + ".jsonl");
  const before = { CAM_DATA_DIR: process.env.CAM_DATA_DIR, CODEX_HOME: process.env.CODEX_HOME };
  t.after(() => {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    root.remove();
  });
  process.env.CAM_DATA_DIR = process.env.CODEX_HOME = root.path;
  mkdirSync(sessions);
  writeSelection(selection, dir);
  const input: Json[] = [
    { type: "message", role: "user", content: [{ type: "input_text", text: "Review the test results" }] },
    call("long"), output("long", text), call("last"), output("last", "ok"),
  ];
  function save(items: Json[] = input, context = task("turn", []), source: unknown = "cli") {
    writeFileSync(file, line("session_meta", { id: threadId, source, timestamp }) + context +
      items.map(item => line("response_item", item)).join(""));
  }
  save();
  function rewrite(overrides: Json = {}) {
    const raw = Buffer.from(JSON.stringify({ tools: [reader], input, ...overrides }));
    const staged: (() => void)[] = [];
    const { body, report } = rewriteBody(raw, undefined, threadId, sessions, dir, "turn", null, undefined, {
      replayBudget: { dir, limit: 8192, stage: fn => staged.push(fn) },
    });
    return { body, raw, report, staged };
  }
  function omitted() {
    const { body, report, staged } = rewrite();
    assert.equal(report.omittedLogs, 1, JSON.stringify(report));
    assert.equal(staged.length, 1);
    assert(!body.includes(evidence) && !JSON.stringify(report).includes(evidence));
    const id = body.toString().match(/LOG-[a-f0-9]{32}/)?.[0];
    assert(id);
    return { id, confirm: staged[0] };
  }
  function unchanged(overrides?: Json) {
    const { body, raw, staged } = rewrite(overrides);
    assert(body.equals(raw), "unverified result changed");
    assert.equal(staged.length, 0);
  }
  function read(id: string, args: Json = {}, meta: Json = requestMeta()) {
    return callTool("cam_read_log", { id, start: 602, count: 1, ...args }, meta, sessions);
  }
  return { input, save, file, dir, omitted, unchanged, read, rewrite };
}

function denied(reply: Json) {
  assert.equal(reply.isError, true);
  assert(!JSON.stringify(reply).includes(evidence));
}

test("LOG describes literal searches and how to resume without find in both languages", () => {
  for (const lang of ["zh", "en"] as const) {
    const { description } = logToolFor(lang);
    for (const field of ["next.start", "next.offset", "UTF-16", "matched=false"]) assert(description.includes(field));
    assert.match(description, lang === "zh" ? /字面.*去掉 find/ : /literal.*omitting find/);
  }
});

test("only a confirmed replay makes an omitted result readable and receipts contain no raw logs", t => {
  const f = fixture(t);
  const { id, confirm } = f.omitted();
  denied(f.read(id));
  confirm();
  const page = f.read(id);
  assert.equal(page.isError, false);
  assert.equal(JSON.parse(page.content[0].text).text, evidence + "\n");
  const receipts = join(f.dir, "replay");
  const files = readdirSync(receipts);
  assert(files.length);
  for (const file of files) {
    const body = readFileSync(join(receipts, file), "utf8");
    assert(!body.includes(evidence) && !body.includes("result=passed") && !body.includes("suite"));
  }
});

test("receipt capacity and write access are checked before emitting an ID", t => {
  const f=fixture(t);
  const path=join(f.dir,"replay");
  const {id}=f.omitted();
  const receipt=readdirSync(path).find(name=>name.startsWith("history-"))!;
  const file=join(path,receipt);
  assert.equal(readFileSync(file,"utf8"),"");
  truncateSync(file,4*1024**2-1);
  f.unchanged();
  denied(f.read(id));
});

for(const [input,valid] of [
  ['text((await tools.exec_command({"cmd":"build"})).output)',true],
  ['text(await tools.exec_command({cmd: "check env:dev",\n max_output_tokens: 3000}));',true],
  ['text((await tools.exec_command({"cmd":"build"})).output);text((await tools.exec_command({"cmd":"second"})).output)',false],
  ['text(await tools.exec_command({cmd: command()}))',false],
] as const) test("Code Mode log forwarding and long-line excerpts "+input,t=>{
  const f=fixture(t,"BEGIN"+"x".repeat(25000)+"END");
  f.input[1]={...f.input[1],type:"custom_tool_call",namespace:"functions",name:"exec",input};
  delete f.input[1].arguments;
  f.input[2].type="custom_tool_call_output";
  f.save();
  if(!valid)return f.unchanged();
  const cut=f.rewrite();
  assert.equal(cut.report.omittedLogs,1);
  assert(cut.body.includes("BEGIN")&&cut.body.includes("END"));
});

test("a deferred namespace requires a live reader, matching developer notice and current tool list",t=>{
  const f=fixture(t);
  const tools={type:"message",role:"developer",internal_chat_message_metadata_passthrough:{turn_id:"turn"},
    content:[{type:"input_text",text:"<tools>\nDeferred tool namespaces:\n- mcp__codex_attachment_manager\n</tools>"}]};
  f.input.unshift(tools);
  f.save();
  f.unchanged({tools:[]});
  const dir=join(f.dir,"readers");
  mkdirSync(dir);
  writeFileSync(join(dir,String(process.pid)),"cam_read_log/1");
  f.unchanged({tools:[]});
  const exec=[{type:"custom",name:"exec"}];
  assert.equal(f.rewrite({tools:exec}).report.omittedLogs,1);
  f.unchanged({tools:exec,input:f.input.slice(1)});
  f.input.push({...tools,content:[{type:"input_text",text:"<tools>\nDeferred tool namespaces:\n- other\n</tools>"}]});
  f.save();
  f.unchanged({tools:exec});
});

test("a same-name declaration with incompatible parameter schema cannot make a log recoverable", t => {
  const f = fixture(t);
  f.unchanged({ tools: [{ ...reader, parameters: { ...reader.parameters, type: "array" } }] });
  f.unchanged({ tools: [{ ...reader, parameters: { ...reader.parameters, required: ["path"] } }] });
});

const deferredNotice=(kind:string,namespace:string)=>({
  type:"message",role:"developer",internal_chat_message_metadata_passthrough:{turn_id:"turn"},
  content:[{type:"input_text",text:"<tools>\n"+kind+" tool namespaces:\n- "+namespace+"\n</tools>"}]
});
const full=deferredNotice("Deferred","other");
const added=deferredNotice("Added deferred","mcp__codex_attachment_manager");
const removed=deferredNotice("Removed deferred","mcp__codex_attachment_manager");
for(const [name,updates,allowed] of [
  ["appears mid-command",[full,added],true],
  ["another namespace added later",[full,added,deferredNotice("Added deferred","third")],true],
  ["no matching complete declaration",[added],false],
  ["revoked later",[full,added,removed],false],
  ["incomplete history after revocation",[full,added,removed,deferredNotice("Added deferred","other")],false],
  ["malformed update",[full,added,deferredNotice("Unknown","third")],false],
  ["latest complete list omits CAM",[full,added,full],false],
  ["user attempts to add the reader",[full,{...added,role:"user"}],false],
] as const)test("deferred tool changes: "+name,t=>{
  const f=fixture(t);
  const dir=join(f.dir,"readers");
  mkdirSync(dir);
  writeFileSync(join(dir,String(process.pid)),"cam_read_log/1");
  f.input.unshift(...updates);
  f.save();
  const tools=[{type:"custom",name:"exec"}];
  if(allowed) {
    const result=f.rewrite({tools});
    assert.equal(result.report.omittedLogs,1);
    result.staged[0]();
    const id=result.body.toString().match(/LOG-[a-f0-9]{32}/)![0];
    assert.equal(JSON.parse(f.read(id).content[0].text).text,evidence+"\n");
    f.unchanged({tools,input:f.input.slice(1)});
  }else f.unchanged({tools});
  if(updates.includes(removed))f.unchanged({tools,input:f.input.filter(v=>v!==removed)});
});

test("a mention and incompatible Code Mode signature cannot authorize omissions", t => {
  const f = fixture(t);
  const description = "### `cam_read_log`\ndeclare const tools: { cam_read_log(args: { file: string }): Promise<string> };";
  f.unchanged({ tools: [{ type: "custom", name: "exec", description }] });
});

test("Code Mode requires the complete LOG signature and preserves inline bounds", t => {
  const f = fixture(t);
  const plain = "id: string, start: number, count: number, offset?: number, find?: string";
  const typed = "count: number /* minimum: 1, maximum: 100 */; find?: string; id: string; " +
    "offset?: number /* minimum: 0 */; start: number /* minimum: 1 */;";
  const exec = (fields: string, name = "cam_read_log") => ({ type: "custom", name: "exec",
    description: "### `" + name + "`\ndeclare const tools: { " + name + "(args: { " + fields +
      " }): Promise<CallToolResult> };" });
  for (const tools of [[exec(plain)], [exec(typed, "mcp__codex_attachment_manager__cam_read_log")],
    [exec(plain.replace("count: number", "count: number /* minimum: 1, maximum: 100 */"))],
    [exec(typed.replace("find?: string", "find?: string /* maxLength: 128 */"))]]) {
    assert.equal(f.rewrite({ tools }).report.omittedLogs, 1);
  }
  for (const fields of [
    plain.replace(", offset?: number", ""), plain.replace(", find?: string", ""),
    plain.replace("offset?", "offset"), plain.replace("find?", "find"),
    plain.replace("count: number", "count: string"), plain + ", find?: string",
    typed.replace("maximum: 100", "maximum: 50"), typed.replace("minimum: 0", "minimum: 1"),
    typed.replace("find?: string", "find?: string /* maxLength: 64 */"), typed.replace(", maximum", "; extra, maximum"),
  ]) f.unchanged({ tools: [exec(fields)] });
  f.unchanged({ tools: [{ ...exec(plain), namespace: "unrelated" }] });
  f.input.unshift(deferredNotice("Deferred", "mcp__codex_attachment_manager"));
  f.save();
  mkdirSync(join(f.dir, "readers"));
  writeFileSync(join(f.dir, "readers", String(process.pid)), "cam_read_log/1");
  f.unchanged({ tools: [exec(plain.replace(", find?: string", ""))] });
});

test("no reader, disabled tool choice and user-supplied declarations leave the original body intact", t => {
  const f = fixture(t);
  f.unchanged({ tools: [] });
  f.unchanged({ tool_choice: "none" });
  f.unchanged({ tools: [{ ...reader, namespace: "unrelated" }] });
  f.unchanged({ tools: [{ type: "function", name: "help", description: JSON.stringify(reader) }] });
  f.unchanged({ tools: [], input: [...f.input, { type: "additional_tools", role: "user", tools: [reader] }] });
  f.unchanged({ tools: [{ ...reader, parameters: { type: "object", properties: { id: { type: "string" } } } }] });
});

test("the lookup must belong to a main thread and the active enabled turn", t => {
  const f = fixture(t);
  const { id, confirm } = f.omitted();
  confirm();
  const meta = requestMeta();
  const turn = meta["x-codex-turn-metadata"];
  for (const claim of [
    {}, { threadId }, requestMeta("wrong-turn"), { ...meta, threadId: other },
    { ...meta, plugin_id: "other" }, { ...meta, session_id: other }, { ...meta, turnId: "wrong-turn" },
    { ...meta, "x-codex-parent-thread-id": other }, { ...meta, "x-openai-subagent": "worker" },
    ...[{ thread_id: other }, { sessionId: other }, { forked_from_thread_id: other }, { subagent_kind: "worker" }]
      .map(extra => ({ ...meta, "x-codex-turn-metadata": { ...turn, ...extra } })),
  ]) denied(f.read(id, {}, claim));
  assert.equal(f.read(id).isError, false);
  appendFileSync(f.file, task("unknown"));
  denied(f.read(id));
  denied(f.read(id, {}, requestMeta("unknown")));
  appendFileSync(f.file, task("off", ["codex-attachment-manager@local"]));
  denied(f.read(id, {}, requestMeta("off")));
});

test("a second thread cannot reuse an accepted ID even with the same transcript and selection times", t => {
  const f = fixture(t);
  const { id, confirm } = f.omitted();
  confirm();
  writeSelection({ ...selection, threadId: other }, f.dir);
  writeFileSync(f.file.replace(threadId, other), readFileSync(f.file, "utf8").replace(threadId, other));
  denied(f.read(id, {}, { threadId: other, callId: "read", "x-codex-turn-metadata": { thread_id: other, turn_id: "turn" } }));
  assert.equal(f.read(id).isError, false);
});

test("manual mode revokes access and re-enabling does not restore the previous receipt", t => {
  const f = fixture(t);
  const { id, confirm } = f.omitted();
  confirm();
  writeSelection({ ...selection, auto: false }, f.dir);
  denied(f.read(id));
  f.unchanged();
  writeSelection({ ...selection, autoAt: "2026-01-03T00:00:00.000Z" }, f.dir);
  denied(f.read(id));
  assert.notEqual(f.omitted().id, id);
});

test("no omission without a verified enabled main turn", t => {
  const f = fixture(t);
  f.save(f.input, task("turn"));
  f.unchanged();
  f.save(f.input, task("turn", ["codex-attachment-manager@local"]));
  f.unchanged();
  f.save(f.input, task("turn", []), { subagent: { thread_spawn: { parent_thread_id: other } } });
  f.unchanged();
});

test("an earlier invocation cannot read future evidence by call ID or item ID", t => {
  const f = fixture(t);
  f.input.splice(1, 0, { ...call("before"), name: reader.name }, output("before", "unavailable"));
  f.save();
  const { id, confirm } = f.omitted();
  confirm();
  denied(f.read(id, {}, { ...requestMeta(), callId: "before" }));
  denied(f.read(id, {}, { ...requestMeta(), itemId: "item-before", callId: "nested" }));
  appendFileSync(f.file, line("response_item", { ...call("read"), name: reader.name }));
  assert.equal(f.read(id).isError, false);
});

test("a same-length replacement at the original position invalidates the ID", t => {
  const f = fixture(t);
  const { id, confirm } = f.omitted();
  confirm();
  assert.equal(f.read(id).isError, false);
  const before = readFileSync(f.file, "utf8");
  const changed = before.replace("chunk 612", "chunk 613");
  assert.notEqual(changed, before);
  assert.equal(Buffer.byteLength(changed), Buffer.byteLength(before));
  writeFileSync(f.file, changed);
  denied(f.read(id));
  f.unchanged();
});

test("truncating the verified timeline past the receipt anchor revokes access", t => {
  const f = fixture(t);
  const { id, confirm } = f.omitted();
  confirm();
  const bytes = readFileSync(f.file);
  const cut = bytes.lastIndexOf(Buffer.from('"call_id":"last"'));
  assert(cut > bytes.indexOf(evidence));
  truncateSync(f.file, cut);
  denied(f.read(id));
});

test("never replace a first delivery, changed arguments, clipped or repackaged logs", t => {
  const f = fixture(t);
  f.unchanged({ input: f.input.slice(0, 3) });
  const [user, command, result, ...tail] = f.input;
  f.unchanged({ input: [user, { ...command, arguments: "{}" }, result, ...tail] });
  for (const output of [original.slice(10), original.replace("612", "613"), [{ type: "input_text", text: original }]]) {
    f.unchanged({ input: [user, command, { ...result, output }, ...tail] });
  }
});

test("non-log tools, failed results, multi-part content and duplicate calls stay verbatim", t => {
  const f = fixture(t);
  const [user, command, result, ...tail] = f.input;
  const part = { type: "input_text", text: original };
  for (const input of [
    [user, { ...command, name: "cam_read_log" }, result, ...tail],
    [user, command, { ...result, status: "incomplete" }, ...tail],
    [user, command, { ...result, isError: true }, ...tail],
    [user, command, { ...result, output: [part, part] }, ...tail],
    [user, command, { ...result, output: [{ ...part, extra: "unverified" }] }, ...tail],
    [user, command, result, command, result, ...tail],
    [user, command, call("parallel"), result, output("parallel", "ok"), ...tail],
  ]) {
    f.save(input);
    f.unchanged({ input });
  }
});

test("log lookup rejects out-of-range coordinates, path and identity arguments and invalid literal searches", t => {
  const f = fixture(t);
  const { id, confirm } = f.omitted();
  confirm();
  for (const args of [
    { path: "other.jsonl" }, { threadId }, { id: "../unknown" }, { id: "LOG-" + "0".repeat(32) },
    { start: 0 }, { start: 1.5 }, { start: 1204 }, { count: 101 }, { count: -1 }, { count: 0 }, { count: "1" },
    { offset: -1 }, { offset: 9000 }, { start: Number.MAX_SAFE_INTEGER + 1 },
    { find: "" }, { find: "worker\n" }, { find: "x".repeat(129) }, { find: "\uD800" },
    { find: "missing", start: 1204 }, { find: "missing", offset: 9000 },
  ]) denied(f.read(id, args));
  const found = f.read(id, { start: 1, find: "chunk 612" });
  const page = JSON.parse(found.content[0].text);
  assert.equal(page.start, 602);
  assert.equal(page.matched, true);
  assert.equal(page.text, evidence + "\n");
});

test("only confirmed identical pages stop, while a new offset, query or page remains available", t => {
  const f = fixture(t);
  const {id, confirm} = f.omitted();
  confirm();
  let seq = 0;
  const read = (extra = {}) => {
    const item = {type:"custom_tool_call",name:"exec",call_id:"call"+ ++seq,id:"item"+seq,input:"readPage()"};
    appendFileSync(f.file, line("response_item",item));
    const result=f.read(id,extra,{...requestMeta(),itemId:item.id,callId:"nested"+seq});
    assert.equal(result.isError,false);
    const text = result.content[0].text;
    appendFileSync(f.file,line("response_item",{type:"custom_tool_call_output",call_id:item.call_id,
      output:[{type:"input_text",text}]}));
    return JSON.parse(text);
  };
  for(let i=0;i<3;i++)assert.ok(read().text.includes(evidence));
  assert.deepEqual(read(),{id,repeated:true,text:"",next:null});
  assert.equal(read().repeated,true);
  assert.equal(read({offset:1}).offset,1);
  assert.equal(read({find:"rejected"}).matched,true);
  assert.equal(read({start:603}).start,603);
});

test("a literal miss is a normal result only after verifying the ID and original", t => {
  const f = fixture(t);
  const { id, confirm } = f.omitted();
  const query = { find: "worker-.*" };
  const rejected = f.read(id, query);
  denied(rejected);
  confirm();
  for (const args of [query, { find: "Worker-21" }, { find: "worker-21", offset: 1 }]) {
    const reply = f.read(id, args);
    assert.equal(reply.isError, false);
    assert.deepEqual(JSON.parse(reply.content[0].text), {
      id, start: 602, offset: "offset" in args ? args.offset : 0, totalLines: 1203, matched: false, text: "", next: null,
    });
  }
  assert.deepEqual(f.read("LOG-" + "0".repeat(32), query), rejected);
  assert.deepEqual(f.read(id, query, requestMeta("wrong")), rejected);
  writeFileSync(f.file, readFileSync(f.file, "utf8").replace("chunk 612", "chunk 613"));
  assert.deepEqual(f.read(id, query), rejected);
});

test("find returns a complete far-away hit and next resumes the exact log without find", t => {
  const find = "🟢" + "\0".repeat(126);
  const prefix = "\0".repeat(12000) + "📌" + "x".repeat(255);
  const line = prefix + find + '文本\t"\\🟢'.repeat(1800) + "\r\n";
  const f = fixture(t, find + "\n" + "ok\n".repeat(4997) + line + "done");
  const { id, confirm } = f.omitted();
  confirm();
  const reply = f.read(id, { start: 1, offset: 2, count: 1, find });
  assert.equal(reply.isError, false);
  assert(Buffer.byteLength(reply.content[0].text) <= 8192);
  const page = JSON.parse(reply.content[0].text);
  assert.equal(page.matched, true);
  assert.equal(page.start, 4999);
  assert.equal(page.totalLines, 5000);
  assert(page.text.includes(find) && page.text.isWellFormed());
  assert(page.offset > 0 && page.offset <= prefix.length);
  assert.deepEqual(page.next, { start: 4999, offset: page.offset + page.text.length });
  let rebuilt = page.text, next = page.next;
  while (next) {
    const reply = f.read(id, { count: 1, ...next });
    assert.equal(reply.isError, false);
    assert(Buffer.byteLength(reply.content[0].text) <= 8192);
    const part = JSON.parse(reply.content[0].text);
    assert(part.text.length && part.text.isWellFormed() && !("matched" in part));
    rebuilt += part.text;
    assert(rebuilt.length <= line.length + 4);
    next = part.next;
  }
  assert.equal(rebuilt, line.slice(page.offset) + "done");
});

test("multi-byte and escaped text paginates by serialized bytes and reassembles exactly across long lines", t => {
  const text = "first\r\n" + '🟢测试\t"\\\0'.repeat(5100) + "\n\nend🍃";
  const f = fixture(t, text);
  f.input[2].output = [{ type: "input_text", text }];
  f.save();
  const { id, confirm } = f.omitted();
  confirm();
  denied(f.read(id, { start: 2, offset: 1 }));
  let next: Json | null = { start: 1 }, rebuilt = "", pages = 0;
  while (next) {
    assert(++pages < 50);
    const reply = f.read(id, { count: 3, ...next });
    assert.equal(reply.isError, false);
    assert(Buffer.byteLength(reply.content[0].text) <= 8192);
    const page = JSON.parse(reply.content[0].text);
    assert.equal(page.id, id);
    assert.equal(page.totalLines, 4);
    assert(page.text.length && page.text.isWellFormed());
    rebuilt += page.text;
    next = page.next;
  }
  assert(pages > 10);
  assert(rebuilt === text);
});
