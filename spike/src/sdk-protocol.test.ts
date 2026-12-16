import { strict as assert } from "node:assert";
import { test } from "node:test";
import { available, declaration, readHistory, type Format, type Json } from "../../sdk/src/protocol.ts";

const name = "cam_view_image";
const id = "IMG-001-0123456789ABCDEF01234567";
const label = "[Image " + id + " fetched original | image]";
const old = "b2xk", fresh = "bmV3";
const url = (data: string) => "data:image/png;base64," + data;
const responseImage = (data: string) => ({ type: "input_image", image_url: url(data) });
const chatImage = (data: string) => ({ type: "image_url", image_url: { url: url(data) } });
const source = (data: string) => ({ type: "image", source: { type: "base64", media_type: "image/png", data } });
const inline = (data: string) => ({ inlineData: { mimeType: "image/png", data } });
const text = (text: string) => ({ type: "text", text });
const message = (...content: Json[]) => ({ role: "user", content });
const call = { type: "function", name };
const chatCall = { type: "function", function: { name } };
const fixtures: Record<Format, { body: Json; allow: Json; deny: Json[] }> = {
  "openai-responses": {
    body: { input: [
      message({ type: "input_text", text: "start" }, responseImage(old)),
      { type: "function_call_output", call_id: "1", output: [{ type: "input_text", text: label }, responseImage(old)] },
      { type: "message", ...message({ type: "input_text", text: "next" }, responseImage(fresh)) },
    ] },
    allow: { tool_choice: { type: "allowed_tools", mode: "auto", tools: [call] } },
    deny: [{ tool_choice: { ...call, name: "other" } }, { tool_choice: { type: "allowed_tools", mode: "auto", tools: [] } }],
  },
  "openai-chat": {
    body: { messages: [
      message(text("start"), chatImage(old)),
      { role: "tool", content: [text(label), chatImage(old)] },
      message(text("next"), chatImage(fresh)),
    ] },
    allow: { tool_choice: chatCall },
    deny: [{ tool_choice: call }, { tool_choice: { ...chatCall, function: { name: "other" } } }],
  },
  "anthropic-messages": {
    body: { messages: [
      message(text("start"), { ...source(old), cache_control: { type: "ephemeral" } }),
      { role: "assistant", content: [{ type: "thinking", thinking: "x", signature: "signed" }] },
      message({ type: "tool_result", tool_use_id: "1", content: [text(label), source(old)] }),
      message(text("next"), source(fresh)),
    ] },
    allow: { tool_choice: { type: "tool", name } },
    deny: [{ tool_choice: { type: "tool", name: "other" } }, { tool_choice: "auto" }],
  },
  gemini: {
    body: { contents: [
      { role: "user", parts: [{ text: "start" }, inline(old)] },
      { role: "user", parts: [{ functionResponse: { name, response: { output: label }, parts: [inline(old)] } }] },
      { role: "user", parts: [{ text: "next" }, inline(fresh)] },
    ] },
    allow: { toolConfig: { functionCallingConfig: { mode: "ANY", allowedFunctionNames: [name] } } },
    deny: [{ toolConfig: { functionCallingConfig: { mode: "NONE" } } },
      { tool_config: { function_calling_config: { mode: "ANY", allowed_function_names: ["other"] } } }],
  },
};

for (const format of Object.keys(fixtures) as Format[]) {
  const { body, allow, deny } = fixtures[format];
  test(format + " requests complete scoped IDs in both languages", () => {
    for (const lang of ["en", "zh"] as const) {
      const tool = declaration(format, lang);
      const fn = tool.function ?? tool.functionDeclarations?.[0] ?? tool;
      const hint = (fn.parameters ?? fn.input_schema).properties.ids.description;
      assert.match(hint, /\["IMG-\d{3,}-[0-9A-F]{24}"\]/);
      assert.match(hint, lang === "en" ? /complete.*suffix/i : /完整.*后缀/);
    }
  });

  test(format + " keeps split uploads together with the question and omits older originals and copies", () => {
    const field = format === "openai-responses" ? "input" : format === "gemini" ? "contents" : "messages";
    const parts = format === "gemini" ? "parts" : "content";
    const rows = body[field], last = rows.at(-1);
    const upload = { ...last, [parts]: [last[parts][1]] };
    const prompt = { ...last, [parts]: [last[parts][0]] };
    const reply = format === "gemini" ? { role: "model", parts: [{ text: "ok" }] } : { role: "assistant", content: "ok" };
    const input = [...rows.slice(0, -1), reply, upload, upload, prompt];
    const read = readHistory(format, { [field]: input })!;
    assert.deepEqual(read.images.map(i => i.turn), [1, 1, 2, 2]);
    const ids = new Map(read.images.map(i => [i.key, i.data === old ? id : "IMG-002"]));
    const out = read.rewrite(ids, new Set(ids.keys()), "en");
    assert.deepEqual(out.report.replaced.map(r => r.id), [id]);
    assert.deepEqual(out.report.copies, [id]);
    assert.deepEqual(out.body[field].slice(-3), [upload, upload, prompt]);

    const later = readHistory(format, { [field]: [...input, reply, prompt] })!;
    assert.ok(later.images.every(i => i.turn < later.turns));
    const imageOnly = readHistory(format, { [field]: [upload, reply, prompt] })!;
    assert.ok(imageOnly.images[0].turn < imageOnly.turns);
    const textFirst = readHistory(format, { [field]: [...rows, upload] })!;
    assert.deepEqual(textFirst.images.map(i => i.turn), [1, 1, 2, 2]);
    const afterTool = readHistory(format, { [field]: [...rows.slice(0, -1), upload, prompt] })!;
    assert.deepEqual(afterTool.images.map(i => i.turn), [1, 1, 2]);
  });

  test(format + " native declaration and tool selection", () => {
    const tool = declaration(format, "en");
    const tools = [tool];
    const fn = tool.function ?? tool.functionDeclarations?.[0] ?? tool;
    assert.equal(fn.name, name);
    assert.deepEqual((fn.parameters ?? fn.input_schema).required, ["ids"]);
    assert.equal(available(format, { tools }), true);
    assert.equal(available(format, { tools: [declaration(format, "zh")], ...allow }), true);
    assert.equal(available(format, { tools: [tool, tool] }), false);
    for (const restriction of deny) assert.equal(available(format, { tools, ...restriction }), false);
    (fn.parameters ?? fn.input_schema).properties.ids.items.enum = ["other"];
    assert.equal(available(format, { tools }), false);
    delete fn.parameters;
    delete fn.input_schema;
    assert.equal(available(format, { tools }), false);
    assert.equal(available(format, {}), false);
  });

  test(format + " retains a copy in the turn that fetched it", () => {
    const field = format === "openai-responses" ? "input" : format === "gemini" ? "contents" : "messages";
    const input = { [field]: body[field].slice(0, -1) };
    const read = readHistory(format, input)!;
    const ids = new Map(read.images.map(i => [i.key, id]));
    assert.deepEqual(read.rewrite(ids, new Set(ids.keys()), "en").body, input);
  });

  test(format + " omits only identified earlier images and verified copies", () => {
    const input = { ...body, extra: { nested: true } };
    const before = structuredClone(input);
    const read = readHistory(format, input);
    assert.ok(read);
    assert.equal(read.turns, 2);
    assert.deepEqual(read.images.map(i => [i.data, i.turn, i.fetchedOf]), [[old, 1, null], [old, 1, id], [fresh, 2, null]]);
    const [first, copy, current] = read.images;
    const all = new Set(read.images.map(i => i.key));
    const ids = new Map([[first.key, id], [copy.key, id], [current.key, "IMG-002"]]);
    assert.deepEqual(read.rewrite(ids, new Set(), "zh").body, input);
    assert.deepEqual(read.rewrite(new Map([[copy.key, "IMG-099"]]), all, "zh").body, input);
    const result = read.rewrite(ids, all, "en", new Map([[first.key, "red apple"]]));
    assert.deepEqual(result.report.replaced.map(item => item.id), [id]);
    assert.deepEqual(result.report.copies, [id]);
    assert.deepEqual(result.report.sentContentIds, [current.contentId]);
    assert.deepEqual(input, before);
    assert.deepEqual(result.body.extra, input.extra);
    const wire = JSON.stringify(result.body);
    assert.ok(!wire.includes(old) && wire.includes(fresh));
    assert.match(wire, /red apple/);
    if (format === "anthropic-messages") {
      assert.deepEqual(result.body.messages[0].content[1].cache_control, { type: "ephemeral" });
      assert.ok(result.body.messages.some((m: Json) => m.content[0]?.signature === "signed"));
    }
    if (format === "openai-responses") assert.equal(Object.hasOwn(result.body.input[1], "type"), false);
  });
}

test("reader digests reflect changes when a host reuses its image part", () => {
  const image = responseImage(old);
  const body = { input: [message(image)] };
  const first = readHistory("openai-responses", body)!.images[0];
  image.image_url = url(fresh);
  const second = readHistory("openai-responses", body)!.images[0];
  assert.notEqual(first.contentId, second.contentId);
  image.image_url = "https://example.org/remote";
  assert.equal(readHistory("openai-responses", body)!.images.length, 0);
});

test("Responses string prompts start turns and file IDs and generated results stay intact", () => {
  const file = { type: "input_image", file_id: "img" };
  const generated = { type: "image_generation_call", result: "Z2Vu" };
  const read = readHistory("openai-responses", { input: [
    message({ type: "input_text", text: "first" }, file, responseImage(old)), generated, { role: "user", content: "again" },
  ] })!;
  const ids = new Map(read.images.map(i => [i.key, "IMG-001"]));
  const { body, report } = read.rewrite(ids, new Set(ids.keys()), "zh");
  assert.equal(report.replaced.length, 1);
  assert.deepEqual(body.input[1].content[1], file);
  assert.deepEqual(body.input[2], generated);
});

test("Gemini signed, referenced and non-image parts survive a neighboring edit", () => {
  const keep = [
    { ...inline(old), thoughtSignature: "signed" },
    { fileData: { mimeType: "image/png", fileUri: "gs://bucket/img" } },
    { functionResponse: { name: "foo", response: { $ref: "img" }, parts: [{ inlineData: { ...inline(old).inlineData, displayName: "img" } }] } },
    { inlineData: { mimeType: "audio/mp3", data: old } },
  ];
  const read = readHistory("gemini", { request: { contents: [
    { role: "user", parts: [{ text: "first" }, inline(old)] },
    { role: "user", parts: keep },
    { role: "user", parts: [{ text: "again" }] },
  ] } })!;
  const ids = new Map(read.images.map(i => [i.key, "IMG-001"]));
  const { body, report } = read.rewrite(ids, new Set(ids.keys()), "zh");
  assert.equal(report.replaced.length, 1);
  assert.deepEqual(body.request.contents[1].parts, keep);
});
