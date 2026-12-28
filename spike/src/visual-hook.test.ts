// Claude mod lifecycle. Use host session and prompt ids. Keep prompt text and file paths off the control channel.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

const engine = "http://127.0.0.1:17891";
const baseUrl = "http://127.0.0.1:17892/__cam/routes/probe";

async function fixture(options: { old?: boolean; provider?: boolean; unavailable?: boolean } = {}) {
  const { register } = await import(new URL(`../../hooks/register.js?probe=${randomUUID()}`, import.meta.url).href);
  const events: unknown[] = [];
  const handlers = new Map<string, Function>();
  const env = new Map<string, string>();
  if (options.provider) env.set("CLAUDE_CODE_USE_VERTEX", "1");
  const session = { id: randomUUID() };
  let saved: unknown;
  register((event: string, ...args: any[]) => {
    handlers.set(event, args.at(-1));
    return { catch() {} };
  });
  const $ = {
    env: { get: async (k: string) => env.get(k), set: async (k: string, v: string) => env.set(k, v) },
    session: { id: async () => session.id },
    state: { get: async () => ({ value: saved }), set: async (_key: unknown, value: unknown) => { saved = value; } },
    command: { register: async () => {} }, ui: { invalidate: async () => {} },
    clock: { after: () => ({ cancel() {} }), now: async () => 0 },
    http: { fetch: async (url: string, request: any) => {
      if (url === engine + "/__cam/health") return { ok: true, text: JSON.stringify({ service:"codex-attachment-manager", routingVersion:1, routingPort:17892 }) };
      if (url === engine + "/__cam/routes") return { ok: true, text: JSON.stringify({ id:"probe", baseUrl, handoffVersion: options.old ? undefined : 1 }) };
      events.push({ url, ...request, body: JSON.parse(request.body) });
      if (options.unavailable) throw new Error("fixture offline");
      return { ok: true, text: "{}" };
    } },
  };
  const send = async (name: string, payload: object = {}) => {
    let calls = 0;
    const next = async (value: unknown) => { calls++; assert.deepEqual(value, payload); return "host"; };
    assert(handlers.has(name), "missing handler " + name);
    assert.equal(await handlers.get(name)!($, payload, next), "host");
    assert.equal(calls, 1);
  };
  const prompt = (promptId: string, extra = {}) => send("classic.UserPromptSubmit", {
    session_id: session.id, prompt_id: promptId, prompt: "private text", cwd: "private directory", transcript_path: "private file", ...extra,
  });
  await send("session.start");
  return { session, events, send, prompt, env };
}

function expected(session: string, event: string, promptId?: string) {
  return { url: engine + "/__cam/handoff", method:"POST", headers: { "content-type":"application/json", "x-cam-panel":"1" },
    body: { session, event, ...(promptId ? { promptId } : {}) } };
}

test("Claude sends only the host prompt id and ends only its matching turn", async () => {
  const { session, send, prompt, events } = await fixture();
  const a = randomUUID(), b = randomUUID(), turnA = randomUUID(), turnB = randomUUID();
  await prompt(a);
  await send("turn.start", { turnId: turnA });
  await send("turn.complete", { turnId: randomUUID() });
  assert.deepEqual(events, [expected(session.id, "prompt", a)]);
  await send("turn.complete", { turnId: turnA });
  await prompt(b);
  await send("turn.start", { turnId: turnB });
  await send("turn.complete", { turnId: turnA });
  await send("turn.complete", { turnId: turnB, isAborted: true });
  await send("turn.complete", { turnId: turnB });
  assert.deepEqual(events, [expected(session.id, "prompt", a), expected(session.id, "end", a),
    expected(session.id, "prompt", b), expected(session.id, "end", b)]);
});

test("Claude ignores side agents, malformed ids, mismatched sessions and replaced routes", async () => {
  const { send, prompt, events, env } = await fixture();
  await prompt(randomUUID(), { agent_id: "worker" });
  await prompt(randomUUID(), { agent_type: "reviewer" });
  await prompt(randomUUID(), { session_id: randomUUID() });
  await prompt("not a UUID");
  await prompt(randomUUID(), { prompt_id: [randomUUID()] });
  const turnId = randomUUID();
  await send("turn.start", { turnId });
  await send("turn.complete", { turnId });
  env.set("ANTHROPIC_BASE_URL", "https://other.example");
  await prompt(randomUUID());
  assert.deepEqual(events, []);
});

test("a late completion after resume cannot clear the replacement session's prompt", async () => {
  const { session, send, prompt, events } = await fixture();
  const id = session.id, old = randomUUID(), turnId = randomUUID();
  await prompt(old);
  await send("turn.start", { turnId });
  await send("session.end", { reason: "resume" });
  session.id = randomUUID();
  await send("classic.SessionStart", { source: "resume", session_id: session.id });
  const next = randomUUID();
  await prompt(next);
  await send("turn.start", { turnId: randomUUID() });
  await send("turn.complete", { turnId });
  assert.deepEqual(events, [expected(id, "prompt", old),
    { url: engine + "/__cam/claude/fetch", method: "POST",
      headers: { "content-type":"application/json", "x-cam-panel":"1" },
      body: { op: "end", owner: id, session: id } },
    expected(session.id, "prompt", next)]);
});

test("Claude clears the old and replacement sessions and never reopens a cleared session or fork", async () => {
  for (const source of ["clear", "fork"]) {
    const { send, session, prompt, events } = await fixture();
    const old = session.id, next = randomUUID();
    if (source === "clear") await send("session.end", { reason: "clear" });
    session.id = next;
    await send("classic.SessionStart", { source, session_id: next });
    await prompt(randomUUID());
    assert.deepEqual(events, [...(source === "clear" ? [expected(old, "clear")] : []), expected(next, "clear")]);
  }
});

test("Claude preserves ordinary tools, prompts and routing when there is no handoff endpoint", async () => {
  for (const options of [{ provider: true }, { old: true }, { unavailable: true }]) {
    const { send, prompt, events } = await fixture(options);
    await prompt(randomUUID());
    const turnId = randomUUID();
    await send("turn.start", { turnId });
    await send("turn.complete", { turnId });
    await send("session.end", { reason: "exit" });
    if (!options.unavailable) assert.deepEqual(events, []);
    else assert(events.length > 0);
  }
});
