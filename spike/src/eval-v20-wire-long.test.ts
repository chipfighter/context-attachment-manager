import assert from "node:assert/strict";
import test from "node:test";
import { checkTools, wireLong } from "./eval-v20-wire-long.ts";

process.env.CAM_LANG = "zh";

test("interleaved layout logs survive HTTP, a WS rollover, a forced replay and the following delta", async () => {
  const { http, ws, forcedWs, scene } = await wireLong({
    screens: 17, side: 32, dropAt: 19, ingress: 100_000, upstream: 54 * 1024, full: true,
  });
  assert.equal(scene.logs, 3);
  assert(scene.logBytes > 90_000);
  for (const pair of [http, ws, forcedWs]) {
    assert.equal(pair.cam.steps, 20);
    assert.equal(pair.cam.simulated.screenshots, 17);
    assert.equal(pair.native.screenshots, 17);
  }
  assert.equal(http.firstIngressRejection?.call, "layout10");
  assert(http.firstIngressRejection.encoded < 100_000 && http.firstIngressRejection.decoded > 100_000);
  assert(http.native.simulated.screenshots < 17);
  assert(http.cam.totalEncoded < http.native.totalEncoded);
  assert(ws.cam.totalEncoded > ws.native.totalEncoded);
  assert.deepEqual(ws.cam.reconnects.map(r => r.call), ["s15"]);
  assert.equal(ws.cam.reconnects[0].refusedDelta!.encoded, ws.native.rows![16].encoded);
  assert.equal(forcedWs.native.simulated.firstRejected?.kind, "drop");
  assert.equal(forcedWs.native.simulated.screenshots, 15);
  assert.deepEqual(forcedWs.cam.rows!.slice(-4).map(r => r.kind), ["rollover", "delta", "drop", "delta"]);
  assert.equal(forcedWs.cam.rows![18].ingress!.encoded, forcedWs.native.rows![18].encoded);
  assert.equal(forcedWs.cam.rows![18].originals, 6);
});

test("delivery audit rejects changed tool text, reordered items, wrong images or a placeholder on first delivery", () => {
  const log = { type: "function_call_output", call_id: "layout5", output: "第一行\nsecond line" };
  const call = { type: "function_call", call_id: "s6", arguments: "{}" };
  const shot = { type: "function_call_output", call_id: "s6", output: [{ type: "input_image", image_url: "A" }] };
  const source = [log, call, shot];
  assert.equal(checkTools(source, structuredClone(source), true), 1);
  assert.throws(() => checkTools(source, [call, log, shot], true));
  assert.throws(() => checkTools(source, [{ ...log, output: "第一行" }, call, shot], true));
  for (const part of [{ type: "input_image", image_url: "B" }, { type: "input_text", text: "omitted" }]) {
    assert.throws(() => checkTools(source, [log, call, { ...shot, output: [part] }], true));
  }
});
