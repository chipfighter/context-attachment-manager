// Test-only preload for the disposable CAM plugin. Preserve the host's own
// rollout and _meta. The offline CLI has no subscriber identity, so the
// plugin sees a mirror with just the two missing creator fields supplied.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { createInterface } from "node:readline";

type Json = Record<string, any>;
const root = process.env.CAM_PROJECT_FIXTURE!;
assert(/^project-codex-[\w-]+$/.test(basename(root)) && process.env.CAM_NO_ENGINE === "1" &&
  process.env.CAM_DATA_DIR === join(root, "engine"));
const log = join(root, "witness.jsonl");
const pending = new Map<unknown, Json>();
const natural = process.env.CAM_PROJECT_NATURAL === "1";
const allowed = /^cam_project_(list|read|decide|publish)$/;
const hash = (s: string) => createHash("sha256").update(s).digest("hex");

function mirror(thread: string) {
  const home = join(root, "mirror");
  if (process.env.CODEX_HOME !== home) return;
  const source = readFileSync(join(root, "rollout"), "utf8");
  const name = relative(join(root, "home"), source);
  assert(/^sessions[\\/]\d{4}[\\/]\d\d[\\/]\d\d[\\/]rollout-[\w-]+\.jsonl$/.test(name));
  const target = join(home, name);
  mkdirSync(dirname(target), { recursive: true });
  const raw = readFileSync(source, "utf8"), first = raw.indexOf("\n");
  const header = JSON.parse(raw.slice(0, first));
  assert(header.type === "session_meta" && header.payload.id === thread &&
    !header.payload.creator_account_id && !header.payload.creator_user_id);
  Object.assign(header.payload, { creator_user_id: "project-offline-user", creator_account_id: "project-offline-account" });
  const snapshot = JSON.stringify(header) + raw.slice(first);
  const prior = existsSync(target) ? readFileSync(target, "utf8") : "";
  assert(snapshot.startsWith(prior));
  appendFileSync(target, snapshot.slice(prior.length));
}

createInterface({ input: process.stdin, crlfDelay: Infinity }).on("line", line => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  if (natural && method === "tools/call") assert(allowed.test(params.name));
  if (method !== "tools/call" || !params.name.startsWith("cam_project_")) return;
  const m = params._meta ?? {}, t = m["x-codex-turn-metadata"] ?? {};
  mirror(m.threadId);
  pending.set(id, {
    name: params.name, args: params.arguments, thread: hash(m.threadId ?? ""), turn: hash(t.turn_id ?? ""),
    consistent: !!m.callId && t.thread_id === m.threadId && t.session_id === m.threadId,
    plugin: m.plugin_id, item: m.itemId, fork: !!t.forked_from_thread_id,
  });
});
process.stdin.pause();
const write = process.stdout.write.bind(process.stdout);
process.stdout.write = ((line: string, ...rest: any[]) => {
  const message = JSON.parse(line);
  const { id, result } = message;
  // Limit only the opt-in discovery trial's marketplace. Keep the four
  // native tool declarations and their actual invocation results intact.
  if (natural && result && (result.tools || result.resources || result.resourceTemplates)) {
    if (result.tools) result.tools = result.tools.filter((tool: Json) => allowed.test(tool.name));
    if (result.resources) result.resources = [];
    if (result.resourceTemplates) result.resourceTemplates = [];
    line = JSON.stringify(message) + "\n";
  }
  const entry = pending.get(id);
  if (entry) {
    pending.delete(id);
    const parts = result.content.map((p: Json) => p.type === "text" ? { text: p.text } :
      { type: p.type, mime: p.mimeType, hash: hash(p.data) });
    appendFileSync(log, JSON.stringify({ ...entry, error: !!result.isError, parts }) + "\n");
  }
  return write(line, ...rest);
}) as typeof process.stdout.write;
