// Optional real-size local replay through the managed WS bridge. Synthetic
// duplexes replace the client and provider. No account or socket is needed.
import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Duplex } from "node:stream";
import { setImmediate } from "node:timers/promises";
import { manageSocket } from "../../plugin/src/adapters/codex/ws.ts";
import { WS_INPUT_LIMIT } from "../../plugin/src/adapters/codex/replay.ts";
import { WsDecoder, wsFrame, wsFrameAsync } from "../../plugin/src/core/engine/ws-frames.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { buildOf } from "../../plugin/src/engine.ts";
import { capacityFixture } from "./codex-capacity-fixture.ts";
import { checkTools } from "./codex-wire-fixture.ts";

const key = "dGhlIHNhbXBsZSBub25jZQ==", offer = "permessage-deflate";
const upgrade = Buffer.from(["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade",
  "Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=", "Sec-WebSocket-Extensions: " + offer, "", ""].join("\r\n"));
const MiB = 1024 ** 2;
const opts = { deflate: true, masked: true, maxBytes: WS_INPUT_LIMIT };
type Fixture = ReturnType<typeof capacityFixture>;
type Seen = Record<string, any>;

async function attempt({ ctx,input }: Fixture, wire: Buffer, setting: string, target: number) {
  if (setting) process.env.CAM_MAX_BODY_MIB = setting;
  else delete process.env.CAM_MAX_BODY_MIB;
  process.env.CAM_CODEX_REPLAY_MIB = String(target);
  const logs: Seen[] = [];
  let delivered!: (value: Buffer | null) => void, timer!: NodeJS.Timeout;
  const sent = new Promise<Buffer | null>((resolve,reject) => {
    delivered = resolve;
    timer = setTimeout(() => reject(Error("bridge timed out")), 90000);
  });
  const client = new Duplex({ read() {}, write(_chunk,_,cb) { cb(); } });
  const server = new Duplex({ read() {}, write(chunk,_,cb) { delivered(chunk); cb(); } });
  let count = 0, confirmed = 0;
  try {
    manageSocket(client,server,Buffer.alloc(0),{...ctx,key,offer,
      fallback() { count++; delivered(null); }, log(row) { logs.push(row); }, onUsage() { confirmed++; }});
    server.push(upgrade);
    await setImmediate();
    for (let offset = 0; offset < wire.length; offset += 65536) client.push(wire.subarray(offset, offset+65536));
    const frame = await sent;
    if (!frame) {
      assert.equal(count, 1);
      assert(!logs.some(l => l.frame === "input"));
      return { accepted: false, forwarded: 0 };
    }
    const decoder = new WsDecoder(opts);
    const [message] = await decoder.pushAsync(frame);
    decoder.finish();
    const log = logs.find(l => l.frame === "input");
    assert(log && message.data.length === log.rewrite.decodedAfter);
    assert(message.data.length <= Math.min(target * MiB,WS_INPUT_LIMIT));
    const items = JSON.parse(message.data.toString()).input;
    const kept = checkTools(input, items, true);
    const ids = items.filter((item: Seen) => Array.isArray(item.output) &&
      item.output.some((p: Seen) => p.type === "input_image")).map((i: Seen) => i.call_id);
    assert.equal(ids.at(-1),input.at(-1)!.call_id);
    const done = Buffer.from(JSON.stringify({ type: "response.completed", response: { id: "r", status: "completed", output: [] } }));
    server.push(wsFrame(1,done,{masked:false}));
    await setImmediate();
    assert.equal(confirmed,1);
    assert.equal(count,0);
    return { accepted:true, forwarded:1, kept, ids, decoded: message.data.length, encoded: frame.length,
      verifiedHistory: log.verifiedHistory ?? 0 };
  } finally {
    clearTimeout(timer);
    client.destroy();
    server.destroy();
  }
}

export async function ingressWS(large: boolean) {
  using temp = mkdtempDisposableSync(join(tmpdir(),"cam-ws-history-"));
  const before = { CAM_LANG:process.env.CAM_LANG, CAM_MAX_BODY_MIB:process.env.CAM_MAX_BODY_MIB,
    CAM_CODEX_REPLAY_MIB:process.env.CAM_CODEX_REPLAY_MIB };
  try {
    process.env.CAM_LANG = "zh";
    const side = large ? 1344 : 236;
    const fixture = capacityFixture(temp.path, side);
    for (let i=0; i<6; i++) fixture.append();
    const {ctx,input} = fixture;
    const data = Buffer.from(JSON.stringify({type:"response.create",model:"synthetic",
      client_metadata:{thread_id:ctx.threadId,turn_id:ctx.turnId},input}));
    const wire = await wsFrameAsync(1,data,opts);
    const loose = large ? 32 : 1, tight = large ? 16 : 1;
    assert(data.length > loose*MiB && data.length <= 2*loose*MiB);
    const absolute = await attempt(fixture,wire,large?"256":"1",loose);
    assert.equal(absolute.forwarded,0);
    const first = await attempt(fixture,wire,"",loose);
    assert(first.accepted && first.kept === 4);
    if (large) assert.equal(first.verifiedHistory,data.length-WS_INPUT_LIMIT);
    const second = await attempt(fixture,wire,"",tight);
    assert(second.accepted && second.kept === (large ? 2 : 4));
    const reset = await attempt(fixture,wire,"",loose);
    assert.deepEqual(reset,second);
    const at="2026-09-24T10:00:00Z";
    const pinned = Object.fromEntries(Array.from({length:6},(_,i)=>["function_call_output:s"+(i+1)+"#0",
      {id:"IMG-00"+(i+1),at}]));
    writeSelection({threadId:ctx.threadId,auto:true,autoSince:at,unchecked:{},pinned},ctx.dir);
    const locked = await attempt(fixture,wire,"",loose);
    assert.equal(locked.forwarded,0);
    return {build:buildOf(),side,loose,tight,native:{decoded:data.length,encoded:wire.length},
      absolute,first,second,reset,locked};
  } finally {
    for(const [k,v] of Object.entries(before)){
      if(v===undefined)delete process.env[k]; else process.env[k]=v;
    }
  }
}

if (import.meta.main) console.log(JSON.stringify(await ingressWS(process.argv.includes("--large")),null,2));
