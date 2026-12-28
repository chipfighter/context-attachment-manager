import assert from "node:assert/strict";
import { constants } from "node:http2";
import test from "node:test";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodexRecovery, recoveryNotice } from "../../plugin/src/adapters/codex/recovery.ts";
import { line, startThread, THREAD, turn } from "./testfixtures.ts";

const reset = { proto: "h2", connectionId: 1, rstCode: constants.NGHTTP2_PROTOCOL_ERROR };
const http1 = { proto: "http/1.1" };
const direct = { host: "service.example", port: 443, secure: true, via: null };
const proxy = { ...direct, via: { host: "proxy.example", port: 8080 } };

function isolate() {
  const state = new CodexRecovery();
  const start = (at: number) => state.connection("a", direct, at);
  start(0).finish("failure", reset, 0);
  const fresh = start(1);
  assert.equal(fresh.options.h2Connection, "fresh");
  fresh.finish("failure", { ...reset, connectionId: 2 }, 1);
  assert.equal(start(2).options.http1Only, true);
  assert.equal(state.active("a", 2), undefined);
  assert.equal(state.pending("a", 2), undefined);
  return start;
}

test("a reset storm advances one generation, scoped to the thread and outbound route", () => {
  const state = new CodexRecovery();
  const start = (at: number) => state.connection("a", direct, at);
  start(0).finish("cancel", reset, 1);
  start(2).finish("cut", reset, 3);
  start(4).finish("failure", { ...reset, resetSource: "local" }, 5);
  const old = [6, 7, 8, 9].map(start);
  assert.equal(old[0].options.h2Connection, undefined);
  old[0].finish("failure", reset, 10);
  old[1].finish("failure", reset, 11);
  old[2].headers();
  old[2].finish("complete", reset, 12);
  assert.equal(state.connection("a", proxy, 13).options.h2Connection, undefined);
  assert.equal(state.connection("b", direct, 13).options.h2Connection, undefined);
  const fresh = start(14);
  assert.equal(fresh.options.h2Connection, "fresh");
  fresh.finish("complete", { proto: "h2", connectionId: 4 }, 15);
  old[3].finish("failure", reset, 16);
  assert.equal(start(17).options.h2Connection, 4);
  assert.equal(state.active("a", 18), undefined);
});

test("only the first fresh attempt tests H2 and only its outcome counts", () => {
  const state = new CodexRecovery();
  const start = (at: number) => state.connection("a", direct, at);
  start(0).finish("failure", reset, 0);
  const first = start(1);
  assert.equal(first.options.h2Connection, "fresh");
  const siblings = [2, 3, 4, 5, 6].map(start);
  for (const other of siblings) assert.equal(other.options.http1Only, true);
  for (const other of siblings.slice(0, 3)) other.finish("failure", http1, 7);
  assert.equal(state.active("a", 7), undefined);
  assert.equal(start(8).options.http1Only, true);
  first.finish("cancel", {}, 9);
  const retry = start(10);
  assert.equal(retry.options.h2Connection, "fresh");
  siblings[3].finish("complete", http1, 11);
  assert.equal(start(12).options.http1Only, true);
  retry.finish("complete", { proto: "h2", connectionId: 9 }, 13);
  siblings[4].finish("failure", http1, 14);
  assert.equal(start(15).options.h2Connection, 9);
});

test("a CANCEL without a client abort backs off during both kinds of probe", () => {
  const state = new CodexRecovery();
  const start = (at: number) => state.connection("a", direct, at);
  start(0).finish("failure", reset, 0);
  start(1).finish("unknown-cancel", {}, 2);
  assert.equal(start(3).options.http1Only, true);
  start(4).finish("complete", http1, 5);
  const next = start(30006);
  assert.equal(next.options.h2Connection, "fresh");
  next.finish("unknown-cancel", {}, 30007);
  assert.equal(start(30008).options.http1Only, true);
  start(30009).finish("complete", http1, 30010);
  assert.equal(start(90009).options.http1Only, true);
  assert.equal(start(90010).options.h2Connection, "fresh");
});

test("cooldown follows completion of a slow transfer, then only one new request probes HTTP/2", () => {
  const start = isolate();
  const slow = start(3);
  slow.headers();
  const late = start(130000);
  assert.equal(late.options.http1Only, true);
  slow.finish("complete", http1, 140000);
  start(150000).finish("complete", http1, 160000);
  assert.equal(start(169999).options.http1Only, true);
  const probe = start(170000);
  assert.equal(probe.options.h2Connection, "fresh");
  probe.headers();
  const concurrent = start(170001);
  assert.equal(concurrent.options.http1Only, true);
  late.finish("failure", http1, 170002);
  probe.finish("complete", { proto: "h2", connectionId: 7 }, 171000);
  concurrent.finish("failure", http1, 171001);
  assert.equal(start(171002).options.h2Connection, 7);
});

test("probe cancellation releases the slot, failed probes back off and do not renew the absolute limit", () => {
  const start = isolate();
  start(3).finish("complete", http1, 100);
  start(30100).finish("cancel", {}, 30101);
  const retry = start(30102);
  assert.equal(retry.options.h2Connection, "fresh");
  retry.finish("failure", reset, 35000);
  start(35001).finish("complete", http1, 40000);
  assert.equal(start(99999).options.http1Only, true);
  const second = start(100000);
  assert.equal(second.options.h2Connection, "fresh");
  second.finish("cut", reset, 100001);
  start(100002).finish("complete", http1, 110000);
  assert.equal(start(229999).options.http1Only, true);
  const expired = start(230000);
  assert.equal(expired.options.h2Connection, "fresh");
  assert.equal(start(300000).options.http1Only, true);
  assert.equal(start(300001).options.http1Only, undefined);
  expired.finish("failure", reset, 300002);
  assert.equal(start(300003).options.http1Only, undefined);
});

test("a failed fallback shortens the wait and HTTP/1.1 negotiated during a probe cannot confirm HTTP/2", () => {
  const start = isolate();
  start(3).finish("complete", http1, 10);
  start(11).finish("failure", http1, 20);
  start(21).finish("cut", http1, 30);
  assert.equal(start(5019).options.http1Only, true);
  const probe = start(5020);
  assert.equal(probe.options.h2Connection, "fresh");
  probe.finish("complete", http1, 5100);
  assert.equal(start(5101).options.http1Only, true);
});

test("Codex recovery counts consecutive failures per task and expires without another request", () => {
  const state = new CodexRecovery();
  for (const at of [0, 1000, 301000, 302000]) state.record("a", true, at);
  assert.equal(state.active("a", 302001), undefined);
  state.record("a", false, 302002);
  for (const at of [303000, 304000]) state.record("a", true, at);
  assert.equal(state.active("a", 304001), undefined);
  assert.ok(state.record("a", true, 305000));
  assert.equal(state.active("a", 305001)?.notice, "pending");
  assert.equal(state.active("b", 305001), undefined);
  state.record("a", true, 420000);
  assert.equal(state.active("a", 424999)?.notice, "pending");
  assert.equal(state.active("a", 425000), undefined);
  assert.ok(state.pending("a", 425000));
  assert.equal(state.pending("a", 1205000), undefined);
  state.record("a", true, 425001);
  assert.equal(state.active("a", 425002), undefined);
});

test("the recovery message is outbound only and respects the turn, output format and budget", () => {
  using data = mkdtempDisposableSync(join(tmpdir(), "cam-notice-"));
  const user = { type: "message", role: "user", content: [{ type: "input_text", text: "Hello" }] };
  const input = [user];
  const context = (disabled_plugin_ids: string[]) => turn("t") + line("turn_context", { turn_id: "t", disabled_plugin_ids });
  const other = THREAD.slice(0,-1) + "f";
  startThread(data.path, THREAD, { source: "cli" }, 0, context([]));
  startThread(data.path, other, { source: "cli" }, 0, context(["codex-attachment-manager@local"]));
  const notice = (json: object, id = THREAD, limit = 4096, turnId = "t") =>
    recoveryNotice({ json, text: JSON.stringify(json) }, id, turnId, data.path, "zh", limit);
  const raw = notice({ input });
  assert.ok(raw);
  const parsed = JSON.parse(raw.toString());
  assert.deepEqual(parsed.input[0], user);
  assert.match(parsed.input[1].content[0].text, /CAM/);
  assert.deepEqual(input, [user]);
  assert.equal(notice({ input }, THREAD, raw.length - 1), undefined);
  assert.equal(notice({ input }, THREAD, 4096, "old"), undefined);
  assert.equal(notice({ input }, other), undefined);
  for (const change of [{ input: [...input, { type: "function_call_output" }] }, { previous_response_id: "r" },
    { text: { format: { type: "json_schema" } } }, { tool_choice: "required" }, { n: 2 ** 54 }])
    assert.equal(notice({ input, ...change }), undefined);
});
