import assert from "node:assert/strict";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { decodeBody } from "../../plugin/src/core/engine/transport.ts";
import { sample } from "./astra-clips.ts";
import { hash, StudioAudit } from "./astra-edit-audit.ts";
import { score } from "./astra-edit-report.ts";

function fixture(dir: string) {
  const storage = join(dir, "storage"), work = join(dir, "work");
  mkdirSync(storage); mkdirSync(work);
  const audit = new StudioAudit();
  const send = (input: any[], turn = "one", thread = "root") =>
    audit.inspect({ input }, storage, work, thread, turn, "zstd");
  function issue(i: number, turn = "one") {
    const key = String(i).padStart(32, "0"), ref = "CAM-CLIP-" + key;
    const bytes = Buffer.from(sample().data, "base64");
    bytes[bytes.length - 1] = i;
    const file = "mix.wav";
    writeFileSync(join(work, file), bytes);
    writeFileSync(join(storage, key + ".wav"), bytes);
    writeFileSync(join(storage, key + ".json"), JSON.stringify({ thread: "root", turn, ref,
      hash: hash(bytes), sourceHash: hash(bytes), file, start: 0, end: 4 }));
    return { ref, bytes, path: join(storage, key + ".wav"), p: { type: "input_text", text: ref } };
  }
  return { send, issue };
}
const pair = (id: string, ...output: object[]) => [
  { type: "custom_tool_call", name: "exec", call_id: id }, { type: "custom_tool_call_output", call_id: id, output },
];
function clips(body: Buffer) {
  return JSON.parse(decodeBody(body, "zstd")!.toString()).input.flatMap((i: any) => i.output ?? [])
    .filter((p: any) => p.type === "input_audio").map((p: any) => Buffer.from(p.audio_url.split(",")[1], "base64"));
}

test("first listens are exact and ordered, retries do not inflate the count, subsequent versions expire", () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "edit-"));
  const { send, issue } = fixture(temp.path);
  const a = issue(1), b = issue(2);
  const batch = pair("a", a.p, b.p);
  const first = send(batch);
  assert.deepEqual(clips(first.body), [a.bytes, b.bytes]);
  assert.equal(first.row.wire, first.row.keepWire);
  assert.equal(first.row.fresh.length, 2);
  const retry = send(batch);
  assert.deepEqual(retry.body, first.body);
  assert.equal(retry.row.fresh.length, 0);
  const c = issue(3, "two");
  const all = [...batch, ...pair("c", c.p)];
  const revised = send(all, "two");
  assert.deepEqual(clips(revised.body), [c.bytes]);
  assert.equal(revised.row.carried, 2);
  assert.equal(revised.row.fresh[0].sourceHash, hash(c.bytes));
  const text = send(all, "three");
  assert.deepEqual(clips(text.body), []);
  assert(text.row.wire < text.row.keepWire);
});

test("foreign, copied, missing, ambiguous, and corrupted references cannot release unverified audio", () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "edit-"));
  const { send, issue } = fixture(temp.path);
  const a = issue(1), items = pair("a", a.p);
  assert.equal(send(items, "two").row.expanded, 0);
  assert.equal(send(items, "one", "fork").row.expanded, 0);
  assert.equal(send([{ type: "message", role: "user", content: [a.p] }]).row.expanded, 0);
  assert.equal(send(items.slice(1)).row.expanded, 0);
  assert.throws(() => send([...items, ...pair("b", a.p)]), /reused/);
  writeFileSync(a.path, "wrong");
  assert.throws(() => send(items), /mismatch/);
});

test("an unmodified native bypass still counts, and replay of the same version does not meet the next edit target", () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "edit-"));
  const { send, issue } = fixture(temp.path);
  const a = issue(1);
  const first = pair("a", a.p);
  const original = send(first);
  const native = { type: "input_audio", audio_url: "data:audio/wav;base64," + a.bytes.toString("base64") };
  const second = send([...first, ...pair("b", native)], "two");
  assert.deepEqual(clips(second.body), [a.bytes]);
  assert.equal(second.row.fresh[0].path, "native");
  const turns = [1,2].map(() => ({ files: { "mix.wav": hash(a.bytes) }, commands: [] }));
  const scored = score({ turns, history: {}, scene: "overwrite", rows: [original,second].map((r,i) =>
    ({ ...r.row, turn: i + 1, completed: true })) });
  assert.equal(scored.cam, 1);
  assert.equal(scored.native, 1);
  assert.equal(scored.covered, 1);
  assert.equal(scored.required, 3);
});
