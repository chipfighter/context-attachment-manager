// A narrowly scoped transport proof. It grants no reader, project, audio
// or handoff access. Never persist it or take it from client JSON.
import { createHash } from "node:crypto";
import { THREAD_ID, type Selection } from "../../core/selection.ts";
import { imageDigest, knownImageDigest } from "../../core/images.ts";
import { nativeOwner } from "./native-boundary.ts";
import { readSocketFork, type Parsed } from "./thread-index.ts";

type Json = Record<string, any>;
export type VerifiedFork = {
  read: () => Parsed[];
  frame: (meta: Json, turn: Json) => boolean;
  history: (records: Parsed[], turnId: string, through?: number) => boolean;
};

export function forkSelection(saved: Selection, thread: string) {
  return saved.auto === true && saved.threadId === thread &&
    !Object.keys(saved.unchecked).length && !Object.keys(saved.pinned ?? {}).length;
}

// Require the actual two-page chain, not merely a fork label. The strict
// reader has already checked owners, complete lines and decompressed offsets.
// Nested forks, continuations and any compaction stay with full HTTP.
export function verifyFork(dir: string, thread: string, parent: string, header: Json): VerifiedFork | undefined {
  if (typeof thread !== "string" || typeof parent !== "string" || !THREAD_ID.test(thread) ||
      !THREAD_ID.test(parent) || parent === thread) return;
  const identity = (row: Json, turn?: string) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) return false;
    const { forked_from_thread_id, ...rest } = row;
    return (forked_from_thread_id == null || forked_from_thread_id === parent) &&
      row.history_base == null && nativeOwner(thread, rest, turn);
  };
  if (header.thread_id !== thread || header.forked_from_thread_id !== parent ||
      !identity(header, header.turn_id)) return;
  const read = () => readSocketFork(dir,thread,parent);
  const history = read();
  const pages = history.filter(r => r.type === "session_meta");
  if (pages.length !== 2 || pages.some(p => p.offset !== 0)) return;
  const [from, child] = pages;
  const boundary = history.indexOf(child);
  const { history_base: base, forked_from_id, ...owner } = child.payload;
  const user = (id: string, meta: Json) => meta.id === id && ["cli", "vscode"].includes(meta.source) &&
    (meta.thread_source == null || meta.thread_source === "user") && nativeOwner(id, meta);
  if (!user(parent, from.payload) || !user(thread, owner) || base?.thread_id !== parent ||
      forked_from_id !== parent || (base.end_ordinal_exclusive != null && base.end_ordinal_exclusive !== boundary) ||
      history.some(r => r.type === "compacted")) return;
  const firstPage = new WeakRef(from), forkPage = new WeakRef(child), expectedTurn = header.turn_id;
  return {
    read,
    frame(meta, turn) {
      return turn.forked_from_thread_id === parent && identity(turn, meta.turn_id) &&
        identity(meta, meta.turn_id) && (expectedTurn == null || meta.turn_id === expectedTurn);
    },
    history(rows, turnId, through) {
      if (rows[0] !== firstPage.deref() || rows[boundary] !== forkPage.deref() || !rows[boundary]) return false;
      let start = -1, enabled = false;
      for (const [i, { type, payload }] of rows.entries()) {
        if (type === "compacted" || (type === "session_meta" && i !== 0 && i !== boundary)) return false;
        if (type === "event_msg" && payload.type === "task_started" && payload.turn_id === turnId) {
          if (start >= 0 || i <= boundary || !identity(payload, turnId) ||
              (payload.turn_attribution != null && !identity(payload.turn_attribution, turnId))) return false;
          start = i;
        } else if (start >= 0) {
          if (type === "event_msg" && ["task_started", "task_complete", "turn_aborted"].includes(payload.type)) return false;
          if (type === "turn_context") {
            const ids = payload.disabled_plugin_ids;
            if (payload.turn_id !== turnId || !identity(payload, turnId) || !Array.isArray(ids) ||
                ids.some(id => typeof id !== "string" || id.split("@")[0] === "codex-attachment-manager")) return false;
            enabled = true;
          }
          if (through != null && i >= through && type === "response_item") return false;
        }
      }
      return enabled && (through == null || through > start + 1);
    },
  };
}

// requestIndex deliberately supports partial HTTP retries. A fork's WS
// prefix must instead cover the entire ordered transcript. Check only
// once, before committing the first input. Never store the input or URLs.
export function forkInput(input: Json[], items: Json[]) {
  // Indexed image fields can be lazy. Invoking every getter would read a
  // multi-image row once per image. Compare the exact base64 fingerprint
  // and MIME type, and reject other deferred fields on this narrow path.
  function matches(recorded: any, sent: any): boolean {
    if (recorded === null || typeof recorded !== "object") return Object.is(recorded,sent);
    if (!sent || typeof sent !== "object" || Array.isArray(recorded) !== Array.isArray(sent)) return false;
    const keys = Object.keys(recorded);
    if (keys.length !== Object.keys(sent).length) return false;
    for (const key of keys) {
      const a = Object.getOwnPropertyDescriptor(recorded,key)!;
      const b = Object.getOwnPropertyDescriptor(sent,key);
      if (!b || !("value" in b)) return false;
      if ("value" in a) {
        if (!matches(a.value,b.value)) return false;
      } else {
        const prior = knownImageDigest(recorded);
        if (key !== "image_url" || !prior?.mime?.startsWith("image/") || typeof b.value !== "string") return false;
        const head = "data:"+prior.mime+";base64,";
        if (!b.value.startsWith(head) || b.value.length !== head.length+prior.base64Chars) return false;
        const current = imageDigest(sent,b.value.slice(head.length),prior.mime);
        if (current.contentId !== prior.contentId || current.mime !== prior.mime) return false;
      }
    }
    return true;
  }
  return input[0]?.type !== "additional_tools" && matches(items,input);
}

// Keep one ordered digest, never the tool arguments, reasoning or answer.
// Only object key order is irrelevant. Even the spelling of arguments in
// a JSON string, optional fields and output order must match on both sides.
export type ForkDigest = { count: number; digest: string };
export function forkItem(prior: ForkDigest | undefined, item: Json): ForkDigest {
  if (!item || typeof item.type !== "string") throw Error("unverified fork item");
  const canonical = JSON.stringify(item, (_, value) => {
    if (typeof value === "number" && !Number.isSafeInteger(value)) throw Error("unverified fork number");
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => {
      const entry = Object.getOwnPropertyDescriptor(value, key)!;
      if (!("value" in entry)) throw Error("deferred fork item");
      return [key, entry.value];
    }));
  });
  return { count: (prior?.count ?? 0) + 1,
    digest: createHash("sha256").update(prior?.digest ?? "").update(canonical).digest("hex") };
}

export function forkMatches(extension: Parsed[], expected: ForkDigest) {
  let actual: ForkDigest | undefined;
  for (const row of extension) if (row.type === "response_item") actual = forkItem(actual, row.payload);
  return actual?.count === expected.count && actual.digest === expected.digest;
}

// The entire extension must equal completed.output followed immediately
// (in model-visible order) by this exact group of text tool results.
export function forkResults(input: Json[], response?: ForkDigest) {
  if (!response || !input.length || !input.every(item =>
    Object.keys(item).every(k => ["type", "call_id", "output", "id", "status"].includes(k)) &&
    (item.type === "function_call_output" || item.type === "custom_tool_call_output") &&
    (typeof item.output === "string" || (Array.isArray(item.output) && item.output.length &&
      item.output.every((part: Json) => part?.type === "input_text" && typeof part.text === "string" &&
        Object.keys(part).length === 2))))) return;
  return input.reduce<ForkDigest>((proof, item) => forkItem(proof, item), response);
}
