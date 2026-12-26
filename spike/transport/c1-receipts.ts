// Fixture-only resolver shared by HTTP and WS. A receipt never selects a
// path. Publish a slot only after checking both the original and final input.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PLUGIN_ID } from "../../plugin/src/adapters/codex/install.ts";
import { hash } from "./astra-edit-audit.ts";
import { verifyOutput } from "./c1-binding.ts";
import type { AudioSlot } from "./c1-project.ts";

type Json = Record<string, any>;
type Scope = { dir: string; epoch: string; thread: string; turn: string; route: string; bytes?: boolean };
export const receiptText = (ref: string) => "Reference only. No sound unless audio is attached. " + ref;
const read = (dir: string, file: string) => JSON.parse(readFileSync(join(dir, file), "utf8"));

export function prepared(dir: string): Json[] {
  return readdirSync(dir).filter(file => /^CAM-READY-[a-f0-9]{32}\.json$/.test(file)).map(file => {
    const r = read(dir, file);
    if (r.ref + ".json" !== file || r.marker !== receiptText(r.ref)) throw Error("Invalid fixture reference");
    return r;
  });
}

export function resolveSlots(scope: Scope, original: Json[], sent: Json[]): AudioSlot[] {
  const { dir, epoch, thread, turn, route } = scope;
  const results = prepared(dir);
  if (!results.length) return [];
  const live = () => {
    const s = read(dir, "active.json");
    return s.active === true && s.epoch === epoch && s.thread === thread && s.turn === turn &&
      s.route === route && s.plugin === PLUGIN_ID && s.grant === !scope.bytes;
  };
  if (!live()) return [];
  const slots: AudioSlot[] = [];
  for (const r of results) {
    // Two prepared results on one exec are ambiguous even if it printed only one.
    if (results.some(other => r !== other && (r.itemId === other.itemId || r.callId === other.callId))) continue;
    if (r.epoch !== epoch || r.thread !== thread || r.turn !== turn || r.file !== "take.wav" ||
        r.route !== route || r.mode !== (scope.bytes ? "bytes" : "grant") || !r.itemId) continue;
    if (![original, sent].every(input => verifyOutput(input, r.callId, r.marker) &&
        input.find(i => i.call_id === r.callId)?.id === r.itemId)) continue;
    const wav = readFileSync(join(dir, r.ref + ".wav"));
    if (hash(wav) !== r.hash) throw Error("Changed audio snapshot");
    slots.push({ callId: r.callId, marker: r.marker, wav });
  }
  return live() ? slots : [];
}
