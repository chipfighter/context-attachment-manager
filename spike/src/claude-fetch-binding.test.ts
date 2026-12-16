// One-time ownership of Claude Code image calls. No real sessions or model service.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ClaudeFetchBindings } from "../../plugin/src/adapters/claude/fetch-binding.ts";

const owner = randomUUID(), session = randomUUID();
const request = { owner, call: "toolu_one", ids: ["IMG-001", "IMG-002"] };
const bind = { op: "bind", ...request, session };
const take = { op: "take", ...request };

test("Claude fetches match the service, native tool ID and ordered selection exactly once", () => {
  const state = new ClaudeFetchBindings();
  const other = randomUUID();
  assert.equal(state.handle(bind).status, 200);
  assert.equal(state.handle({ ...bind, owner: other, session: other }).status, 200);
  assert.equal(state.handle({ ...bind, call: "toolu_two" }).status, 200);
  assert.equal(state.handle({ ...take, owner: other }).body.session, other);
  assert.equal(state.handle({ ...take, call: "toolu_two" }).body.session, session);
  assert.equal(state.handle(take).body.session, session);
  assert.notEqual(state.handle(take).status, 200);
  assert.notEqual(state.handle(bind).status, 200);
});

test("conflicts, changed images or PDF pages and racing reuse cannot redirect a call", () => {
  const state = new ClaudeFetchBindings();
  state.handle(bind);
  assert.notEqual(state.handle({ ...bind, session: randomUUID() }).status, 200);
  assert.notEqual(state.handle(take).status, 200);
  for (const change of [{ ids: [...request.ids].reverse() }, { ids: ["IMG-003"] }, { pages: "2" }]) {
    const call = randomUUID();
    state.handle({ ...bind, call });
    assert.notEqual(state.handle({ ...take, call, ...change }).status, 200);
    assert.notEqual(state.handle({ ...take, call }).status, 200);
  }
  const pdf = { call: randomUUID(), ids: ["PDF-001"], pages: "3-4" };
  state.handle({ ...bind, ...pdf });
  assert.notEqual(state.handle({ ...take, ...pdf, pages: "1" }).status, 200);
});

test("switch and expiry invalidate pending lookups without cancelling another session", () => {
  let ms = 0;
  const state = new ClaudeFetchBindings(() => ms);
  state.handle(bind);
  const newer = { session: randomUUID(), call: "toolu_two" };
  state.handle({ ...bind, ...newer });
  state.handle({ op: "end", owner, session });
  assert.notEqual(state.handle(take).status, 200);
  assert.equal(state.handle({ ...take, call: newer.call }).body.session, newer.session);
  state.handle({ ...bind, call: "toolu_late" });
  ms += 300_000;
  assert.notEqual(state.handle({ ...take, call: "toolu_late" }).status, 200);
});

test("malformed binding messages never supply a session", () => {
  const state = new ClaudeFetchBindings();
  for (const input of [null, {}, [], { ...bind, session: "" }, { ...bind, call: ["toolu_one"] },
      { ...bind, ids: [null] }, { ...bind, owner: [owner] }, { ...bind, pages: {} }, { ...bind, call: "" }]) {
    assert.notEqual(state.handle(input).status, 200);
  }
  assert.notEqual(state.handle(take).status, 200);
});
