// Test-only preload. The existing Claude project probe restricts upstream
// traffic to its loopback server and simulates the signed-in route headers.
import "./project-claude-probe-engine.ts";
import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { basename, join } from "node:path";
import { wirePrompt } from "../../plugin/src/adapters/protocols/handoff.ts";
import { locateNativeSession } from "../../plugin/src/core/handoff/location.ts";
import { Handoff as Host } from "../../plugin/src/handoff.ts";
import { reviewNative } from "../../plugin/src/review-native.ts";

const home = process.env.HOME!, mirror = join(home, "mirror"), root = join(home, "data");
assert(/^project-claude-review-/.test(basename(home)) && root === process.env.CAM_DATA_DIR);
const account: { accountUuid: string; organizationUuid: string } =
  JSON.parse(readFileSync(join(home, "owner.json"), "utf8"));
const known = new Map<string, string>();

// Read complete CLI rows only. Its API-key mode has no session-owner row.
// The disposable mirror supplies that one record without editing originals.
function sync() {
  for (const [sessionId, previous] of known) {
    let file;
    try { file = locateNativeSession("claude", sessionId, process.env.CLAUDE_CONFIG_DIR!); }
    catch { assert(!previous); continue; } // First user message can be in flight.
    const raw = readFileSync(file, "utf8");
    const first = JSON.stringify({ type: "session-owner", sessionId, ...account });
    const next = first + "\n" + raw.slice(0, raw.lastIndexOf("\n") + 1);
    assert(!raw.includes('"type":"session-owner"') && next.startsWith(previous));
    if (next.length > previous.length) {
      appendFileSync(join(mirror, "projects", "fixture", sessionId + ".jsonl"), next.slice(previous.length));
      known.set(sessionId, next);
    }
  }
}

const proxy = new URL("../../plugin/src/proxy.ts", import.meta.url).href;
registerHooks({ resolve(name, context, next) {
  return context.parentURL === proxy && name === "./handoff.ts"
    ? { shortCircuit: true, url: import.meta.url } : next(name, context);
} });

export class Handoff extends Host {
  constructor(...[data, homes, now]: ConstructorParameters<typeof Host>) {
    assert(data === root && homes.claude === process.env.CLAUDE_CONFIG_DIR);
    super(data, { ...homes, claude: mirror }, now);
  }
  override async prepare(...[peer, json, ...rest]: Parameters<Host["prepare"]>) {
    const user = JSON.parse(json.metadata.user_id);
    assert(peer.host === "claude" && user.session_id === peer.session && !user.account_uuid);
    if (!known.has(peer.session)) known.set(peer.session, "");
    const started = performance.now();
    sync();
    const timer = setInterval(sync, 10);
    try {
      const user_id = JSON.stringify({ ...user, account_uuid: account.accountUuid });
      const offer = await super.prepare(peer, { ...json, metadata: { ...json.metadata, user_id } }, ...rest);
      const wire = wirePrompt("claude", json.messages);
      assert(wire);
      // Do not delay the upstream response while measuring a late native
      // write. In particular, this timer never retries the grant itself.
      function measure(atPrepare: boolean) {
        if (!atPrepare) sync();
        const view = reviewNative(mirror, "claude", peer.session, root);
        const match = view?.turns.find(t => t.prompt === wire!.prompt &&
          JSON.stringify(wire!.uploads) === JSON.stringify(t.pictures.map(p => p.digest)));
        const ms = Math.round(performance.now() - started);
        if (!match && ms < 1000) { setTimeout(() => measure(false), 5).unref(); return; }
        appendFileSync(join(home, "prepare.jsonl"), JSON.stringify({
          session: peer.session, promptId: match?.promptId, initial: wire!.initial, atPrepare, ms,
          owner: view?.owner?.user === account.accountUuid && view.owner.account === account.organizationUuid,
          offered: !!offer,
        }) + "\n");
      }
      measure(true);
      return offer;
    } finally { clearInterval(timer); }
  }
}
