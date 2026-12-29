// Exercise the bundle's event handlers without dsh or a provider.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

export const IMAGE_OFFLOAD_REQUIRED_CODE = "synthetic-image-budget";
export const imageOffloadProjection = {};
export class LlmError extends Error {
  code = IMAGE_OFFLOAD_REQUIRED_CODE;
  failure: { offloadImages: unknown };
  constructor(count: unknown) {
    super();
    this.failure = { offloadImages: count };
  }
}

async function harness() {
  const plugin = new URL("../../plugin/src/adapters/dsh/index.js", import.meta.url).href;
  const peers = new Set(["@deepseek-ai/dsh-llm", "@deepseek-ai/dsh-compaction-image-offload/projection"]);
  const hooks = registerHooks({ resolve(name, context, next) {
    if (context.parentURL === plugin && peers.has(name)) return { shortCircuit: true, url: import.meta.url };
    return next(name, context);
  } });
  type Handler = (args: object, next: () => string) => unknown;
  const handlers: Record<string, Handler> = {};
  try {
    const { apply } = await import(plugin);
    apply({
      sessions: { registerMessageProjection: (projection: unknown) => assert.equal(projection, imageOffloadProjection) },
      on(name: string, handler: Handler) { handlers[name] = handler; },
    });
  } finally {
    hooks.deregister();
  }

  const nodes: number[] = [];
  const events = new Map<number, { seq: number; type: string; content: { type: string; path: string }[] }>();
  const marked = new Set<number>();
  const session = {
    surface: { nodes },
    eventAt: (seq: number) => events.get(seq),
    deriveEventMessage: (event: { seq: number; content: object[] }) => ({
      content: event.content.map(block => ({ ...block, offloaded: marked.has(event.seq) })),
    }),
    append(type: string, { targets }: { targets: { seq: number; imageIndexes: number[] }[] }) {
      assert.equal(type, "image/offload");
      for (const { seq, imageIndexes } of targets) {
        assert.deepEqual(imageIndexes, [0]);
        assert.equal(marked.has(seq), false, "do not mark an occurrence twice");
        marked.add(seq);
      }
    },
  };
  const agent = { session };
  const signal = new AbortController().signal;
  return {
    events, marked,
    add(seq: number, type = "tool/result", path = `/readonly/${seq}`) {
      nodes.push(seq);
      events.set(seq, { seq, type, content: [{ type: "image", path }] });
    },
    step: (turn: number) => handlers["agent/pre-step"]({ agent, turn, signal }, () => "next"),
    request: (offloadImages: unknown, code = IMAGE_OFFLOAD_REQUIRED_CODE, abort = signal) =>
      handlers["agent/request-error"]({ agent, failure: { code, offloadImages }, signal: abort }, () => "next"),
    summary: (error: Error, sourceEventSeqs = nodes, abort = signal) =>
      handlers["compaction/summary-error"]({ session, sourceEventSeqs, error, signal: abort }, () => "next"),
  };
}

test("dsh only retries an explicit, satisfiable image budget failure", async () => {
  const h = await harness();
  h.add(1, "user/message");
  h.add(2);
  assert.equal(h.request(1, "413"), "next");
  assert.equal(h.request(1, "permission_denied"), "next");
  assert.equal(h.request(1, IMAGE_OFFLOAD_REQUIRED_CODE, AbortSignal.abort()), "next");
  assert.equal(h.summary(new Error("413")), "next");
  assert.throws(() => h.summary(new LlmError(1), [2], AbortSignal.abort()), { name: "AbortError" });
  for (const count of [undefined, null, NaN, Infinity, -1, 0, 1.5, "1", 3]) {
    assert.equal(await h.request(count), "next", String(count));
    assert.equal(h.summary(new LlmError(count)), "next", String(count));
  }
  assert.equal(h.summary(new LlmError(2), [2, 2]), "next");
  assert.equal(h.marked.size, 0);
  assert.equal(h.summary(new LlmError(1), [2]), true);
  assert.equal(h.summary(new LlmError(1), [2]), "next");
  assert.deepEqual([...h.marked], [2]);
});

test("dsh keeps read-back images in the current turn and respects durable marks across steps", async () => {
  const h = await harness();
  h.add(1, "user/message");
  h.step(1);
  for (let i = 2; i <= 26; i++) h.add(i);
  h.add(27, "tool/result", "/readonly/1");
  const original = structuredClone(h.events);
  h.step(1);
  assert.deepEqual([...h.marked], [1]);
  assert.deepEqual(await h.request(2), { kind: "retry" });
  assert.deepEqual([...h.marked], [1, 2, 3]);
  h.step(1);
  assert.deepEqual([...h.marked], [1, 2, 3]);
  h.step(2);
  assert.deepEqual([...h.marked], [...original.keys()]);
  assert.equal(h.request(1), "next");
  assert.deepEqual(h.events, original);
});
