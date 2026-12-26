import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { linkSync, mkdirSync, mkdtempDisposableSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const server = fileURLToPath(new URL("./astra-studio.ts", import.meta.url));
const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const meta = { thread_id: "session", turn_id: "1" };
function call(args: object, metadata: object = meta, name = "cam_listen") {
  return { method: "tools/call", params: { name, arguments: args, _meta: { "x-codex-turn-metadata": metadata } } };
}
function studio(t: TestContext) {
  const dir = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "astra-studio-"));
  t.after(() => dir.remove());
  const work = join(dir.path, "work"), storage = join(dir.path, "storage");
  mkdirSync(work); mkdirSync(storage);
  function run(...requests: object[]) {
    const input = requests.map((r, id) => JSON.stringify({ jsonrpc: "2.0", id, ...r }) + "\n").join("");
    const lines = execFileSync(process.execPath, [server, "--mcp", work, storage],
      { input, encoding: "utf8", windowsHide: true, timeout: 10000 }).trim().split("\n");
    assert.equal(lines.length, requests.length);
    return lines.map((line, id) => {
      const response = JSON.parse(line);
      assert.equal(response.id, id);
      return response.result;
    });
  }
  function delivered(result: any) {
    const ref = result.content[0].text;
    assert.deepEqual(result, { content: [{ type: "text", text: ref }] });
    assert.match(ref, /^CAM-CLIP-[0-9a-f]{32}$/);
    const path = join(storage, ref.slice(9));
    const wav = readFileSync(path + ".wav");
    const receipt = JSON.parse(readFileSync(path + ".json", "utf8"));
    assert.equal(receipt.ref, ref);
    assert.equal(receipt.hash, digest(wav));
    return { receipt, wav };
  }
  return { work, storage, run, delivered };
}

// An odd-sized ancillary chunk and varying frame bytes make 44-byte offset
// assumptions, mishandled padding, and incorrect stereo indexing observable.
function wave(rate = 24000, channels = 1, seconds = 1) {
  const block = channels * 2, length = rate * block * seconds;
  const wav = Buffer.alloc(56 + length);
  wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(channels, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * block, 28);
  wav.writeUInt16LE(block, 32); wav.writeUInt16LE(16, 34);
  wav.write("JUNK", 36); wav.writeUInt32LE(3, 40); wav.write("abc", 44);
  wav.write("data", 48); wav.writeUInt32LE(length, 52);
  for (let i = 0; i < length; i++) wav[56 + i] = i % 251;
  return wav;
}

test("studio publishes one tool and keeps a byte-exact, versioned snapshot behind each receipt", t => {
  const { work, run, delivered } = studio(t);
  const file = "雨 夜.WAV", path = join(work, file), source = wave();
  writeFileSync(path, source);
  const [init, list, first, second] = run({ method: "initialize", params: { protocolVersion: "2025-06-18" } },
    { method: "tools/list" }, call({ file }), call({ file: path, start: 0, end: 1 }, { ...meta, turn_id: "2" }));
  assert.deepEqual(init.capabilities, { tools: {} });
  assert.deepEqual(list.tools.map((tool: any) => tool.name), ["cam_listen"]);
  writeFileSync(path, wave(48000, 2));
  for (const [result, turn] of [[first, "1"], [second, "2"]]) {
    const { receipt, wav } = delivered(result);
    assert.deepEqual(wav, source);
    assert.deepEqual(receipt, { thread: "session", turn, ref: result.content[0].text, file,
      start: 0, end: 1, sourceHash: digest(source), hash: digest(source) });
  }
  assert.notDeepEqual(first, second);
  assert.deepEqual(delivered(run(call({ file: "./" + file }))[0]).wav, wave(48000, 2));
});

test("half-open sections preserve PCM frames at common sample rates", t => {
  const { work, run, delivered } = studio(t);
  const formats = [[16000, 1], [24000, 2], [44100, 2], [48000, 1]];
  const sources = formats.map(([rate, channels]) => {
    const source = wave(rate, channels);
    writeFileSync(join(work, rate + ".wav"), source);
    return source;
  });
  const results = run(...formats.map(([rate]) => call({ file: rate + ".wav", start: 0.25, end: 0.75 })));
  formats.forEach(([rate, channels], i) => {
    const { receipt, wav } = delivered(results[i]);
    assert.equal(receipt.sourceHash, digest(sources[i]));
    assert.equal(receipt.start, 0.25); assert.equal(receipt.end, 0.75);
    assert.equal(wav.readUInt32LE(4), wav.length - 8);
    assert.deepEqual(wav.subarray(8, 36), sources[i].subarray(8, 36));
    assert.equal(wav.readUInt32LE(40), rate * channels);
    const quarter = rate * channels / 2;
    assert.deepEqual(wav.subarray(44), sources[i].subarray(56 + quarter, 56 + 3 * quarter));
  });
});

test("reject invalid intervals and unsupported or truncated files without issuing receipts", t => {
  const { work, storage, run, delivered } = studio(t);
  const file = "long.wav", bad = wave();
  writeFileSync(join(work, file), wave(16000, 1, 16));
  bad.writeUInt16LE(3, 20);
  writeFileSync(join(work, "float.wav"), bad);
  writeFileSync(join(work, "short.wav"), bad.subarray(0, 42));
  const results = run(call({ file: "float.wav" }), call({ file: "short.wav" }),
    ...[{}, { start: -1 }, { start: 16 }, { end: 17 }, { start: "1" }, { end: null },
      { start: 5, end: 5 }, { start: 2, end: 1 }, { end: 0.000001 }].map(args => call({ file, ...args })));
  for (const result of results) assert.equal(result.isError, true);
  assert.match(results[0].content[0].text, /16-bit PCM WAV/);
  assert.deepEqual(readdirSync(storage), []);
  const [tail, head] = run(call({ file, start: 1 }), call({ file, end: 15 }));
  assert.equal(delivered(tail).receipt.end, 16);
  assert.equal(delivered(head).receipt.start, 0);
});

test("foreign requests, extra arguments and paths beyond the workspace are refused", t => {
  const { work, storage, run } = studio(t);
  const file = "mix.wav", outside = join(work, "..", file);
  writeFileSync(join(work, file), wave()); writeFileSync(outside, wave());
  const nested = join(work, "nested");
  mkdirSync(nested); writeFileSync(join(nested, file), wave());
  const [ok, ...denied] = run(call({ file }), call({ file }, {}), call({ file }, { ...meta, turn_id: "" }),
    call({ file }, { ...meta, thread_id: "other" }), call({ file }, { ...meta, parent_thread_id: "other" }),
    call({ file }, { ...meta, forked_from_thread_id: "other" }), call({ file, other: 1 }), call({ file }, meta, "read_audio"),
    ...[outside, "../mix.wav", "nested/mix.wav", "nested/../mix.wav",
      "https://example.invalid/mix.wav", "\\\\server\\share\\mix.wav", "mix.wav:alt.wav", "CON.wav"].map(file => call({ file })));
  assert.ok(!ok.isError);
  for (const result of denied) assert.equal(result.isError, true);
  assert.equal(readdirSync(storage).length, 2);
});

for (const kind of ["hard", "symbolic"]) {
  test("refuse " + kind + " links to recordings outside the workspace", t => {
    const { work, storage, run } = studio(t);
    const file = "alias.wav", target = join(work, "..", "outside.wav");
    writeFileSync(target, wave());
    try {
      if (kind === "hard") linkSync(target, join(work, file));
      else symlinkSync(target, join(work, file), "file");
    } catch (error: any) {
      if (["EPERM", "ENOSYS", "ENOTSUP"].includes(error.code)) return t.skip("Cannot create test link: " + error.code);
      throw error;
    }
    assert.equal(run(call({ file }))[0].isError, true);
    assert.deepEqual(readdirSync(storage), []);
  });
}
