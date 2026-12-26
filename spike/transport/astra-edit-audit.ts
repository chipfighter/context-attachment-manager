// Instrument only the temporary creative fixture. One storage directory per thread.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { encodeBody } from "../../plugin/src/core/engine/transport.ts";

type Json = Record<string, any>;
export const hash = (b: Buffer) => createHash("sha256").update(b).digest("hex");
export function files(dir: string) {
  return Object.fromEntries(readdirSync(dir).filter(f => /\.wav$/i.test(f)).flatMap(f => {
    const path = join(dir, f), st = lstatSync(path);
    if (!st.isFile() || st.nlink > 1 || st.size > 16 * 1024 ** 2) return [];
    return [[f, hash(readFileSync(path))]];
  }));
}

const receipt = /^CAM-CLIP-([a-f0-9]{32})$/;
type Clip = { id: string; path: "native" | "cam"; file: string | null; sourceHash: string | null;
  hash: string; bytes: number; start?: number; end?: number };
type Replay = { turn: string; id: string };

export class StudioAudit {
  readonly seen = new Map<string, Clip>();
  readonly accepted = new Map<string, Replay>();
  readonly firstGroup: (n: number) => number;
  constructor(firstGroup: (n: number) => number = () => 1) { this.firstGroup = firstGroup; }
  inspect(q: Json, dir: string, work: string, thread: string, turn: string, enc: string | undefined) {
    const fresh: Clip[] = [];
    const calls = new Set<string>(), found = new Set<string>();
    const known = files(work);
    const all: Json[] = [], selected: Json[] = [];
    const groups: { position: number; size: number }[] = [];
    let carried = 0, expanded = 0, native = 0;
    for (const item of q.input) {
      if (item.type === "custom_tool_call" && ["exec","wait"].includes(item.name)) calls.add(item.call_id);
      if (item.type !== "custom_tool_call_output" || !item.call_id || !calls.delete(item.call_id)) {
        all.push(item); selected.push(item); continue;
      }
      const parts = typeof item.output === "string" ? [{ type: "input_text", text: item.output }] : item.output;
      if (!Array.isArray(parts)) { all.push(item); selected.push(item); continue; }
      const full: Json[] = [], current: Json[] = [];
      for (const [i, p] of parts.entries()) {
        const id = item.call_id + ":" + i;
        full.push(p); current.push(p);
        let clip: Clip;
        if (p.type === "input_audio") {
          const bytes = Buffer.from(p.audio_url.split(",")[1], "base64"), digest = hash(bytes);
          const file = Object.keys(known).find(f => known[f] === digest) ?? null;
          native++;
          clip = { id, path: "native", file, hash: digest, sourceHash: file ? digest : null, bytes: bytes.length };
        } else {
          const key = p.type === "input_text" && receipt.exec(p.text?.trim())?.[1];
          if (!key || !existsSync(join(dir, key + ".json"))) continue;
          const r = JSON.parse(readFileSync(join(dir, key + ".json"), "utf8"));
          if (r.thread !== thread || r.ref !== "CAM-CLIP-" + key) continue;
          const past = this.accepted.get(key);
          if (r.turn !== turn && !past) continue;
          assert(!found.has(key) && (!past || (past.id === id && past.turn === r.turn)), "reused receipt");
          found.add(key);
          const bytes = readFileSync(join(dir, key + ".wav"));
          assert.equal(hash(bytes), r.hash, "snapshot mismatch");
          const audio = { type: "input_audio", audio_url: "data:audio/wav;base64," + bytes.toString("base64") };
          full.push(audio);
          if (r.turn === turn) {
            current.push(audio);
            this.accepted.set(key, { id, turn });
            expanded++;
          } else carried++;
          clip = { id, path: "cam", file: r.file, hash: r.hash, sourceHash: r.sourceHash,
            bytes: bytes.length, start: r.start, end: r.end };
        }
        if (!this.seen.has(id)) {
          fresh.push(clip);
          this.seen.set(id, clip);
        } else assert.equal(this.seen.get(id)?.hash, clip.hash, "changed previous tool output");
      }
      all.push(full.length === parts.length ? item : { ...item, output: full });
      if (current.length > parts.length) groups.push({ position: selected.length, size: current.length - parts.length });
      selected.push(current.length === parts.length ? item : { ...item, output: current });
    }
    // One completed Code Mode result is one unit, including any comparison.
    // Keep every native part in place. Drop only our own previous expansions.
    const first = this.firstGroup(groups.length);
    assert(first >= 1 && first <= Math.max(1, groups.length));
    for (const g of groups.slice(0, first - 1)) {
      selected[g.position] = q.input[g.position];
      expanded -= g.size;
      carried += g.size;
    }
    const serialize = (input: Json[]) => Buffer.from(JSON.stringify({ ...q, input }));
    const decoded = serialize(selected);
    const body = encodeBody(decoded, enc);
    // Same message stream, full audio retained instead of expiring at each turn.
    // Only the selected request goes out.
    const keep = carried ? serialize(all) : decoded;
    const keepWire = carried ? encodeBody(keep, enc) : body;
    return { body, row: { fresh, native, expanded, carried, groups: groups.length, first, encoding: enc ?? "identity",
      bytes: decoded.length, wire: body.length, keepBytes: keep.length, keepWire: keepWire.length } };
  }
}
