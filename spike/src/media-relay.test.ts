// Offline request -> worker -> host result -> request. No RPC transport, CLI,
// account or network. The test writes only the synthetic host side of history.
import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AudioRelay, type AudioEdit } from "../../plugin/src/adapters/codex/audio-relay.ts";
import { excerpt, sample } from "../transport/audio-clips.ts";
import { audioFixture as fixture } from "./media-relay-fixture.ts";

type Json = Record<string, any>;
const skip = !["win32", "linux"].includes(process.platform);
const file = "mix.wav", budget = 4 * 1024 ** 2;

function send(edit: AudioEdit, groups: number, ...wav: Buffer[]) {
  assert.equal(edit.commit(), true);
  assert.equal(edit.counts.groups, groups);
  assert.equal(edit.counts.clips, wav.length);
  assert.equal(edit.counts.missing, 0);
  const input: Json[] = JSON.parse(edit.raw.toString()).input;
  const at = input.findLastIndex(p => p.role === "user");
  assert.equal(input[at - 1].role, "developer");
  assert.match(input[at - 1].content[0].text, /cam_listen/);
  const parts = input.flatMap(p => p.output ?? []).filter(p => p.type === "input_audio");
  assert.equal(parts.length, wav.length);
  for (const [i, expected] of wav.entries()) {
    assert.ok(parts[i].audio_url === "data:audio/wav;base64," + expected.toString("base64"), "exact WAV " + i);
  }
  return input;
}

test("ordinary HTTP and WS requests skip discovery, and large turns defer scanning", async () => {
  let checks = 0, reads = 0;
  const relay = new AudioRelay(tmpdir(), tmpdir(), () => { checks++; return false; });
  const peer = { host: "codex" as const, session: "session", turn: "turn", account: "account" };
  const input: Json[] = [
    { role: "user", content: "Listen to mix.wav." },
    { role: "user", content: [{ text: "Write the captions." }] },
    { type: "custom_tool_call", name: "exec", input: "text('ready')" },
  ];
  const q = { model: "gpt-6.3-astra", stream: true, input };
  assert.equal(await relay.start(peer, q), undefined);
  assert.equal(await relay.requiresHttp(peer, peer.turn, q), false);
  input[1].content = [{ text: "Export mix.wav." }, { text: "Don't listen." }];
  assert.equal(await relay.start(peer, q), undefined);
  assert.equal(checks, 0);
  input[1] = { type: "custom_tool_call", name: "exec", get input() { reads++; return "mix.wav"; } };
  input[2].input = "x".repeat(8192);
  assert.equal(await relay.start(peer, q), undefined);
  assert.equal(checks, 1);
  assert.equal(reads, 0);
  input.push({ type: "custom_tool_call", name: "exec", input: "export('mix.wav')" });
  assert.equal(await relay.requiresHttp(peer, peer.turn, q), false);
  assert.equal(checks, 2);
  relay.close();
});

test("authorized large prompts and later same-turn steps retain listening", { skip }, async () => {
  using temp = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-relay-"));
  using f = fixture(temp.path);
  const { peer, edit } = f.begin("x".repeat(8192) + " Listen to mix.wav.");
  send(await edit(), 0);
  const q = f.request();
  q.input = q.input.filter(item => item.role !== "user");
  q.input.push({ type: "custom_tool_call_output", output: "done" });
  assert.equal(await f.relay.requiresHttp(peer, peer.turn, q), true);
});

test("a native upload blocks the initial listening hint and lease even if removed during rewriting", { skip }, async () => {
  using temp = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-relay-"));
  using f = fixture(temp.path);
  f.save(Buffer.from(sample().data, "base64"));
  const { peer, call } = f.begin("Listen to mix.wav.");
  const original = f.request(), sent = f.request();
  original.input.at(-1)!.content.push({ type: "input_audio", audio_url: "native" });
  const stage = await f.relay.start(peer, original);
  assert.equal(stage?.(sent, {}, Buffer.byteLength(JSON.stringify(sent)), budget), undefined);
  assert.deepEqual(sent, f.request());
  assert.equal(await call([{ file }]).listen(), null);
  assert.equal(f.status().versions, 0);
});

test("a conflicting file leaves an explanation at the receipt without renewing listening access", { skip }, async () => {
  using temp = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-relay-"));
  using f = fixture(temp.path);
  const wav = Buffer.from(sample().data, "base64");
  f.save(wav);
  const { peer, call, edit } = f.begin("Listen to mix.wav.");
  send(await edit(), 0);
  await call([{ file }]).finish();
  const stage = await f.relay.start(peer, f.request());
  assert(stage);
  const sent = f.request();
  sent.input.find(item => item.role === "user")!.content.push({ type: "input_file", file_id: "native" });
  const blocked = stage(sent, {}, Buffer.byteLength(JSON.stringify(sent)), budget);
  assert(blocked && blocked.commit());
  assert.equal(blocked.complete, undefined);
  assert.deepEqual([blocked.counts.groups, blocked.counts.missing], [0, 1]);
  const input: Json[] = JSON.parse(blocked.raw.toString()).input;
  assert.deepEqual(input.slice(0, -1), sent.input.slice(0, -1));
  assert.match(input.at(-1)!.output.at(-1).text, /Audio unavailable.*existing media/i);
  assert.doesNotMatch(blocked.raw.toString(), /CAM-AUDIO-|input_audio|data:audio/);
  assert.equal(await call([{ file }]).listen(), null);
  send(await edit(), 1, wav);
});

test("the WS relay refuses a conflicting rewritten frame before publishing a listening lease", { skip }, async () => {
  using temp = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-relay-"));
  using f = fixture(temp.path);
  f.save(Buffer.from(sample().data, "base64"));
  const { peer, call } = f.begin("Listen to mix.wav.");
  const saved = process.env.CAM_AUDIO_WS;
  process.env.CAM_AUDIO_WS = "1";
  const ws = f.relay.websocket(peer);
  if (saved === undefined) delete process.env.CAM_AUDIO_WS;
  else process.env.CAM_AUDIO_WS = saved;
  assert(ws);
  const q = { ...f.request(), client_metadata: { thread_id: peer.session, turn_id: peer.turn } };
  const first = await ws(peer.turn, q, q, budget, false);
  assert(first && first.commit() && first.complete());
  const sent = structuredClone(q);
  sent.input.at(-1)!.content.push({ type: "input_file", file_id: "native" });
  assert.equal(await ws(peer.turn, q, sent, budget, false), false);
  assert.equal(await call([{ file }]).listen(), null);
  assert.equal(f.status().versions, 0);
});

test("real relay replays the complete turn and recalls selected revisions after an overwrite", { skip }, async () => {
  using temp = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-relay-"));
  using f = fixture(temp.path);
  const a = Buffer.from(sample().data, "base64"), b = Buffer.from(a);
  for (let i = 44; i < b.length; i += 2) b.writeInt16LE(Math.trunc(a.readInt16LE(i) / 2), i);
  f.save(a);
  const first = f.begin("Listen to mix.wav after each export.");
  assert.equal(await f.relay.requiresHttp(first.peer, first.peer.turn, f.request()), true);
  send(await first.edit(), 0);
  const marker = await first.call([{ file }]).finish();
  f.save(b);
  const heard = send(await first.edit(), 1, a);
  assert.equal(JSON.stringify(heard).includes(marker), false);
  await first.call([{ file }]).finish();
  send(await first.edit(), 2, a, b);
  send(await first.edit(), 2, a, b);
  const stale = await first.edit();
  first.end();
  const text = f.begin("只写一行字幕，不用试听音频。");
  assert.equal(await f.relay.requiresHttp(text.peer, text.peer.turn, f.request()), false);
  assert.equal(await f.relay.start(text.peer, f.request()), undefined);
  const oldCommit = stale.commit();
  text.end();
  const later = f.begin("回听 mix.wav 的第二版和第一版片段。");
  const newFallback = await f.relay.requiresHttp(later.peer, later.peer.turn, f.request());
  assert.deepEqual({ oldCommit, newFallback }, { oldCommit: false, newFallback: true });
  const prior = send(await later.edit(), 0);
  assert.ok(JSON.stringify(prior).includes(marker));
  await later.call([{ file, revision: 2 }, { file, revision: 1, start: 0.5, end: 1.5 }]).finish();
  send(await later.edit(), 1, b, Buffer.from(excerpt(a), "base64"));
  assert.equal(f.status().versions, 2);
  assert.doesNotMatch(readFileSync(f.path, "utf8"), /input_audio|data:audio/);
});

test("an uncommitted request, a changed result and a revoked grant cannot deliver audio", { skip }, async () => {
  using temp = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-relay-"));
  using f = fixture(temp.path);
  f.save(Buffer.from(sample().data, "base64"));
  const { peer, call, edit } = f.begin("Listen to mix.wav.");
  const first = await edit();
  const operation = call([{ file }]);
  assert.equal(await operation.listen(), null);
  assert.equal(f.status().versions, 0);
  send(first, 0);
  await operation.finish();
  const q = f.request();
  const stage = await f.relay.start(peer, q);
  assert.ok(stage);
  const changed = structuredClone(q);
  changed.input.at(-1)!.id = "swapped";
  const rejected = stage(changed, {}, Buffer.byteLength(JSON.stringify(changed)), budget);
  assert.ok(rejected);
  assert.equal(rejected.counts.missing, 1);
  assert.doesNotMatch(rejected.raw.toString(), /input_audio|data:audio/);
  const ready = await edit();
  assert.equal(ready.counts.groups, 1);
  f.automatic(false);
  assert.equal(ready.commit(), false);
  assert.equal(await f.relay.start(peer, q), undefined);
  f.automatic(true);
  const retry = await edit();
  f.revoke();
  assert.equal(retry.commit(), false);
  assert.equal(await f.relay.start(peer, q), undefined);
  assert.equal(await operation.listen(), null);
});

test("failed, superseded, duplicate and revoked attempts cannot advance the audio window", { skip }, async () => {
  using temp = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-delivery-"));
  using f = fixture(temp.path);
  const wav = Buffer.from(sample().data, "base64");
  f.save(wav);
  const { edit, call } = f.begin("Listen to mix.wav.");
  send(await edit(), 0);
  for (let n = 1; n <= 11; n++) {
    // Distinct windows are new observations. Only the transport attempt
    // below is repeated, with exactly the same tool result.
    await call([{ file, start: n / 100 }]).finish();
    const attempt = await edit();
    assert.equal(attempt.complete?.(), false);
    assert(attempt.commit());
    const retry = await edit();
    assert.equal(attempt.complete?.(), false);
    assert.deepEqual(retry.counts, attempt.counts);
    assert(retry.raw.equals(attempt.raw));
    assert(retry.commit());
    assert.equal(retry.counts.groups, n < 11 ? n : 3);
    assert.equal(retry.complete?.(), true);
    assert.equal(retry.complete?.(), false);
  }
  await call([{ file, revision: 1 }, { file }]).finish();
  const pair = await edit();
  assert.equal(pair.counts.omitted, 8);
  assert.equal(pair.counts.clips, 5);
  assert(pair.commit());
  f.revoke();
  assert.equal(pair.complete?.(), false);
});

test("confirmed read loops stop without a receipt, then accept a new export at the same path", {skip}, async () => {
  using temp = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-loop-"));
  using f = fixture(temp.path);
  const wav = Buffer.from(sample().data, "base64");
  f.save(wav);
  const { edit, call } = f.begin("Listen to mix.wav.");
  send(await edit(), 0);
  for (let i = 0; i < 3; i++) {
    await call([{ file }]).finish();
    const next = await edit();
    assert.ok(next.commit());
    assert.ok(next.complete?.());
  }
  await call([{ file, revision: 1 }]).duplicate();
  assert.ok((await edit()).commit());
  await call([{ file }]).duplicate("New observation from a different command");
  assert.ok((await edit()).commit());
  await call([{file}]).finish();
  assert.ok((await edit()).commit());
  wav[50] ^= 1;
  f.save(wav);
  await call([{ file }]).finish();
  assert.equal(f.status().versions, 2);
  const updated = await edit();
  assert.ok(updated.commit());
  assert.ok(updated.raw.includes(wav.toString("base64")));
});
