// The engine is the sole index writer. The CLI may disable the feature independently.
import { createHmac, randomUUID } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, parse } from "node:path";
import { receiptKey } from "./receipt.ts";

export const lifetime = 7 * 86_400_000;
export type Host = "codex" | "claude";
export type Witness = { host: Host; session: string; turn: string; proof: string };
export type Batch = {
  origin: Witness;
  changes: Witness[];
  // Revisions the user actually saw in the other host. A query does not extend the lifetime.
  seen: Record<string, { revision: number; turn: string }>;
  at: number;
  conflict?: true;
};
export type Ledger = { profiles: string; actors: Partial<Record<Host, string>>; batches: Batch[] };

const directory = (root: string) => join(root, "state", "handoff");
const indexFile = /^[a-f0-9]{64}\.json$/;
const present = (path: string) => !!lstatSync(path, { throwIfNoEntry: false });
export const seal = (key: Buffer, ...value: unknown[]) => createHmac("sha256", key).update(JSON.stringify(value)).digest("hex");

function projectId(key: Buffer, path: string) {
  if (!isAbsolute(path) || path.startsWith("\\\\")) return null;
  const dir = realpathSync.native(path);
  if (dir === parse(dir).root || dir === realpathSync.native(homedir())) return null;
  const info = statSync(dir, { bigint: true });
  if (!info.isDirectory() || !info.ino) return null;
  return seal(key, "project", dir, String(info.dev), String(info.ino), String(info.birthtimeNs));
}

export function handoffEnabled(root: string): boolean {
  try { return !present(join(directory(root), "off")); } catch { return false; }
}

export function handoffStore(root: string, project: string) {
  if (!handoffEnabled(root)) return null;
  const key = receiptKey(root);
  const id = projectId(key, project);
  if (!id) return null;
  const dir = directory(root);
  const file = join(dir, id + ".json");
  const enabled = () => handoffEnabled(root) && !present(join(dir, id + ".off"));
  if (!enabled()) return null;
  return {
    id, key,
    read(): Ledger | null {
      if (!enabled()) throw Error("handoff disabled");
      const info = lstatSync(file, { throwIfNoEntry: false });
      if (!info) return null;
      if (!info.isFile() || info.size > 256 * 1024) throw Error("invalid handoff index");
      const { version, body, signature } = JSON.parse(readFileSync(file, "utf8"));
      if (version !== 1 || !body || !Array.isArray(body.batches) || signature !== seal(key, "index-v1", id, body))
        throw Error("invalid handoff index");
      return body;
    },
    save(body: Ledger) {
      if (!enabled()) throw Error("handoff disabled");
      const data = JSON.stringify({ version: 1, body, signature: seal(key, "index-v1", id, body) });
      if (Buffer.byteLength(data) > 256 * 1024) throw Error("handoff index full");
      const temp = join(dir, randomUUID() + ".tmp");
      writeFileSync(temp, data, { flag: "wx", mode: 0o600 });
      try {
        if (!enabled()) throw Error("handoff disabled");
        renameSync(temp, file);
      } finally { if (present(temp)) unlinkSync(temp); }
    },
  };
}
export type Store = NonNullable<ReturnType<typeof handoffStore>>;

export function setHandoff(root: string, enabled: boolean, project?: string) {
  const key = receiptKey(root);
  const id = project === undefined ? null : projectId(key, project);
  if (project !== undefined && !id) throw Error("invalid project");
  const dir = directory(root);
  const flag = join(dir, id ? id + ".off" : "off");
  if (!present(flag)) {
    if (enabled) return;
    writeFileSync(flag, "", { flag: "wx", mode: 0o600 });
  }
  // Re-enable from an empty index too. Never follow a path supplied by the ledger.
  for (const name of readdirSync(dir)) {
    if (indexFile.test(name) && (!id || name === id + ".json")) unlinkSync(join(dir, name));
  }
  if (enabled) unlinkSync(flag);
}

export function pruneHandoffs(root: string, now = Date.now()) {
  const dir = directory(root);
  if (!present(dir)) return;
  receiptKey(root);
  for (const name of readdirSync(dir)) {
    if (!indexFile.test(name)) continue;
    const file = join(dir, name);
    const stat = lstatSync(file);
    if (stat.isFile() && now - stat.mtimeMs > lifetime) unlinkSync(file);
  }
}
