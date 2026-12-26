import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { nativePlayback, nativeSource, NATIVE_PLAYBACK_LIMIT, NATIVE_SOURCE_LIMIT } from "../../plugin/src/core/media/native-source.ts";

const encode = (raw: Buffer) => raw.toString("base64");
const wav = "audio/wav", mp3 = "audio/mpeg";

function chunk(id: string, body: Buffer) {
  const raw = Buffer.alloc(8 + body.length + (body.length & 1));
  raw.write(id);
  raw.writeUInt32LE(body.length, 4);
  body.copy(raw, 8);
  return raw;
}

function wave(...chunks: Buffer[]) {
  return chunk("RIFF", Buffer.concat([Buffer.from("WAVE"), ...chunks]));
}

function fmt(bits = 16, channels = 1, codec = 1, size = 16, rate = 44100) {
  const raw = Buffer.alloc(size), stride = channels * bits / 8;
  raw.writeUInt16LE(size === 40 ? 0xfffe : codec);
  raw.writeUInt16LE(channels, 2);
  raw.writeUInt32LE(rate, 4);
  raw.writeUInt32LE(rate * stride, 8);
  raw.writeUInt16LE(stride, 12);
  raw.writeUInt16LE(bits, 14);
  if (size === 40) {
    raw.writeUInt16LE(22, 16);
    raw.writeUInt16LE(bits, 18);
    raw.writeUInt32LE(channels === 2 ? 3 : 4, 20);
    raw.writeUInt32LE(codec, 24);
    raw.write("00001000800000aa00389b71", 28, "hex");
  }
  return chunk("fmt ", raw);
}

function fact(frames: number) {
  const body = Buffer.alloc(4);
  body.writeUInt32LE(frames);
  return chunk("fact", body);
}

test("exact WAV replay keeps metadata, aliases and SHA-256 identify the same bytes", () => {
  const info = chunk("LIST", Buffer.concat([Buffer.from("INFO"), chunk("ISFT", Buffer.from("test\0"))]));
  const raw = wave(fmt(), info, chunk("data", Buffer.alloc(2048)), chunk("JUNK", Buffer.alloc(3)));
  const data = encode(raw);
  for (const mime of [wav, "audio/x-wav", "AUDIO/WAV"]) {
    assert.deepEqual(nativeSource(mime, data), {
      mime: wav, digest: createHash("sha256").update(raw).digest("hex"), bytes: raw.length, durationMs: 24,
    });
    assert.deepEqual(nativePlayback(mime, data), { mime: wav, data });
    assert.deepEqual(nativePlayback(mime, data, 0, 24), { mime: wav, data });
  }
});

test("FFmpeg pipe WAV needs paired unknown sizes, retains the original and writes sized clips", () => {
  const info = chunk("LIST", Buffer.concat([Buffer.from("INFO"), chunk("ISFT", Buffer.from("Lavf\0"))]));
  for (const channels of [1, 2]) {
    const format = fmt(16, channels, 1, 16, 16000), stride = 2 * channels;
    const samples = Buffer.alloc(160 * stride);
    for (let i = 0; i < samples.length; i++) samples[i] = i;
    const raw = wave(format, info, chunk("data", samples));
    const dataSize = raw.length - samples.length - 4;
    const mark = (...offsets: number[]) => {
      const result = Buffer.from(raw);
      for (const offset of offsets) result.writeUInt32LE(0xffffffff, offset);
      return result;
    };
    const stream = mark(4, dataSize), data = encode(stream);
    assert.deepEqual(nativeSource(wav, data), {
      mime: wav, digest: createHash("sha256").update(stream).digest("hex"), bytes: stream.length, durationMs: 10,
    });
    assert.deepEqual(nativePlayback(wav, data), { mime: wav, data });
    assert.deepEqual(nativePlayback(wav, data, 0, 10), { mime: wav, data });
    const clip = wave(format, chunk("data", samples.subarray(32 * stride, 144 * stride)));
    assert.deepEqual(nativePlayback(wav, data, 2, 9), { mime: wav, data: encode(clip) });
    for (const bad of [mark(4), mark(dataSize), mark(4, 16, dataSize),
      stream.subarray(0, dataSize + 4), stream.subarray(0, -1), stream.subarray(0, -channels)]) {
      assert.equal(nativeSource(wav, encode(bad)), undefined);
      assert.equal(nativePlayback(wav, encode(bad), 2, 9), undefined);
    }
  }
});

test("adjacent 44.1 kHz cuts preserve every interleaved frame, padding and float fact counts", () => {
  for (const [bits, channels, codec, size] of [
    [8, 1, 1, 16], [16, 2, 1, 18], [24, 1, 1, 40], [32, 2, 1, 40],
    [32, 1, 3, 16], [32, 2, 3, 40], [64, 2, 3, 18],
  ]) {
    const format = fmt(bits, channels, codec, size), stride = channels * bits / 8;
    const samples = Buffer.alloc(1000 * stride);
    for (let i = 0; i < samples.length; i++) samples[i] = i % 127;
    const pack = (from: number, to: number, ...meta: Buffer[]) => wave(format,
      ...(codec === 3 ? [fact(to - from)] : []), ...meta, chunk("data", samples.subarray(from * stride, to * stride)));
    const data = encode(pack(0, 1000, chunk("JUNK", Buffer.alloc(3))));
    assert.equal(nativeSource(wav, data)?.durationMs, 23);
    for (const [start, end, first, last] of [[0, 1, 0, 45], [1, 11, 45, 486], [11, 23, 486, 1000]]) {
      const clip = nativePlayback(wav, data, start, end);
      assert.ok(clip);
      assert.deepEqual(Buffer.from(clip.data, "base64"), pack(first, last));
      assert.ok(nativeSource(clip.mime, clip.data));
    }
  }
});

test("partial, malformed, empty and out-of-bounds intervals never fall back to a whole recording", () => {
  const data = encode(wave(fmt(), chunk("data", Buffer.alloc(882))));
  for (const [start, end] of [[0], [undefined, 2], [null, 1], [0, "1"], [false, 1], [NaN, 1],
    [0, Infinity], [-1, 5], [5, 5], [5, 4], [0.1, 8], [0, 1.2], [0, 11], [0, Number.MAX_SAFE_INTEGER + 1]]) {
    assert.equal(nativePlayback(wav, data, start as number, end as number), undefined);
  }
});

test("reject malformed base64, MIME mismatches and unsupported or ambiguous RIFF layouts", () => {
  const format = fmt(), samples = chunk("data", Buffer.alloc(2)), raw = wave(format, samples);
  const data = encode(raw);
  for (const invalid of ["", data.slice(0, -1), data + "    ", data.slice(0, -4) + "AB==",
    "====" + data.slice(4), "data:audio/wav;base64," + data, "____" + data.slice(4),
    "A".repeat(4 * Math.ceil(NATIVE_SOURCE_LIMIT / 3) + 4)]) {
    assert.equal(nativeSource(wav, invalid), undefined);
    assert.equal(nativePlayback(wav, invalid), undefined);
  }
  for (const mime of ["audio/raw", "audio/wav;codec=pcm", "audio/wav ", mp3]) assert.equal(nativeSource(mime, data), undefined);
  for (const invalid of [raw.subarray(0, -1), wave(samples, format), wave(format, format, samples),
    wave(format, samples, samples), wave(format, samples, fact(3)), wave(format, chunk("data", Buffer.alloc(1))),
    wave(format, samples, chunk("LIST", Buffer.from("wavl"))), wave(format, samples, chunk("plst", Buffer.alloc(4))),
    wave(format, samples, ...Array(4095).fill(chunk("JUNK", Buffer.alloc(0)))),
    wave(fmt(16, 1, 3), samples), wave(fmt(16, 1, 2), samples), wave(fmt(16, 1, 1, 16, 0), samples),
    wave(fmt(16, 1, 1, 16, 384001), samples), wave(fmt(16, 1, 1, 20), samples)]) {
    assert.equal(nativeSource(wav, encode(invalid)), undefined);
    assert.equal(nativePlayback(wav, encode(invalid), 0, 1), undefined);
  }
  for (const offset of [0, 4, 8, 16, 24, 28, 32, 34, 36, 38, 40, 44, 48, 64]) {
    const invalid = wave(fmt(16, 1, 1, 40), samples);
    invalid[offset] ^= 255;
    assert.equal(nativeSource(wav, encode(invalid)), undefined, "offset " + offset);
  }
});

test("bounded replies include WAV headers and pad bytes, and large sources can be replayed in full by parts", () => {
  const exact = encode(wave(fmt(), chunk("data", Buffer.alloc(NATIVE_PLAYBACK_LIMIT - 44))));
  assert.equal(nativePlayback(wav, exact)?.data === exact, true);
  const frames = 800000, samples = Buffer.alloc(frames * 6, 42), format = fmt(24, 2, 1, 40);
  const data = encode(wave(format, chunk("data", samples)));
  const src = nativeSource(wav, data);
  assert.ok(src?.maxSpanMs && src.durationMs);
  assert.equal(nativePlayback(wav, data), undefined);
  assert.equal(nativePlayback(wav, data, 0, src.durationMs), undefined);
  assert.equal(nativePlayback(wav, data, 0, src.maxSpanMs + 1), undefined);
  const clips: Buffer[] = [];
  for (let start = 0; start < src.durationMs; start += src.maxSpanMs) {
    const clip = nativePlayback(wav, data, start, Math.min(start + src.maxSpanMs, src.durationMs));
    assert.ok(clip);
    const raw = Buffer.from(clip.data, "base64");
    assert.ok(raw.length <= NATIVE_PLAYBACK_LIMIT);
    clips.push(raw.subarray(68));
  }
  assert.deepEqual(Buffer.concat(clips), samples);
  const metadata = chunk("JUNK", Buffer.alloc(NATIVE_PLAYBACK_LIMIT));
  assert.equal(nativeSource(wav, encode(wave(fmt(), metadata, chunk("data", Buffer.alloc(2))))), undefined);
});

test("MP3 validates complete Layer III frames and ID3 tags, supports VBR and replays only whole originals", () => {
  const frame = Buffer.alloc(417), longer = Buffer.alloc(523);
  frame.writeUInt32BE(0xfffb9000);
  longer.writeUInt32BE(0xfffba200);
  const head = Buffer.from("49443304000000000000", "hex"), tail = Buffer.alloc(128);
  tail.write("TAG");
  const raw = Buffer.concat([head, frame, longer, frame, tail]), data = encode(raw);
  for (const mime of ["audio/mp3", mp3]) {
    assert.deepEqual(nativeSource(mime, data), {
      mime: mp3, digest: createHash("sha256").update(raw).digest("hex"), bytes: raw.length,
    });
    assert.deepEqual(nativePlayback(mime, data), { mime: mp3, data });
    assert.equal(nativePlayback(mime, data, 0, 1), undefined);
  }
  const badHeader = Buffer.from(head);
  badHeader[9] = 128;
  for (const invalid of [head, raw.subarray(0, -1), Buffer.concat([badHeader, frame, frame]),
    Buffer.concat([frame, frame, frame.subarray(0, -1)]), Buffer.concat([frame, Buffer.alloc(417), frame]),
    Buffer.concat(Array(Math.ceil(NATIVE_PLAYBACK_LIMIT / frame.length)).fill(frame))]) {
    assert.equal(nativeSource(mp3, encode(invalid)), undefined);
    assert.equal(nativePlayback(mp3, encode(invalid)), undefined);
  }
});
