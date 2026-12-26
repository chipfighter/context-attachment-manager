// One local synthetic workspace and one private receipt directory per experiment.
import { createHash, randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";

type Json = Record<string, any>;
export type StudioReceipt = {
  thread: string; turn: string; ref: string; file: string; hash: string; sourceHash: string; start: number; end: number;
};
const tool = {
  name: "cam_listen",
  description: "Listen to a project WAV or a section up to 15 seconds. In Code Mode print the text receipt with text(result.content[0].text) to hear it.",
  inputSchema: { type: "object", additionalProperties: false, required: ["file"], properties: {
    file: { type: "string", description: "Name of a 16-bit PCM WAV file in the project root." },
    start: { type: "number", minimum: 0, description: "Start in seconds, default 0." },
    end: { type: "number", exclusiveMinimum: 0, description: "Exclusive end in seconds, default end of file." },
  } },
};
class StudioError extends Error {}
function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new StudioError(message);
}
const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const local = (path: string) => !/^[\\/]{2}/.test(path);
function directory(path: string) {
  check(local(path) && lstatSync(path).isDirectory(), "Expected a local directory without links.");
  const root = realpathSync.native(path);
  check(local(root), "Expected a local directory.");
  return root;
}

export function recording(work: string, path: string) {
  const denied = "Choose a regular, unlinked WAV file in the project root.";
  check(typeof path === "string" && local(path), denied);
  const file = basename(path);
  check(!/[\\/:*?"<>|\x00-\x1f]/.test(file) && /\.wav$/i.test(file) &&
    !/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *\./i.test(file), denied);
  // Only the validated basename is ever joined to the configured root.
  const absolute = isAbsolute(path) && !path.split(/[\\/]/).includes("..") && relative(work, dirname(path)) === "";
  check(path === file || path === "./" + file || path === ".\\" + file || absolute, denied);
  const source = join(work, file);
  const before = lstatSync(source, { bigint: true });
  check(before.isFile() && before.nlink === 1n && relative(work, dirname(realpathSync.native(source))) === "", denied);
  const fd = openSync(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fstatSync(fd, { bigint: true });
    check(stat.isFile() && stat.nlink === 1n && stat.dev === before.dev && stat.ino === before.ino, denied);
    check(stat.size <= 64n * 1024n * 1024n, "Source WAV exceeds 64 MiB.");
    return { file, source: readFileSync(fd) };
  } finally {
    closeSync(fd);
  }
}

export function clip(wav: Buffer, args: Json) {
  const invalid = "Expected a valid mono or stereo 16-bit PCM WAV.";
  const tag = (pos: number) => wav.toString("latin1", pos, pos + 4);
  check(wav.length >= 44 && tag(0) === "RIFF" && wav.readUInt32LE(4) === wav.length - 8 && tag(8) === "WAVE", invalid);
  let fmt: Buffer | undefined, pcm: Buffer | undefined;
  for (let i = 12; i < wav.length;) {
    check(i + 8 <= wav.length, invalid);
    const size = wav.readUInt32LE(i + 4), next = i + 8 + size + (size & 1);
    check(next <= wav.length, invalid);
    if (tag(i) === "fmt ") {
      check(!fmt && size >= 16, invalid);
      fmt = wav.subarray(i + 8, i + 8 + size);
    } else if (tag(i) === "data") {
      check(fmt && !pcm && size, invalid);
      pcm = wav.subarray(i + 8, i + 8 + size);
    }
    i = next;
  }
  check(fmt && pcm, invalid);
  const codec = fmt.readUInt16LE(0), channels = fmt.readUInt16LE(2), rate = fmt.readUInt32LE(4), frame = channels * 2;
  const extendedPCM = codec === 0xfffe && fmt.length === 40 && fmt.readUInt16LE(16) === 22 &&
    fmt.readUInt16LE(18) === 16 && fmt.toString("hex", 24) === "0100000000001000800000aa00389b71";
  check((codec === 1 || extendedPCM) && [1, 2].includes(channels) && rate > 0 && rate <= 384000 &&
    fmt.readUInt32LE(8) === frame * rate && fmt.readUInt16LE(12) === frame &&
    fmt.readUInt16LE(14) === 16 && pcm.length % frame === 0, invalid);
  const duration = pcm.length / frame / rate;
  const { start = 0, end = duration } = args;
  const interval = "Choose a nonempty interval within the recording, up to 15 seconds.";
  check(Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end <= duration, interval);
  const first = Math.round(start * rate), last = Math.round(end * rate);
  check(first < last && last - first <= rate * 15, interval);

  let data = wav;
  if (first !== 0 || last * frame !== pcm.length) {
    // Preserve the original format chunk. Drop ancillary metadata such as now-stale cue points.
    const samples = pcm.subarray(first * frame, last * frame);
    const header = Buffer.alloc(28 + fmt.length + (fmt.length & 1));
    header.write("RIFF"); header.writeUInt32LE(header.length + samples.length - 8, 4);
    header.write("WAVEfmt ", 8); header.writeUInt32LE(fmt.length, 16); fmt.copy(header, 20);
    header.write("data", header.length - 8); header.writeUInt32LE(samples.length, header.length - 4);
    data = Buffer.concat([header, samples]);
  }
  return { data, start: first / rate, end: last / rate };
}

async function mcp(work: string, storage: string) {
  check(relative(work, storage) !== "", "Use separate directories.");
  let session: string | undefined;
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    const { method, id, params: p } = JSON.parse(line);
    if (id == null) continue;
    let result: Json;
    if (method === "initialize") result = { protocolVersion: p.protocolVersion, capabilities: { tools: {} },
      serverInfo: { name: "studio", version: "0.0.2" } };
    else if (method === "tools/list") result = { tools: [tool] };
    else if (method === "ping") result = {};
    else if (method === "tools/call") {
      try {
        const meta = p?._meta?.["x-codex-turn-metadata"];
        const thread = meta?.thread_id, turn = meta?.turn_id;
        check(typeof thread === "string" && thread.trim() && typeof turn === "string" && turn.trim() &&
          !meta.parent_thread_id && !meta.forked_from_thread_id && (!session || session === thread), "Unverified recording request.");
        const args = p.arguments;
        check(p.name === tool.name && args && Object.keys(args).every(k => ["file", "start", "end"].includes(k)), "Invalid listening request.");
        check(directory(work) === work && directory(storage) === storage, "Studio directories changed.");
        const { file, source } = recording(work, args.file);
        const { data, start, end } = clip(source, args);
        const token = randomBytes(16).toString("hex"), ref = "CAM-CLIP-" + token;
        const receipt: StudioReceipt = { thread, turn, ref, file, hash: hash(data), sourceHash: hash(source), start, end };
        const path = join(storage, token);
        writeFileSync(path + ".wav", data, { flag: "wx", mode: 0o600 });
        writeFileSync(path + ".json", JSON.stringify(receipt), { flag: "wx", mode: 0o600 });
        session = thread;
        result = { content: [{ type: "text", text: ref }] };
      } catch (error) {
        const text = error instanceof StudioError ? error.message : "Recording unavailable.";
        result = { isError: true, content: [{ type: "text", text }] };
      }
    } else {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } }) + "\n");
      continue;
    }
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
  }
}

if (import.meta.main) {
  check(process.argv.length === 5 && process.argv[2] === "--mcp", "Usage: --mcp <work> <storage>");
  await mcp(directory(resolve(process.argv[3])), directory(resolve(process.argv[4])));
}
