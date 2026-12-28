// Host authentication is outside this fixture. Each actor opens the same
// physical project independently and must obtain its own grant.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempDisposableSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { ProjectStore } from "../../plugin/src/core/project/store.ts";
import { kinds, ProjectError, type Choice, type Decision, type ProjectHost, type ProjectIdentity,
  type View } from "../../plugin/src/core/project/types.ts";

export function grant(owner: ProjectStore, client: ProjectStore, who: ProjectIdentity) {
  assert.throws(() => client.list(who), { code: "access" });
  const peer = owner.state().peers.find(p => p.fingerprint === client.fingerprint(who));
  assert.ok(peer && peer.host === who.host && !peer.access);
  owner.manage({ op: "access", key: peer.key, access: {
    list: [...kinds], read: [...kinds], publish: [...kinds], decide: true, expires: Date.now() + 600_000,
  } });
}

export function workflow(t: TestContext) {
  const dir = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-workflow-"));
  const data = join(dir.path, "data"), project = join(dir.path, "cut"), inbox = join(project, "CAM-Inbox");
  const stores = new Set<ProjectStore>();
  function close() {
    for (const store of stores) store.close();
    stores.clear();
  }
  t.after(() => { close(); dir.remove(); });
  function open(path = project, create = false) {
    const store = new ProjectStore(data, path, create);
    stores.add(store);
    return store;
  }
  mkdirSync(inbox, { recursive: true });
  const owner = open(project, true);
  owner.manage({ op: "inbox", enabled: true });
  function connect(host: ProjectHost) {
    const store = open(), actor = randomBytes(32).toString("hex"), session = randomUUID();
    const who = (): ProjectIdentity => ({ host, project, actor, session, turn: randomUUID() });
    grant(owner, store, who());
    return {
      host, who, store,
      list: () => store.list(who()),
      read: (id: string, view: View = {}) => store.read(who(), id, view),
      decide: (choice: Choice) => store.decide(who(), choice),
      publish(file: string, bytes: Buffer, asset?: string) {
        writeFileSync(join(inbox, file), bytes);
        return store.publish(who(), asset ? { file, asset } : { file });
      },
    };
  }
  const codex = connect("codex"), claude = connect("claude");
  const ag = connect("antigravity"), sdk = connect("sdk");
  return { data, project, inbox, owner, open, close, codex, claude, ag, sdk, clients: [codex, claude, ag, sdk] };
}

type Proposal = { who: ProjectIdentity; choice: Choice };
type Outcome = Decision | "conflict";

// Both writers must see the old selection on their own connections before
// either writer can commit. No dependence on which scheduler wins.
export async function race(data: string, proposals: Proposal[]): Promise<Outcome[]> {
  const workers = proposals.map(proposal => new Worker(new URL(import.meta.url), { workerData: { data, ...proposal } }));
  const signal = AbortSignal.timeout(45_000);
  const receive = (worker: Worker) => once(worker, "message", { signal }).then(([message]) => message);
  try {
    await Promise.all(workers.map(receive));
    const results = workers.map(receive);
    for (const worker of workers) worker.postMessage("commit");
    return await Promise.all(results);
  } finally {
    await Promise.all(workers.map(worker => worker.terminate()));
  }
}

if (!isMainThread && parentPort) {
  const { data, who, choice }: Proposal & { data: string } = workerData;
  const store = new ProjectStore(data, who.project);
  let outcome: Outcome;
  try {
    const listing = store.list(who);
    assert.equal(listing.decisions.find(d => d.slot === choice.slot)?.revision, choice.base);
    parentPort.postMessage("ready");
    await once(parentPort, "message");
    try { outcome = store.decide(who, choice); }
    catch (error) {
      if (!(error instanceof ProjectError && error.code === "conflict")) throw error;
      outcome = "conflict";
    }
  } finally { store.close(); }
  parentPort.postMessage(outcome);
}
