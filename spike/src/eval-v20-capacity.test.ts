import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { capacityFixture, inspectDelivery } from "./eval-v20-capacity.ts";
import { cases, pair } from "./eval-v20-capacity-report.ts";

process.env.CAM_LANG = "zh";
const compare = (name: string) => pair(cases.find(c => c.name === name)!);

test("HTTP counts zstd bytes after the rewrite and never credits the failed step", async () => {
  const { scene, native, cam, costComparison, samePixelAnswers } = await compare("http");
  assert.equal(native.failure, "upstream-encoded");
  assert.equal(native.answers.length, 14);
  assert.equal(native.rows.length, 15);
  assert.equal(cam.complete, true);
  assert.equal(cam.answers.length, 16);
  assert.deepEqual(cam.answers.slice(0, 14), native.answers);
  assert.equal(costComparison, "incomplete");
  assert.equal(samePixelAnswers, null);
  const row = cam.rows[14];
  assert.equal(row.originals, 5);
  assert.deepEqual(row.ingress, native.rows[14].upstream);
  assert(row.ingress!.decoded > row.ingress!.encoded);
  assert(row.ingress!.encoded > scene.encoded && row.upstream!.encoded < scene.encoded);
  assert(cam.rows[13].upstream!.decoded > scene.encoded);
});

test("an upstream decoded limit can be rescued, an equal proxy limit stops before rewriting", async () => {
  const remote = await compare("decoded-limit"), proxy = await compare("proxy-limit");
  assert.equal(remote.native.failure, "upstream-decoded");
  assert(remote.cam.complete && proxy.native.complete);
  assert.equal(proxy.cam.failure, "proxy-decoded");
  const last = proxy.cam.rows.at(-1)!;
  assert.equal(last.step, 15);
  assert.equal(last.upstream, undefined);
  assert(last.ingress!.encoded < proxy.scene.ingress! && last.ingress!.decoded > proxy.scene.ingress!);
});

for (const [name, stop, count] of [
  ["early-limit", 11, 11], ["pinned", 15, 15], ["manual", 15, 15], ["disabled", 15, 15], ["one-group", 1, 15],
] as const) test(name + ": keep protected originals even when both arms exceed the ceiling", async () => {
  const { native, cam, costComparison } = await compare(name);
  for (const run of [native, cam]) {
    assert.equal(run.complete, false);
    assert.equal(run.failure, "upstream-encoded");
    assert.equal(run.rows.length, stop);
    assert.equal(run.rows.at(-1)?.originals, count);
    assert(run.rows.every(r => r.candidateValid));
    assert.equal(run.answers.length, stop - 1);
  }
  assert.equal(costComparison, "incomplete");
});

test("small PNGs complete with matching answers despite extra encoded bytes", async () => {
  const { cam, native, costComparison, samePixelAnswers } = await compare("small");
  assert.equal(samePixelAnswers, true);
  assert.equal(costComparison, "unmeasured");
  assert(cam.rows[1].upstream!.encoded > native.rows[1].upstream!.encoded);
});

test("WS rollover rejects the local delta before a verified full replay, then resumes deltas", async () => {
  const { native, cam, samePixelAnswers } = await compare("ws");
  assert.equal(samePixelAnswers, true);
  assert.deepEqual(cam.rows.slice(-3).map(r => r.kind), ["rollover", "reconnect", "delta"]);
  assert.deepEqual(native.rows[14].upstream, cam.rows[14].ingress);
  assert.equal(cam.rows[14].upstream, undefined);
  assert.equal(cam.rows[15].originals, 5);
  assert.equal(cam.rows[16].originals, 1);
  assert(cam.rows[15].upstream!.encoded > native.rows[14].upstream!.encoded);
});

test("WS can rescue a full reconnect or fail where native deltas fit", async () => {
  const drop = await compare("ws-drop"), tight = await compare("ws-tight");
  assert(drop.cam.complete && tight.native.complete);
  assert.equal(drop.native.failure, "upstream-encoded");
  assert.equal(drop.native.rows.at(-1)?.step, 16);
  assert.deepEqual(drop.native.rows.at(-1)?.upstream, drop.cam.rows.at(-1)?.ingress);
  assert.equal(tight.cam.failure, "upstream-encoded");
  assert.equal(tight.cam.rows.at(-1)?.kind, "reconnect");
  assert.equal(tight.cam.answers.length, 14);
});

test("byte acceptance alone cannot pass missing, reordered or incorrect first deliveries", () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "cam-capacity-audit-"));
  const { input, append } = capacityFixture(temp.path, 8);
  append(2);
  const sent = structuredClone(input);
  const check = (prior = 0) => inspectDelivery(Buffer.from(JSON.stringify({ input: sent })), input, 1, prior, "auto").ok;
  assert(check());
  assert(!check(1));
  sent.at(-1)!.output.reverse();
  assert(!check());
  sent.at(-1)!.output.pop();
  assert(!check());
  sent.splice(1, 1);
  assert(!check());
});
