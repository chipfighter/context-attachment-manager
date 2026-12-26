import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Duplex } from "node:stream";
import { setImmediate as tick } from "node:timers/promises";
import test, { type TestContext } from "node:test";
import { manageSocket, WsTurn } from "../../plugin/src/adapters/codex/ws.ts";
import { WsRecovery } from "../../plugin/src/adapters/codex/ws-recovery.ts";
import { wsFrame } from "../../plugin/src/core/engine/ws-frames.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { THREAD, line, startThread, turn } from "./testfixtures.ts";

type Json = Record<string, any>;
const receipt = "CAM-AUDIO-" + "a".repeat(32);
const user = { type: "message", role: "user", content: [{ type: "input_text", text: "quoted " + receipt }] };
const call = { type: "custom_tool_call", name: "exec", call_id: "one", input: "listen()" };
const result = { type: "custom_tool_call_output", call_id: "one", output: receipt };
const bytes = (value: Json) => Buffer.from(JSON.stringify(value));
const frame = (input: Json[], previous_response_id?: string) => bytes({
  type: "response.create", model: "offline", client_metadata: { thread_id: THREAD, turn_id: "t" },
  input, previous_response_id,
});
const done = (id: string, output: Json[] = []) => bytes({
  type: "response.completed", response: { id, output, status: "completed" },
});
function setup(t: TestContext) {
  const root = mkdtempDisposableSync(join(tmpdir(), "cam-audio-ws-"));
  t.after(() => root.remove());
  const sessionsDir = join(root.path, "sessions"), dir = join(root.path, "selection");
  startThread(sessionsDir, THREAD, { source: "cli" }, 0, turn("t") + line("response_item", user));
  writeSelection({ threadId: THREAD, auto: true, autoSince: new Date().toISOString(), unchecked: {} }, dir);
  return { threadId: THREAD, sessionsDir, dir };
}

test("a compressed receipt-only first frame is held through the async decision and refused before any upstream bytes", async t => {
  const recovery = new WsRecovery(), events: Json[] = [];
  const client = new Duplex({ read() {}, write(_data, _enc, done) { done(); } });
  const sent: Buffer[] = [];
  const provider = new Duplex({ read() {}, write(data, _enc, done) { sent.push(data); done(); } });
  t.after(() => { client.destroy(); provider.destroy(); });
  const head = wsFrame(1, frame([result]), { masked: true, deflate: true });
  const decision = Promise.withResolvers<boolean>();
  const pending = Promise.withResolvers<Json>();
  const closed = once(client, "close");
  const busy = manageSocket(client, provider, head, {
    ...setup(t), ...recovery.open(THREAD)!, key: "dGhlIHNhbXBsZSBub25jZQ==", offer: "permessage-deflate",
    audioHttp(turnId, request) {
      pending.resolve({ turnId, input: request.input });
      return decision.promise;
    },
    log: event => events.push(event),
    observeInput: () => events.push({ observed: true }),
  });
  provider.push(Buffer.from([
    "HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade",
    "Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=", "Sec-WebSocket-Extensions: permessage-deflate", "", "",
  ].join("\r\n")));
  assert.deepEqual(await pending.promise, { turnId: "t", input: [result] });
  assert(busy());
  assert.deepEqual(sent, []);
  decision.resolve(true);
  await closed;
  assert(provider.destroyed);
  assert.deepEqual(sent, []);
  assert.deepEqual(events, [{ frame: "fallback", reason: "audio requires HTTP" }]);
  assert.equal(recovery.open(THREAD), undefined);
  assert(recovery.open("unrelated"));
  assert(recovery.open(THREAD, Date.now() + 60_001));
});

test("prewarm and quoted text pass unchanged, the matching tool delta and full reconnect both request HTTP", async t => {
  const seen: Json[] = [];
  const ctx = { ...setup(t), audioHttp(turnId: string, request: Json) {
    seen.push({ turnId, previous: request.previous_response_id, input: request.input });
    return request.input.some((item: Json) => item.type === result.type && item.call_id === call.call_id && item.output === receipt);
  }};
  const socket = new WsTurn(ctx);
  const warm = bytes({ type: "response.create", generate: false, input: [], client_metadata: { thread_id: THREAD } });
  assert.equal((await socket.prepare(warm)).data, warm);
  socket.observe(done("warm"));
  const text = frame([user], "warm");
  assert.equal((await socket.prepare(text)).data, text);
  socket.observe(done("tool", [call]));
  await assert.rejects(socket.prepare(frame([result], "tool")), /audio requires HTTP/);
  await assert.rejects(new WsTurn(ctx).prepare(frame([user, call, result])), /audio requires HTTP/);
  assert.deepEqual(seen, [
    { turnId: "t", previous: "warm", input: [user] },
    { turnId: "t", previous: "tool", input: [result] },
    { turnId: "t", previous: undefined, input: [user, call, result] },
  ]);
});

test("a host can require HTTP before the first prompt without a marker, only after protocol validation", async t => {
  const ctx = setup(t);
  let checked = 0, offers = 0;
  const socket = new WsTurn({ ...ctx,
    audioHttp: (_turn, request) => { checked++; return request.model === "offline"; },
    handoff: async () => { offers++; return null; },
  });
  const plain = [{ ...user, content: [{ type: "input_text", text: "play" }] }];
  await assert.rejects(socket.prepare(frame(plain, "unknown")), /unknown response/);
  await assert.rejects(socket.prepare(frame(plain)), /audio requires HTTP/);
  assert.equal(checked, 1);
  assert.equal(offers, 0);
  assert(!socket.busy);
});

test("a split compressed terminal event grants audio inheritance only after the client write succeeds",
  {timeout: 20000}, async t => {
    for (const cancel of [false,true]) {
      const started = Promise.withResolvers<void>(), blocked = Promise.withResolvers<() => void>();
      let sent = false, confirmed = 0, hold = false;
      const receipts: Json[] = [];
      const client = new Duplex({read(){},write(_chunk,_encoding,finish) {
        if (hold) blocked.resolve(finish);
        else finish();
      }});
      const provider = new Duplex({read(){},write(_chunk,_encoding,finish) {
        started.resolve();
        finish();
      }});
      t.after(()=>{client.destroy();provider.destroy();});
      const recovery = new WsRecovery(), request = frame([user]);
      manageSocket(client,provider,wsFrame(1,request,{masked:true,deflate:true}),{
        ...setup(t), ...recovery.open(THREAD)!, key:"dGhlIHNhbXBsZSBub25jZQ==",offer:"permessage-deflate",
        log(e) { if(e.frame==="audio-complete")receipts.push(e); }, audioWs:async()=>({
          raw:request,counts:{},next:{attempt:Symbol(),settings:"x",digest:"y",cutoff:0,issued:0,
            namespace:true,groups:0,clips:0,decoded:0,actions:1},
          commit(){sent=true;return true;},complete(){confirmed++;return true;},
        }),
      });
      provider.push(Buffer.from(["HTTP/1.1 101 Switching Protocols","Upgrade: websocket","Connection: Upgrade",
        "Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=","Sec-WebSocket-Extensions: permessage-deflate","",""
      ].join("\r\n")));
      await started.promise;
      assert(sent);
      const message = wsFrame(1,done("resp",[{...call,id:"ctc_synthetic"}]),{masked:false,deflate:true});
      provider.push(message.subarray(0,-1));
      await tick();
      assert.equal(confirmed,0);
      hold = true;
      provider.push(message.subarray(-1));
      const finish = await blocked.promise;
      assert.equal(confirmed,0);
      if (cancel) client.destroy();
      finish();
      await tick();
      assert.equal(confirmed,cancel ? 0 : 1);
      assert.deepEqual(receipts,cancel ? [] : [{frame:"audio-complete",inputTokens:null,cachedTokens:null}]);
    }
  });
