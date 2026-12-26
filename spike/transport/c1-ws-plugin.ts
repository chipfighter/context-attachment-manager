// node spike/transport/c1-ws-plugin.ts
// The first model response invokes the marketplace MCP through Code Mode.
// The launcher only adds the C1 probe to the temporary installation.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveSlots } from "./c1-receipts.ts";
import { checkPlugin, prepare } from "./c1-client.ts";
import { runOffline } from "./c1-ws-host.ts";

type Json = Record<string, any>;
export function install(url: string, expected: Buffer, callId: string) {
  assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(url));
  const route = url + "/backend-api/codex";
  const c = prepare("grant", route, false);
  writeFileSync(join(c.work, "take.wav"), expected, { flag: "wx" });
  const app = c.launch();
  const item = { type: "custom_tool_call", name: "exec", namespace: "functions", status: "completed",
    id: "ctc_1", call_id: callId,
    input: 'const r=await tools.mcp__codex_attachment_manager__cam_listen({file:"take.wav"});text(r.content[0].text);' };
  let thread = "", rollout = "", turn = "", plugin = "";
  function state(active: boolean) {
    writeFileSync(join(c.dir, "active.json"), JSON.stringify({ active, grant: true, epoch: c.epoch,
      plugin, thread, turn, rollout, route }));
  }
  function probe() {
    const probes = c.audit().filter(row => row.event === "probe");
    assert.equal(probes.length, 1, "Expected exactly one MCP execution");
    assert.equal(probes[0].reason, "prepared");
    return probes[0];
  }
  return {
    app, item, home: c.home, data: c.data, work: c.work, bin: c.bin,
    async bind(start: Json) {
      thread = start.thread.id;
      rollout = start.thread.path;
      const checked = await checkPlugin(app, thread, "grant");
      assert(c.audit().some(row => row.event === "launcher" && row.installed));
      plugin = checked.plugin;
    },
    activate(meta: Json) {
      assert(!turn && meta.thread_id === thread && meta.turn_id && plugin && rollout);
      turn = meta.turn_id;
      state(true);
    },
    verify(input: Json[], activeTurn: string) {
      assert.equal(activeTurn, turn);
      probe();
      const slots=resolveSlots({dir:c.dir,epoch:c.epoch,thread,turn,route},input,input);
      assert.equal(slots.length,1);
      const call = input.find(v => v.call_id === callId);
      assert(call?.id === item.id && call.input === item.input);
      assert(slots[0].callId===callId && slots[0].wav.equals(expected));
      return slots[0];
    },
    summary() {
      const row = probe();
      const raw = readFileSync(rollout, "utf8");
      assert(!raw.includes('"type":"input_audio"') && !raw.includes(expected.toString("base64")));
      return { plugin, executions: 1, nested: row.nested, waitMs: row.waitMs, localAudio: false };
    },
    deactivate() { state(false); },
  };
}

if (import.meta.main) runOffline(true);
