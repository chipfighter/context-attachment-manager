// One synthetic turn, no host, account, model, sockets or files.
// node spike/transport/astra-window-load.ts [--trace]
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createZstdCompress } from "node:zlib";

const batches = 60, clips = 3, rate = 24000, compareEvery = 12;
const mib = 1024 ** 2, prefix = "data:audio/wav;base64,";
const json = (value: unknown) => Buffer.from(JSON.stringify(value));
const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const policies = [
  { name: "all", limit: batches, drop: 0 },
  { name: "latest", limit: 1, drop: 1 },
  { name: "slide4", limit: 4, drop: 1 },
  { name: "6to2", limit: 6, drop: 4 },
  { name: "10to2", limit: 10, drop: 8 },
];

// High entropy PCM to avoid measuring compression of silence.
function wave(seed: number, samples: number) {
  const b = Buffer.alloc(44 + samples * 2);
  b.write("RIFF"); b.writeUInt32LE(b.length - 8, 4); b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write("data", 36); b.writeUInt32LE(b.length - 44, 40);
  for (let i = 44; i < b.length; i += 2) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    b.writeUInt16LE(seed & 65535, i);
  }
  return b;
}

type Step = { batch: number; action: "generate" | "text" | "compare"; target: number;
  call: Buffer; receipt: Buffer; audio?: Buffer };

// Freeze serialized items once. Replays select whole items, so even the largest
// request need not be stringified or copied into a contiguous buffer again.
function fixture(samples: number) {
  const steps: Step[] = [], hashes: string[] = [];
  function add(batch: number, action: Step["action"], target: number) {
    const call_id = "call_" + (steps.length + 1);
    const call = json({ type: "custom_tool_call", name: "exec", namespace: "functions", call_id,
      input: action + "(" + target + ")" });
    const text = { type: "input_text", text: action + " batch " + target };
    const output = { type: "custom_tool_call_output", call_id, output: [text] };
    const step: Step = { batch, action, target, call, receipt: json(output) };
    steps.push(step);
    if (action === "text") return;
    const start = (target - 1) * clips;
    const parts = Array.from({ length: clips }, (_, i) => {
      const bytes = wave(start + i + 1, samples);
      if (action === "generate") hashes.push(digest(bytes));
      return { type: "input_audio", audio_url: prefix + bytes.toString("base64") };
    });
    step.audio = json({ ...output, output: [text, ...parts] });
    const decoded = JSON.parse(step.audio.toString());
    assert.equal(decoded.call_id, call_id);
    assert.deepEqual(decoded.output[0], text);
    assert.equal(decoded.output.length, 1 + clips);
    for (const [i, part] of decoded.output.slice(1).entries()) {
      assert(part.type === "input_audio" && part.audio_url.startsWith(prefix));
      const bytes = Buffer.from(part.audio_url.slice(prefix.length), "base64");
      assert.equal(bytes.length, 44 + samples * 2);
      assert.equal(digest(bytes), hashes[start + i], "wrong clip or changed version");
    }
  }
  for (let i = 1; i <= batches; i++) {
    add(i, "generate", i);
    add(i, "text", i);
    if (i % compareEvery === 0) add(i, "compare", i - compareEvery + 1);
  }
  assert.equal(new Set(hashes).size, batches * clips);
  return steps;
}

// One complete zstd frame per JSON body. No HTTP headers, TLS or WS framing.
async function measure(input: Buffer[], groups: number, pcmPerGroup: number, previous?: number) {
  const settings = { model: "gpt-6.3-astra", previous_response_id: previous ? "resp_" + previous : undefined };
  const encoder = createZstdCompress({ chunkSize: 256 * 1024 });
  let zstd = 0, jsonBytes = 0;
  encoder.on("data", chunk => { zstd += chunk.length; });
  const end = once(encoder, "end");
  const write = (b: Buffer) => { jsonBytes += b.length; encoder.write(b); };
  let small: Buffer[] = [Buffer.from(JSON.stringify(settings).slice(0, -1) + ',"input":[')];
  for (const [i, item] of input.entries()) {
    if (i) small.push(Buffer.from(","));
    if (item.length < 4096) small.push(item);
    else {
      write(Buffer.concat(small));
      small = [];
      write(item);
    }
  }
  write(Buffer.concat([...small, Buffer.from("]}")]));
  encoder.end();
  await end;
  return { jsonBytes, zstd, pcm: groups * pcmPerGroup, wav: groups * (pcmPerGroup + clips * 44) };
}

type Body = Awaited<ReturnType<typeof measure>>;
function totals(bodies: Body[]) {
  function stats(key: keyof Body) {
    return { total: bodies.reduce((n, b) => n + b[key], 0), peak: Math.max(...bodies.map(b => b[key])) };
  }
  return { jsonBytes: stats("jsonBytes"), zstd: stats("zstd"), pcm: stats("pcm"), wav: stats("wav"),
    over32MiBJson: bodies.filter(b => b.jsonBytes > 32 * mib).length,
    over64MiBPcm: bodies.filter(b => b.pcm > 64 * mib).length };
}

async function replay(steps: Step[], pcm: number, policy: typeof policies[number]) {
  const input: Buffer[] = [json({ role: "user", content: "Generate and review 60 batches of three clips." })];
  const initial = await measure(input, 0, pcm);
  const rows = [{ index: 1, batch: 0, action: "start", target: 0, active: [] as number[], attach: false,
    common: 0, mode: "initial", http: initial, incremental: initial }];
  const recent: number[] = [];
  // Map a version to the output where it was actually supplied. An explicit
  // comparison gets extra space until the next scheduled eviction.
  const active = new Map<number, number>();
  let prior = input.slice();
  for (const [i, step] of steps.entries()) {
    if (step.action === "generate") {
      if (recent.length === policy.limit) {
        recent.splice(0, policy.drop);
        for (const [batch, pos] of active) {
          if (recent.includes(batch)) continue;
          input[2 * pos + 2] = steps[pos].receipt;
          active.delete(batch);
        }
      }
      recent.push(step.batch);
    }
    const attach = !!step.audio && !active.has(step.target);
    if (attach) active.set(step.target, i);
    input.push(step.call, attach ? step.audio! : step.receipt);
    assert(active.has(step.batch) && active.has(step.target), "missing current or comparison group");
    for (let j = 0; j <= i; j++) {
      const s = steps[j];
      assert(input[2 * j + 1] === s.call);
      assert(input[2 * j + 2] === (active.get(s.target) === j ? s.audio : s.receipt));
    }
    // A linked request assumes the preceding response supplied the new
    // tool call. Its result alone can be sent iff the old input still matches.
    let common = 0;
    while (common < prior.length && prior[common] === input[common]) common++;
    const mode = common === prior.length ? "append" : "rebuild";
    const http = await measure(input, active.size, pcm);
    const incremental = mode === "append" ? await measure([input.at(-1)!], Number(attach), pcm, i + 1) : http;
    rows.push({ index: i + 2, batch: step.batch, action: step.action, target: step.target,
      active: [...active.keys()], attach, common, mode, http, incremental });
    prior = input.slice();
  }
  const summary = { name: policy.name, requests: rows.length,
    rebuilds: rows.filter(r => r.mode === "rebuild").length,
    appends: rows.filter(r => r.mode === "append").length,
    recalls: rows.filter(r => r.action === "compare" && r.attach).length,
    http: totals(rows.map(r => r.http)), incremental: totals(rows.map(r => r.incremental)) };
  return { summary, rows };
}

export async function windowLoad(samples = 10 * rate) {
  const steps = fixture(samples), pcm = samples * 2 * clips;
  const results = [];
  for (const policy of policies) results.push(await replay(steps, pcm, policy));
  return { batches, clips, rate, seconds: samples / rate, compareEvery, uniquePcm: batches * pcm,
    uniqueWav: batches * (pcm + clips * 44), zstdVersion: process.versions.zstd, cachedTokens: null, results };
}

if (import.meta.main) {
  const trace = process.argv.includes("--trace");
  assert.equal(process.argv.length, trace ? 3 : 2);
  const { results, ...config } = await windowLoad();
  assert(config.uniquePcm > 64 * mib);
  console.log(JSON.stringify({ ...config, results: trace ? results : results.map(r => r.summary) }, null, 2));
}
