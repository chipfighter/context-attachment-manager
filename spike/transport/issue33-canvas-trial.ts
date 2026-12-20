// Test-only entry point. No monkey patch or changes to the installed proxy.
// Compare the general transform with the independently generated expected PNG.
import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { runTrial } from "./issue33-trial.ts";
import { applyCanvas } from "./issue33-canvas.ts";
import { series } from "./issue33-series.ts";
import { generatedPreview } from "./issue33-generated-preview.ts";

const expected = JSON.parse(process.env.CAM_CARD_DIGESTS ?? "null");
assert(Array.isArray(expected) && expected.length === 2 && expected.every(s => /^[a-f0-9]{64}$/.test(s)));
assert(process.argv.includes("--test-native-ws") && process.argv.includes("--test-ws-guard") && process.env.CAM_DATA_DIR);
const samples = process.env.CAM_SERIES_SEED ? series(Number(process.env.CAM_SERIES_SEED)).versions.map(v =>
  "data:image/png;base64," + v.png.toString("base64")) : null;
await runTrial(async (json, _generated, previous) => {
  if (samples) {
    const eligible = new WeakSet<object>();
    for (const item of json.input) {
      if (item.type !== "custom_tool_call_output" || !Array.isArray(item.output)) continue;
      for (const part of item.output) if (part.type === "input_image" && samples.includes(part.image_url)) eligible.add(part);
    }
    return generatedPreview(json,eligible,previous);
  }
  // A synthetic MCP call is deliberately not recognized as the built-in
  // generator. Only admit its hash-checked, testkit-generated second card.
  const oracle = { ...json };
  if (!applyCanvas(oracle, expected as [string, string], process.env.CAM_EDGE_TEST === "1")) return false;
  const at = oracle.input.findIndex((item: object, i: number) => json.input[i] !== item);
  const output = json.input[at].output;
  const changed = output.findIndex((part: object, i: number) => oracle.input[at].output[i] !== part);
  assert(await generatedPreview(json, new WeakSet([output[changed]]), previous));
  assert.deepEqual(json.input, oracle.input);
  appendFileSync(join(process.env.CAM_DATA_DIR!, "canvas.jsonl"), JSON.stringify({ padded: 1 }) + "\n");
  return true;
});
