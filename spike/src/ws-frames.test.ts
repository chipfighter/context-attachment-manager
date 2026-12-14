// Local wire fixtures only. Check RFC examples independently of the encoder.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { constants, createDeflateRaw, deflateRawSync } from "node:zlib";
import { withZlibSlot } from "../../plugin/src/core/engine/transport.ts";
import { WsDecoder, wsFrame, wsFrameAsync } from "../../plugin/src/core/engine/ws-frames.ts";

const server = { masked: false, deflate: false, maxBytes: 2 ** 20 };
const client = { ...server, masked: true };
const pmd = { ...server, deflate: true };
const hex = (data: string) => Buffer.from(data.replaceAll(" ", ""), "hex");
const hello = Buffer.from("Hello");

// Replace the first byte only, retaining the independent mask and actual
// payload length. Large test payloads can be spread over many continuations.
function fragment(flags: number, data: Buffer, masked = false) {
  const frame = wsFrame(2, data, { masked });
  frame[0] = flags;
  return frame;
}

test("RFC 6455 masked Hello, empty ping, pong and close split at every byte", () => {
  const d = new WsDecoder(client);
  const packets = hex("818537fa213d7f9f4d5158 898001020304 8a810102030440 88820102030402ea");
  const messages = [...packets].flatMap(b => d.push(Buffer.from([b])));
  assert.deepEqual(messages, [
    { opcode: 1, compressed: false, bytes: 11, data: hello },
    { opcode: 9, compressed: false, bytes: 6, data: Buffer.alloc(0) },
    { opcode: 10, compressed: false, bytes: 7, data: Buffer.from("A") },
    { opcode: 8, compressed: false, bytes: 8, data: hex("03e8") },
  ]);
  d.finish();
  assert.throws(() => d.push(packets), /closed/);
  assert.deepEqual(wsFrame(1, hello, server), hex("810548656c6c6f"));
  assert.deepEqual(wsFrame(9, Buffer.alloc(0), server), hex("8900"));
});

test("payload lengths at 7, 16 and 64 bit boundaries; masks restart at frames, not TCP reads", () => {
  for (const opts of [client, server]) {
    for (const n of [0, 1, 125, 126, 65535, 65536, 512 * 1024 + 1]) {
      const d = new WsDecoder(opts);
      const original = randomBytes(n);
      const data = Buffer.from(original);
      const frame = wsFrame(2, data, opts);
      assert.deepEqual(data, original);
      assert.equal(frame.length, n + (n < 126 ? 2 : n < 65536 ? 4 : 10) + (opts.masked ? 4 : 0));
      const wire = Buffer.from(frame);
      const out = [];
      for (let i = 0; i < frame.length;) {
        const end = i + (i < 14 ? 1 : 1009);
        out.push(...d.push(frame.subarray(i, end)));
        i = end;
      }
      assert.deepEqual(out, [{ opcode: 2, data: original, bytes: frame.length, compressed: false }]);
      assert.deepEqual(frame, wire);
      d.finish();
    }
  }
});

test("UTF-8 is checked only after FIN, controls interleave, wire counts exclude those controls", () => {
  const d = new WsDecoder(client);
  const data = Buffer.from("图片🌊");
  const start = fragment(1, data.subarray(0, 2), true);
  const middle = fragment(0, data.subarray(2, -1), true);
  const end = fragment(128, data.subarray(-1), true);
  const ping = wsFrame(9, hello, client);
  assert.deepEqual(d.push(Buffer.concat([start, ping, middle])), [{ opcode: 9, data: hello, bytes: ping.length, compressed: false }]);
  assert.deepEqual(d.push(end), [{ opcode: 1, data, bytes: start.length + middle.length + end.length, compressed: false }]);
  d.finish();
  const abort = new WsDecoder(client);
  assert.equal(abort.push(Buffer.concat([start, wsFrame(8, Buffer.alloc(0), client)]))[0].opcode, 8);
  abort.finish();
});

test("permessage-deflate RFC 7692 compressed fragments, final bit, multiple blocks, empty output", () => {
  const d = new WsDecoder(pmd);
  assert.deepEqual(d.push(hex("4103f248cd 8900 8004c9c90700")), [
    { opcode: 9, data: Buffer.alloc(0), bytes: 2, compressed: false },
    { opcode: 1, data: hello, bytes: 11, compressed: true },
  ]);
  for (const frame of ["c108f348cdc9c9070000", "c10df24805000000ffffcac9c90700"]) {
    assert.deepEqual(d.push(hex(frame))[0].data, hello);
  }
  assert.equal(d.push(hex("c10100"))[0].data.length, 0);
  d.finish();
});

test("a real masked PMD stream carries a rolling dictionary across small, plain and control messages", async t => {
  const compressor = createDeflateRaw();
  t.after(() => { compressor.destroy(); });
  let chunks: Buffer[] = [];
  compressor.on("data", (chunk: Buffer) => chunks.push(chunk));
  async function encode(data: Buffer) {
    chunks = [];
    compressor.write(data);
    await new Promise<void>(resolve => compressor.flush(constants.Z_SYNC_FLUSH, resolve));
    const deflated = Buffer.concat(chunks);
    assert.deepEqual(deflated.subarray(-4), hex("0000ffff"));
    return fragment(0xc2, deflated.subarray(0, -4), true);
  }
  const d = new WsDecoder({ ...client, deflate: true });
  const base = randomBytes(50000);
  const first = await encode(base);
  const got = d.push(first)[0];
  assert.deepEqual(got.data, base);
  got.data.fill(0); // callers own returned data, not the decoder's history
  assert.deepEqual(d.push(await encode(hello))[0].data, hello);
  const plain = randomBytes(35000);
  assert.deepEqual(d.push(wsFrame(2, plain, client))[0].data, plain);
  assert.equal(d.push(wsFrame(9, hello, client))[0].opcode, 9);
  const again = base.subarray(-16000);
  const last = await encode(again);
  assert.ok(last.length < 1000);
  assert.deepEqual(d.push(last)[0].data, again);
  d.finish();
  for (const opts of [{ noContext: true }, { windowBits: 10 }]) {
    const fresh = new WsDecoder({ ...client, deflate: true, ...opts });
    fresh.push(first);
    assert.throws(() => fresh.push(last));
  }
});

test("independent PMD writes work both with and without takeover, including empty text", () => {
  for (const masked of [true, false]) for (const noContext of [false, true]) {
    const opts = { ...pmd, masked, noContext, windowBits: 12 };
    const d = new WsDecoder(opts);
    for (const data of [Buffer.alloc(0), hello, Buffer.from('{"input":"图片"}'), Buffer.alloc(100000, 65)]) {
      const frame = wsFrame(1, data, opts);
      assert.deepEqual(d.push(frame), [{ opcode: 1, data, bytes: frame.length, compressed: true }]);
    }
    d.finish();
  }
});

test("reject wrong direction, reserved bits, invalid opcodes, lengths, controls, UTF-8 and continuations", () => {
  for (const raw of [
    "818000000000", "a100", "9100", "c100", "8300", "8b00", "0900", "897e007e",
    "817e007d", "817f000000000000ffff", "817f8000000000000000", "8000", "01008100",
    "880100", "880203ed", "880203ee", "880203f7", "88021388", "880303e8ff", "8102c080", "0101e28001a0",
  ]) assert.throws(() => new WsDecoder(server).push(hex(raw)), /WebSocket/, raw);
  assert.throws(() => new WsDecoder(client).push(hex("8100")), /mask/);
  for (const raw of ["c900", "0100c000", "c100", "c101ff", "c106f248cdc9c907", "c109f348cdc9c907000001"]) {
    assert.throws(() => new WsDecoder(pmd).push(hex(raw)), raw);
  }
  assert.throws(() => new WsDecoder({ ...server, windowBits: 7 }));
  assert.throws(() => new WsDecoder({ ...server, maxBytes: 0 }));
  for (const [code, data] of [[0, hello], [11, hello], [8, hex("ff")], [1, hex("ff")], [10, Buffer.alloc(126)]] as const) {
    assert.throws(() => wsFrame(code, data, client));
  }
  assert.throws(() => wsFrame(9, hello, pmd));
});

test("EOF rejects partial headers, bodies and logical fragments; malformed state cannot be reused", () => {
  for (const raw of ["81", "817e00", "81050102", "0100", "0201410000"]) {
    const d = new WsDecoder(server);
    assert.deepEqual(d.push(hex(raw)), []);
    assert.throws(() => d.finish(), /incomplete/);
  }
  const d = new WsDecoder(client);
  d.push(hex("81800102"));
  assert.throws(() => d.finish(), /incomplete/);
  const broken = new WsDecoder(server);
  assert.throws(() => broken.push(hex("ff00")));
  assert.throws(() => broken.push(hex("8100")), /closed/);
});

test("a completion sharing a TCP chunk with another frame is not a safe close boundary", () => {
  const d = new WsDecoder(server);
  assert.equal(d.atBoundary, true);
  const full = wsFrame(1, hello, server);
  assert.equal(d.push(Buffer.concat([full, hex("01")])).length, 1);
  assert.equal(d.atBoundary, false);
  d.push(hex("02 61"));
  assert.equal(d.atBoundary, false);
  d.push(hex("62 8900"));
  assert.equal(d.atBoundary, false); // even after the complete interleaved ping
  d.push(hex("8000"));
  assert.equal(d.atBoundary, true);
  d.push(hex("8800"));
  assert.equal(d.atBoundary, true);
  d.finish();
  assert.equal(d.atBoundary, true);
});

test("bound declared, fragmented and inflated payloads, independent of socket chunk boundaries", () => {
  const opts = { ...pmd, maxBytes: 100 };
  assert.throws(() => new WsDecoder(opts).push(hex("8265")), /too large/);
  assert.throws(() => new WsDecoder(opts).push(hex("827f0000000100000000")), /too large/);
  const d = new WsDecoder(opts);
  d.push(fragment(2, Buffer.alloc(99)));
  assert.throws(() => d.push(hex("8002")), /too large/);
  const exactly = wsFrame(2, Buffer.alloc(100), opts);
  assert.equal(new WsDecoder(opts).push(exactly)[0].data.length, 100);
  const huge = wsFrame(2, Buffer.alloc(32768), opts);
  assert.ok(huge.length < 100);
  assert.throws(() => new WsDecoder(opts).push(huge), { code: "ERR_BUFFER_TOO_LARGE" });
});

test("large PMD jobs share HTTP compression slots; small, plain and control messages stay independent", async () => {
  const data = randomBytes(256 * 1024);
  const sync = wsFrame(2, data, pmd);
  assert(sync.length > data.length);
  const decoder = new WsDecoder(pmd);
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const leases = Array.from({ length: 4 }, () => withZlibSlot(() => wait));
  const ready: string[] = [];
  const write = wsFrameAsync(2, data, pmd).then(frame => { ready.push("large"); return frame; });
  const read = decoder.pushAsync(sync).then(messages => { ready.push("decoded"); return messages; });
  const plain = wsFrameAsync(2, data, server).then(() => ready.push("plain"));
  const small = wsFrameAsync(1, hello, pmd).then(() => ready.push("small"));
  const control = new WsDecoder(pmd).pushAsync(hex("8900")).then(() => ready.push("control"));
  try {
    await setImmediate();
    assert.deepEqual(ready.sort(), ["control", "plain", "small"]);
    assert.equal(decoder.atBoundary, false);
    assert.throws(() => decoder.push(sync), /in progress/);
    await assert.rejects(decoder.pushAsync(sync), /in progress/);
    assert.throws(() => decoder.finish(), /in progress/);
  } finally {
    release();
    await Promise.all([...leases, plain, small, control]);
  }
  assert.deepEqual(await write, sync);
  assert.deepEqual(await read, [{ opcode: 2, compressed: true, data, bytes: sync.length }]);
  assert(decoder.atBoundary);
  decoder.finish();
});

test("async fragmented masked PMD updates the dictionary before the next message in the same read", async () => {
  const opts = { ...client, deflate: true };
  const data = randomBytes(400000);
  const raw = deflateRawSync(data, { finishFlush: constants.Z_SYNC_FLUSH }).subarray(0, -4);
  const again = data.subarray(-16000);
  const reuse = deflateRawSync(again, { dictionary: data.subarray(-32768), finishFlush: constants.Z_SYNC_FLUSH }).subarray(0, -4);
  assert(reuse.length < 1000);
  const first = fragment(0x42, raw.subarray(0, 200000), true);
  const last = fragment(0x80, raw.subarray(200000), true);
  const ping = wsFrame(9, hello, client);
  const next = fragment(0xc2, reuse, true);
  const d = new WsDecoder(opts);
  assert.deepEqual(await d.pushAsync(first.subarray(0, 123)), []);
  assert.deepEqual(await d.pushAsync(first.subarray(123)), []);
  assert.deepEqual(await d.pushAsync(Buffer.concat([ping, last, next])), [
    { opcode: 9, data: hello, compressed: false, bytes: ping.length },
    { opcode: 2, data, compressed: true, bytes: first.length + last.length },
    { opcode: 2, data: again, compressed: true, bytes: next.length },
  ]);
  const text = Buffer.from(JSON.stringify({ image: data.toString("base64") }));
  const large = await wsFrameAsync(1, text, opts);
  assert.deepEqual((await d.pushAsync(large))[0].data, text);
  d.finish();
});

test("async PMD enforces inflation, UTF-8 and end-of-stream checks and poisons malformed decoders", async () => {
  const data = Buffer.concat([hex("ff"), randomBytes(300000), Buffer.alloc(300000)]);
  const wire = await wsFrameAsync(2, data, pmd);
  assert(wire.length > 256 * 1024 && wire.length < 350000);
  const bounded = new WsDecoder({ ...pmd, maxBytes: 350000 });
  await assert.rejects(bounded.pushAsync(wire), { code: "ERR_BUFFER_TOO_LARGE" });
  await assert.rejects(bounded.pushAsync(wire), /closed/);
  const truncated = fragment(0xc2, wire.subarray(10, -1));
  await assert.rejects(new WsDecoder(pmd).pushAsync(truncated));
  wire[0] = 0xc1;
  await assert.rejects(new WsDecoder(pmd).pushAsync(wire), /UTF-8/);
  await assert.rejects(wsFrameAsync(1, data, pmd), /UTF-8/);
  await assert.rejects(wsFrameAsync(2, data, { ...pmd, windowBits: 7 }), /window/);
});
