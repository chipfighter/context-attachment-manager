// Synthetic Codex turns shared by in-process relay and loopback HTTP tests.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { callListen } from "../../plugin/src/audio-rpc.ts";
import { audioPublisher } from "../../plugin/src/adapters/codex/audio-announcement.ts";
import { AudioRelay } from "../../plugin/src/adapters/codex/audio-relay.ts";
import { rewriteBody } from "../../plugin/src/adapters/codex/engine.ts";
import { PLUGIN_ID, SERVER_NAME } from "../../plugin/src/adapters/codex/install.ts";
import { codexProject } from "../../plugin/src/adapters/codex/media-scope.ts";
import { MediaStore } from "../../plugin/src/core/media/store.ts";
import { duplicateMedia, type MediaResult } from "../../plugin/src/core/media/feedback.ts";
import type { AudioChoice } from "../../plugin/src/core/media/types.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { line, startThread } from "./testfixtures.ts";

type Json = Record<string, any>;
const part = (text: string) => ({ type: "input_text", text });
const info = "internal_chat_message_metadata_passthrough";

export function audioFixture(dir: string, port?: number) {
  return mediaFixture<AudioChoice>(dir, {
    file: "mix.wav", tool: "cam_listen", marker: /CAM-AUDIO-[a-f0-9]{32}/, budget: 4 * 1024 ** 2,
    Store: MediaStore, publish: audioPublisher,
    async invoke(relay, publisher, args, meta) {
      if (!port) return relay.listen(args, meta);
      const response = await callListen(port, publisher, "en", args, meta);
      return response.isError ? null : response.content[0].text as string;
    },
  });
}

type Publisher = ReturnType<typeof audioPublisher>;
type Fixture<Choice> = {
  file: string; tool: string; marker: RegExp; budget: number; target?: number;
  Store: new (root: string) => Pick<MediaStore, "grant" | "status" | "revoke" | "close">;
  publish(root: string): Publisher;
  invoke(relay: AudioRelay, publisher: Publisher, args: { clips: Choice[] }, meta: Json): Promise<MediaResult>;
};

export function mediaFixture<Choice>(dir: string, options: Fixture<Choice>) {
  const home = join(dir, "home"), root = join(dir, "state"), cwd = join(dir, "project");
  const sessions = join(home, "sessions"), selection = join(root, "selection");
  const session = randomUUID(), account = randomUUID();
  mkdirSync(cwd);
  const path = startThread(sessions, session, { session_id: session, source: "cli", cwd, account_scoped: true,
    creator_account_id: account, creator_user_id: randomUUID() });
  const project = codexProject(home, session);
  const store = new options.Store(root);
  store.grant(project);
  const publisher = options.publish(root);
  assert.ok(publisher.list());
  const automatic = (auto: boolean) => writeSelection({ threadId: session, auto, autoSince: new Date().toISOString(), unchecked: {} }, selection);
  automatic(true);
  const relay = new AudioRelay(root, home, () => true);
  const row = (type: string, p: Json) => appendFileSync(path, line(type, p));
  const input: Json[] = [];
  const item = (p: Json) => {
    row("response_item", p);
    input.push(p);
  };
  const request = () => ({ model: "gpt-6.3-astra", stream: true, input: structuredClone(input) });
  function begin(text: string) {
    const turn = randomUUID();
    const peer = { host: "codex" as const, session, turn, account };
    row("event_msg", { type: "task_started", turn_id: turn, root_turn_id: turn });
    if (!input.length) {
      item({ type: "additional_tools", role: "developer", tools: [
        { type: "namespace", name: "functions", tools: [{ type: "custom", name: "exec" }] },
      ] });
      item({ type: "message", role: "developer",
        content: [part("<tools>\nDeferred tool namespaces:\n- mcp__" + SERVER_NAME + "\n</tools>")],
        [info]: { turn_id: turn, content_item_kinds: ["tools.deferred_namespaces"],
          content_item_metadata: [{ provenance: { type: "tool", namespace: "tool_search" } }] } });
    }
    row("turn_context", { turn_id: turn, disabled_plugin_ids: [], cwd });
    item({ type: "message", role: "user", content: [part(text)], [info]: { turn_id: turn } });
    async function edit() {
      const q = request();
      const stage = await relay.start(peer, q);
      assert.ok(stage, "eligible full request");
      const raw = Buffer.from(JSON.stringify(q));
      const { body, report } = rewriteBody(raw, undefined, session, sessions, selection, turn);
      const sent = JSON.parse(body.toString());
      const prepared = stage(sent, report, body.length, options.budget, options.target);
      assert.ok(prepared, "verified host and ordinary rewrite");
      assert.deepEqual(q, request());
      assert.deepEqual(sent, JSON.parse(body.toString()));
      return prepared;
    }
    function call(clips: Choice[]) {
      const id = randomUUID(), call_id = "outer_" + id, itemId = "ctc_" + id;
      const meta = { plugin_id: PLUGIN_ID, itemId, callId: "nested_" + id, threadId: session, sessionId: session,
        "x-codex-turn-metadata": { turn_id: turn, session_id: session, thread_id: session } };
      const args = { clips };
      item({ type: "custom_tool_call", name: "exec", id: itemId, call_id, status: "completed", [info]: { turn_id: turn },
        input: "const result=await tools.mcp__" + SERVER_NAME + "__" + options.tool + "(" + JSON.stringify(args) +
          ");text(result.content[0].text)" });
      const listen = () => options.invoke(relay, publisher, args, meta);
      return {
        listen,
        async duplicate(status = duplicateMedia[1]) {
          assert.deepEqual(await listen(), { feedback: "duplicate" });
          item({type:"custom_tool_call_output", id:"cto_"+id, call_id, [info]:{turn_id:turn},
            output:[part("Script completed"),part(status)]});
        },
        async finish() {
          const marker = await listen();
          assert.ok(typeof marker === "string", "worker issued a reference");
          assert.match(marker, options.marker);
          assert.doesNotMatch(marker, /data:(audio|image|video)/);
          item({ type: "custom_tool_call_output", id: "cto_" + id, call_id, [info]: { turn_id: turn },
            output: [part("Script completed"), part(marker)] });
          return marker;
        },
      };
    }
    return { peer, edit, call, end: () => row("event_msg", { type: "task_complete", turn_id: turn }) };
  }
  return { begin, relay, request, path, automatic, save: (data: Buffer) => writeFileSync(join(cwd, options.file), data),
    revoke: () => store.revoke(project), status: () => store.status(project),
    [Symbol.dispose]() { relay.close(); publisher.stop(); store.close(); } };
}
