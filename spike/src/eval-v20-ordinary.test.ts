import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { ordinary } from "./eval-v20-ordinary.ts";

test("ordinary comparisons keep native controls and exact text deltas across both transports", async () => {
  // Exercise --baseline without requiring a local historical checkout in CI.
  const runs = await ordinary(resolve(import.meta.dirname, "../.."));
  assert.equal(runs.length, 8);
  for (const transport of ["ws", "http"]) {
    const get = (name: string) => runs.find(r => r.transport === transport && r.name === name)!;
    const http = transport === "http";
    for (const [name, requests] of [["text", 6], ["short-code", 5], ["upload", 1], ["tool-screen", 3]] as const) {
      const { native, cam, baseline, vsNative, vsBaseline } = get(name);
      const recalls = name === "tool-screen" ? 1 : 0;
      assert.deepEqual(baseline, cam);
      assert(vsBaseline && Object.values(vsBaseline).every(n => n == null || n === 0));
      assert.equal(native.requests, requests);
      assert.equal(cam.requests, requests + recalls);
      assert.equal(cam.recalls, recalls);
      assert.equal(vsNative.requests, recalls);
      assert.equal(cam.declarationBytes, 33 * cam.rows.filter(r => r.full).length);
      assert(cam.encoded > 0 && cam.decoded > cam.encoded);
    }
    for (const name of ["text", "short-code"]) {
      const { native, cam, vsNative } = get(name);
      assert.equal(vsNative.decoded, cam.declarationBytes);
      for (const [i, row] of cam.rows.entries()) {
        const full = http || i === 0 || (name === "short-code" && i >= 3);
        assert.equal(row.full, full);
        assert.equal(row.decoded - native.rows[i].decoded, full ? 33 : 0);
        if (!full) assert.deepEqual(row, native.rows[i]);
      }
    }
    const code = get("short-code");
    assert.equal(code.vsNative.relativeCost, code.cam.relativeCost! - code.native.relativeCost!);
    assert(code.vsNative.relativeCost! < code.native.relativeCost! / 100);
    // Upload carries an image label and instructions. The follow-up on
    // the tool screenshot checks its original pixels inside switchWire.
    assert(get("upload").vsNative.decoded > 33);
    assert.deepEqual(get("tool-screen").cam.rows.map(r => r.full), [true, http, true, http]);
  }
});
