import assert from "node:assert/strict";
import test from "node:test";
import { inspectWav, renderWav, type AudioRange } from "../../plugin/src/core/media/wav.ts";

function chunk(id: string, body: Buffer) {
  const bytes = Buffer.alloc(8 + body.length + (body.length & 1));
  bytes.write(id);
  bytes.writeUInt32LE(body.length, 4);
  body.copy(bytes, 8);
  return bytes;
}

function wave(...chunks: Buffer[]) {
  return chunk("RIFF", Buffer.concat([Buffer.from("WAVE"), ...chunks]));
}

function format(rate: number, channels: number, size = 16) {
  const fmt = Buffer.alloc(size);
  fmt.writeUInt16LE(size === 40 ? 0xfffe : 1, 0);
  fmt.writeUInt16LE(channels, 2);
  fmt.writeUInt32LE(rate, 4);
  fmt.writeUInt32LE(rate * channels * 2, 8);
  fmt.writeUInt16LE(channels * 2, 12);
  fmt.writeUInt16LE(16, 14);
  if (size === 40) {
    fmt.writeUInt16LE(22, 16);
    fmt.writeUInt16LE(16, 18);
    fmt.writeUInt32LE(channels === 1 ? 4 : 3, 20);
    fmt.write("0100000000001000800000aa00389b71", 24, "hex");
  }
  return chunk("fmt ", fmt);
}

function samples(frames: number, channels: number) {
  const pcm = Buffer.alloc(frames * channels * 2);
  for (let i = 0; i < frames; i++) {
    pcm.writeUInt16LE(i & 0xffff, i * channels * 2);
    if (channels === 2) pcm.writeUInt16LE(~i & 0xffff, i * 4 + 2);
  }
  return pcm;
}

test("whole PCM16, WAVEFORMATEX and extensible recordings preserve all source bytes", () => {
  for (const [rate, channels, size] of [[8000, 1, 16], [24000, 2, 18], [44100, 1, 40], [384000, 2, 40]]) {
    const frames = rate + 13;
    const raw = wave(format(rate, channels, size), chunk("data", samples(frames, channels)));
    const original = Buffer.from(raw);
    assert.deepEqual(inspectWav(raw), { rate, channels, frames });
    for (const range of [undefined, { start: 0, end: frames / rate }]) {
      assert.deepEqual(renderWav(raw, range), {
        data: original, first: 0, last: frames, exact: true, rate, channels, frames,
      });
    }
    assert.deepEqual(raw, original);
  }
});

test("LIST/INFO, odd padding, unknown chunks and trailing metadata are never forwarded", () => {
  const info = chunk("LIST", Buffer.concat([Buffer.from("INFO"), chunk("ISFT", Buffer.from("Lavf\0"))]));
  const junk = chunk("JUNK", Buffer.from("abc"));
  junk[junk.length - 1] = 0xfe;
  const fmt = format(48000, 2, 40), pcm = samples(24000, 2), audio = chunk("data", pcm);
  const tail = chunk("Xtra", Buffer.from("private"));
  for (const raw of [wave(fmt, info, audio), wave(fmt, audio, tail), wave(junk, fmt, info, audio, tail)]) {
    const original = Buffer.from(raw);
    const full = renderWav(raw);
    assert.equal(full.exact, false);
    assert.deepEqual(full.data, wave(fmt, audio));
    assert.equal(renderWav(full.data).exact, true);
    const section = renderWav(raw, { start: 0.1, end: 0.3 });
    assert.equal(section.exact, false);
    assert.deepEqual(section.data, wave(fmt, chunk("data", pcm.subarray(4800 * 4, 14400 * 4))));
    assert.deepEqual(raw, original);
  }
});

test("nearest frame selection preserves half-open bounds and channel order across adjacent sections", () => {
  for (const [rate, channels] of [[16000, 1], [24000, 2], [44100, 2], [48000, 1]]) {
    const frames = rate + 9, stride = channels * 2, fmt = format(rate, channels);
    const pcm = samples(frames, channels), raw = wave(fmt, chunk("data", pcm));
    const a = 11.49 / rate, b = 240.51 / rate;
    const sections = [renderWav(raw, { end: a }), renderWav(raw, { start: a, end: b }), renderWav(raw, { start: b })];
    assert.deepEqual(sections.map(view => [view.first, view.last]), [[0, 11], [11, 241], [241, frames]]);
    for (const { first, last, data, exact, frames: sourceFrames } of sections) {
      assert.equal(exact, false);
      assert.equal(sourceFrames, frames);
      assert.deepEqual(inspectWav(data), { rate, channels, frames: last - first });
      assert.deepEqual(data, wave(fmt, chunk("data", pcm.subarray(first * stride, last * stride))));
    }
    assert.deepEqual(Buffer.concat(sections.map(view => view.data.subarray(44))), pcm);
  }
  const raw = wave(format(8000, 1), chunk("data", samples(100, 1)));
  assert.equal(renderWav(raw, { end: 1.5 / 8000 }).last, 2);
});

test("no implicit preview length, clamping or fallback to full audio for invalid ranges", () => {
  const raw = wave(format(8000, 1), chunk("data", samples(8000 * 16, 1)));
  assert.equal(renderWav(raw).last, 8000 * 16);
  assert.equal(renderWav(raw, { start: 1 / 8000 }).last, 8000 * 16);
  for (const range of [null, [], "x", { stop: 1 }, { start: "1" }, { end: null }, { start: NaN }, { end: Infinity },
    { start: -1e-10 }, { end: 16.000001 }, { start: 16 }, { start: 2, end: 1 }, { end: 0.49 / 8000 }]) {
    assert.throws(() => renderWav(raw, range as AudioRange), /interval/);
  }
});

test("malformed, ambiguous and unsupported WAVs are rejected even for a one-frame preview", () => {
  const fmt = format(16000, 2), audio = chunk("data", samples(100, 2)), raw = wave(fmt, audio);
  const malformed = [
    Buffer.alloc(0), raw.subarray(0, 43), raw.subarray(0, -1), Buffer.concat([raw, Buffer.alloc(1)]),
    wave(audio, fmt), wave(fmt, fmt, audio), wave(fmt, audio, audio), wave(fmt, chunk("data", Buffer.alloc(0))),
    wave(fmt, chunk("data", Buffer.alloc(2))), wave(fmt, audio, Buffer.alloc(2)), wave(fmt, audio, chunk("slnt", Buffer.alloc(4))),
    wave(fmt, audio, chunk("LIST", Buffer.from("wavl"))), wave(fmt, audio, chunk("plst", Buffer.alloc(4))),
    wave(chunk("fmt ", Buffer.alloc(12)), audio), wave(format(16000, 2, 20), audio), wave(format(16000, 4), audio),
    wave(format(0, 2), audio), wave(format(384001, 2), audio),
  ];
  for (const [offset, value] of [[0, 0xd2], [8, 0], [16, 0xff], [20, 3], [28, 1], [32, 1], [34, 24], [40, 0xff]]) {
    const bad = Buffer.from(raw);
    bad[offset] = value;
    malformed.push(bad);
  }
  for (const [size, offset, value] of [[18, 36, 2], [40, 36, 12], [40, 38, 8], [40, 40, 4], [40, 44, 3]]) {
    const bad = wave(format(16000, 2, size), audio);
    bad[offset] = value;
    malformed.push(bad);
  }
  for (const bad of malformed) {
    assert.throws(() => inspectWav(bad), /PCM WAV/);
    assert.throws(() => renderWav(bad, { end: 1 / 16000 }), /PCM WAV/);
  }
});

test("source size, chunk count and duration are bounded before rendering", () => {
  const limit = 64 * 1024 * 1024, bytes = Buffer.alloc(limit + 1);
  wave(format(24000, 1), chunk("data", Buffer.alloc(2))).copy(bytes);
  bytes.writeUInt32LE(limit - 8, 4);
  bytes.writeUInt32LE(limit - 44, 40);
  assert.equal(inspectWav(bytes.subarray(0, limit)).frames, (limit - 44) / 2);
  assert.throws(() => renderWav(bytes, { end: 1 }), /64 MiB/);
  const many = wave(format(16000, 1), ...Array(4095).fill(chunk("JUNK", Buffer.alloc(0))), chunk("data", Buffer.alloc(2)));
  assert.throws(() => inspectWav(many), /PCM WAV/);
  const slow = wave(format(1, 1), chunk("data", samples(4201, 1)));
  assert.throws(() => renderWav(slow, { end: 1 }), /70 minutes/);
});
