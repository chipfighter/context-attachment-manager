// Synthetic-only stdio MCP and request-side adapter. No arbitrary paths or URLs.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomInt } from "node:crypto";
import { appendFileSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

type Json = Record<string, any>;
export type Arm = "native" | "discover" | "guided" | "carrier" | "missing" | "resume";
export const guidance = "For listening to a project recording, prefer cam_listen. In Code Mode print its text receipt with text(result.content[0].text). The relay provides the real recording with that receipt. Do not call audio() for the receipt. If no sound is attached, report that you could not hear it.";
export function sample() {
  // Fixed container duration. Neither the name nor the reference encodes the answer.
  const count = randomInt(3, 7), rising = !!randomInt(2);
  const samples = Buffer.alloc(4 * 24000 * 2);
  for (let i = 0; i < count; i++) {
    const hz = rising === (i === count - 1) ? 1080 : 360;
    for (let j = 0; j < 7200; j++) {
      const env = Math.min(1, j / 240, (7200 - j) / 240);
      samples.writeInt16LE(Math.round(14500 * env * Math.sin(2 * Math.PI * hz * j / 24000)), 2 * (6000 + i * 14400 + j));
    }
  }
  return { count, rising, data: wave(samples) };
}
function wave(pcm: Buffer) {
  const h = Buffer.alloc(44);
  h.write("RIFF"); h.writeUInt32LE(pcm.length + 36, 4); h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(24000, 24); h.writeUInt32LE(48000, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]).toString("base64");
}
const prefix = "data:audio/wav;base64,";
export const digest = (data: string) => createHash("sha256").update(data, "base64").digest("hex");
export type Receipt = { thread: string; turn: string; tool: string; ref: string; hash: string };
export function receipts(path: string): Receipt[] {
  return existsSync(path) ? readFileSync(path, "utf8").trim().split(/\r?\n/).filter(Boolean).map(s => JSON.parse(s)) : [];
}

// Offline recovery check only. Pin an immutable first version and authorize
// one fixed half-open interval of the synthetic 24 kHz mono recording.
export function excerpt(data: Buffer) {
  assert.equal(data.length, 192044);
  return wave(data.subarray(44 + 24000, 44 + 72000));
}

async function mcp(arm: Arm, file: string, journal: string) {
  const inputSchema = { type: "object", properties: { file: { type: "string", enum: ["take.wav"] },
    ...(arm === "resume" ? { segment: { type: "string", enum: ["v1@500-1500ms"] } } : {}) },
    required: ["file"], additionalProperties: false };
  const tools = [{ name: "read_audio", description: "Read a project recording for listening. Pass its audio block to audio() in Code Mode.", inputSchema }];
  if (!["native", "carrier"].includes(arm)) tools.push({ name: "cam_listen",
    description: "Listen to a project recording without retaining audio in history. Print the returned receipt with text(result.content[0].text) to hear the clip.", inputSchema });
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    const { method, id, params: p } = JSON.parse(line);
    if (id == null) continue;
    let result: Json;
    if (method === "initialize") result = { protocolVersion: p.protocolVersion, capabilities: { tools: {} },
      serverInfo: { name: "studio", version: "0.0.1" } };
    else if (method === "tools/list") result = { tools };
    else if (method === "tools/call" && tools.some(t => t.name === p.name) && p.arguments?.file === "take.wav") {
      const meta = p._meta?.["x-codex-turn-metadata"];
      const thread = meta?.thread_id, turn = meta?.turn_id;
      if (!thread || !turn || meta.parent_thread_id || meta.forked_from_thread_id) {
        result = { isError: true, content: [{ type: "text", text: "Unverified recording request" }] };
      } else {
        const text = p.name === "cam_listen";
        // Lab compatibility arm: a unique 50 ms pilot for an unchanged audio(block)
        // caller. Only for this closed fixture. A real consumer must never hear it.
        const ref = text ? "CAM-CLIP-" + randomBytes(16).toString("hex")
          : arm === "carrier" ? wave(Buffer.concat([randomBytes(32), Buffer.alloc(2368)])) : "";
        const pinned = journal + ".v1.wav";
        if (arm === "resume" && !existsSync(pinned) && !existsSync(journal))
          writeFileSync(pinned, readFileSync(file), { flag: "wx" });
        const data = arm === "resume" && p.arguments.segment === "v1@500-1500ms"
          ? excerpt(readFileSync(pinned)) : readFileSync(file).toString("base64");
        appendFileSync(journal, JSON.stringify({ thread, turn, tool: p.name, ref, hash: digest(data) }) + "\n");
        result = { content: [text ? { type: "text", text: ref } :
          { type: "audio", mimeType: "audio/wav", data: ref || data }] };
      }
    } else result = { isError: true, content: [{ type: "text", text: "Unknown fixture" }] };
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
  }
}

// Only materialize a current, verified tool output, never text in a prompt.
// A dedicated server and journal per thread. Verify the current clip on replay.
export function project(items: Json[], issued: Receipt[], thread: string, turn: string, data: string, missing = false) {
  const real = prefix + data;
  const used = new Set<string>();
  let native = 0, injected = 0, carrier = 0, absent = 0;
  const calls = new Set<string>();
  const input = items.map(item => {
    if (item.type === "custom_tool_call" && ["exec", "wait"].includes(item.name)) calls.add(item.call_id);
    if (item.type !== "custom_tool_call_output" || !item.call_id || !calls.delete(item.call_id)) return item;
    const list = typeof item.output === "string" ? [{ type: "input_text", text: item.output }] : item.output;
    if (!Array.isArray(list)) return item;
    let changed = false;
    const output = list.flatMap((p: Json) => {
      if (p.type === "input_audio" && p.audio_url === real) native++;
      const matches = issued.filter(r => r.thread === thread && r.turn === turn && r.ref &&
        (r.tool === "cam_listen" ? p.type === "input_text" && p.text?.trim() === r.ref :
          p.type === "input_audio" && p.audio_url === prefix + r.ref));
      if (!matches.length) return [p];
      const [r] = matches;
      assert(matches.length === 1 && !used.has(r.ref), "ambiguous receipt");
      used.add(r.ref);
      changed = true;
      if (p.type === "input_audio") carrier++;
      if (missing || r.hash !== digest(data)) {
        absent++;
        return [{ type: "input_text", text: "Audio unavailable. No recording was delivered." }];
      }
      injected++;
      return [...(p.type === "input_text" ? [p] : []), { type: "input_audio", audio_url: real }];
    });
    return changed ? { ...item, output } : item;
  });
  const wire = JSON.stringify(input);
  for (const r of issued) if (r.tool === "read_audio" && r.ref) assert(!wire.includes(r.ref), "unresolved pilot");
  return { input, native, injected, carrier, absent };
}

if (import.meta.main) {
  assert.equal(process.argv[2], "--mcp");
  await mcp(process.argv[3] as Arm, process.argv[4], process.argv[5]);
}
