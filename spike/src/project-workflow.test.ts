// Cross-host handoffs after authentication. Only the public project store API
// and synthetic files are used. Set CAM_TEST_VIDEO=1 for FFmpeg/FFprobe.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import type { Decision, Rendered } from "../../plugin/src/core/project/types.ts";
import { verifySync, videoEdges } from "../transport/media-video-fixture.ts";
import { labelsIn, pdfFile } from "./pdf-fixtures.ts";
import { grant, race, workflow } from "./project-workflow-fixtures.ts";
import { png } from "./testkit.ts";

function bytes(result: Rendered, index = 0) {
  const part = result.parts.at(index);
  assert.ok(part && part.type !== "text");
  return Buffer.from(part.data, "base64");
}

// Mono PCM16 at 8 kHz. The long recording is never built as one Buffer.
const second = 16_000;
function header(length: number) {
  const h = Buffer.from("524946460000000057415645666d74201000000001000100401f0000803e0000020010006461746100000000", "hex");
  h.writeUInt32LE(length + 36, 4);
  h.writeUInt32LE(length, 40);
  return h;
}

test("four independently authorized editors work on one cut", {
  skip: !["linux", "win32"].includes(process.platform),
}, async t => {
  const { data, project, inbox, owner, clients, codex, claude, ag, sdk, open, close } = workflow(t);
  const covers: { client: typeof codex; image: Buffer; id: string }[] = [];
  let asset: string | undefined;
  for (const [i, client] of clients.entries()) {
    const image = png(32, 24, (x, y) => [x * 7, y * 9, 51 * i]);
    const version = await client.publish("cover.png", image, asset);
    asset ??= version.asset;
    assert.equal(version.asset, asset);
    assert.equal(version.version, i + 1);
    assert.equal(version.source, client.host);
    covers.push({ client, image, id: version.id });
  }
  assert.equal(new Set(covers.map(c => c.id)).size, 4);
  assert.deepEqual(readFileSync(join(inbox, "cover.png")), covers[3].image);
  unlinkSync(join(inbox, "cover.png"));

  await t.test("all 12 directed pairs can select, review and reply with a different immutable version", async () => {
    for (const a of covers) {
      for (const b of covers) {
        if (a === b) continue;
        const slot = a.client.host + "-" + b.client.host;
        const first = a.client.decide({ slot, id: a.id, base: 0, note: "Opening frame" });
        const listing = b.client.list();
        const seen = listing.decisions.find(d => d.slot === slot);
        assert.deepEqual(seen, first, slot);
        assert.ok(listing.versions.some(v => v.id === a.id && v.readable && v.source === a.client.host), slot);
        assert.deepEqual(bytes(await b.client.read(seen.id)), a.image, slot);
        const reply = b.client.decide({ slot, id: b.id, base: seen.revision, note: "Keep more headroom" });
        assert.equal(reply.by, b.client.host);
        assert.equal(reply.revision, 2);
        const received = a.client.list().decisions.find(d => d.slot === slot);
        assert.deepEqual(received, reply, slot);
        assert.deepEqual(bytes(await a.client.read(received.id)), b.image, slot);
      }
    }
    const { decisions, history } = owner.state();
    assert.equal(decisions.length, 12);
    assert.equal(history.length, 24);
  });

  await t.test("two concurrent edits from the same base produce one winner and one conflict", async () => {
    const slot = "poster";
    const initial = ag.decide({ slot, id: covers[2].id, base: 0 });
    const proposals = covers.slice(0, 2).map(({ client, id }) => ({
      who: client.who(), choice: { slot, id, base: initial.revision, note: client.host },
    }));
    const results = await race(data, proposals);
    assert.equal(results.filter(r => r === "conflict").length, 1);
    const winner = results.find((r): r is Decision => r !== "conflict");
    assert.ok(winner);
    const proposal = proposals[results.indexOf(winner)];
    assert.equal(winner.id, proposal.choice.id);
    assert.equal(winner.by, proposal.who.host);
    assert.equal(winner.revision, initial.revision + 1);
    assert.deepEqual(sdk.list().decisions.find(d => d.slot === slot), winner);
    assert.deepEqual(owner.state().history.filter(d => d.slot === slot), [winner, initial]);
    const retry = covers[results.indexOf("conflict")];
    const current = retry.client.list().decisions.find(d => d.slot === slot);
    assert.deepEqual(current, winner);
    const final = retry.client.decide({ slot, id: retry.id, base: current.revision });
    assert.deepEqual(owner.state().history.filter(d => d.slot === slot), [final, winner, initial]);
  });

  await t.test("a new actor, another project or a hidden revision cannot reveal the wrong selection", async () => {
    const { id } = covers[0];
    const stranger = { ...codex.who(), actor: randomBytes(32).toString("hex") };
    assert.throws(() => codex.store.list(stranger), { code: "access" });
    await assert.rejects(codex.store.read(stranger, id), { code: "access" });
    const path = join(dirname(project), "alternate", "cut");
    mkdirSync(path, { recursive: true });
    const other = open(path, true), who = { ...codex.who(), project: path };
    grant(other, other, who);
    const listing = other.list(who);
    assert.deepEqual(listing.versions, []);
    assert.deepEqual(listing.decisions, []);
    await assert.rejects(other.read(who, id), { code: "missing" });
    await assert.rejects(codex.store.read(who, id), { code: "access" });
    const slot = "restricted";
    const prior = codex.decide({ slot, id, base: 0 });
    const privateCopy = await owner.upload("cover.png", Readable.from([covers[1].image]));
    owner.manage({ op: "decide", slot, id: privateCopy.id, base: prior.revision, note: "Private choice" });
    const visible = claude.list();
    assert.ok(!visible.decisions.some(d => d.slot === slot));
    assert.ok(!visible.versions.some(v => v.id === privateCopy.id));
    assert.throws(() => claude.decide({ slot, id, base: prior.revision }), { code: "access" });
    await assert.rejects(claude.read(privateCopy.id), { code: "access" });
    assert.deepEqual(bytes(await claude.read(covers[1].id)), covers[1].image);
  });

  await t.test("a PDF page prompts a log review and a reply from two other editors", async () => {
    const brief = await ag.publish("storyboard.pdf", pdfFile({ packed: true, link: [2, 3] }));
    const page = await sdk.read(brief.id, { page: 2, format: "pdf" });
    assert.deepEqual(labelsIn(bytes(page)), ["PAGE-2"]);
    const question = "镜头 2 要留多少空白？\r\n";
    const review = await sdk.publish("review.log", Buffer.from("Notes\r\n" + question + "End"));
    const lines = await claude.read(review.id, { firstLine: 2, lastLine: 2 });
    assert.deepEqual(lines.parts, [{ type: "text", text: question }]);
    const answer = "顶部留出 10%。";
    const reply = await claude.publish("review.log", Buffer.from(question + answer), review.asset);
    assert.deepEqual((await codex.read(reply.id, { firstLine: 2 })).parts, [{ type: "text", text: answer }]);
    assert.deepEqual((await ag.read(review.id, { firstLine: 2, lastLine: 2 })).parts, lines.parts);
  });

  await t.test("same-name WAV edits keep both takes and an exact restricted interval", async () => {
    const pcm = Buffer.alloc(second, 0x12), next = Buffer.alloc(second, 0x34);
    const first = await codex.publish("mix.wav", Buffer.concat([header(second), pcm]));
    const last = await ag.publish("mix.wav", Buffer.concat([header(second), next]), first.asset);
    assert.equal(last.version, first.version + 1);
    const limit = { start: 0.25, end: 0.5 };
    owner.manage({ op: "share", id: first.id, sharing: { hosts: ["claude"], limit } });
    assert.deepEqual(bytes(await claude.read(first.id)).subarray(44), pcm.subarray(4000, 8000));
    await assert.rejects(claude.read(first.id, { ...limit, end: 0.501 }), { code: "access" });
    await assert.rejects(sdk.read(first.id, limit), { code: "access" });
    assert.deepEqual(bytes(await sdk.read(last.id, limit)).subarray(44), next.subarray(4000, 8000));
  });

  await t.test("two MP4 edits at one pathname retain the right picture and soundtrack", {
    skip: process.env.CAM_TEST_VIDEO !== "1",
  }, async () => {
    const { silent, multi } = videoEdges();
    const first = await claude.publish("opening.mp4", silent);
    const next = await sdk.publish("opening.mp4", multi, first.asset);
    assert.equal(next.version, first.version + 1);
    const request = { start: 0.5, end: 1.1, frames: 6 };
    const picture = await codex.read(first.id, request);
    assert.deepEqual(picture.parts.map(p => p.type), Array(6).fill("image"));
    const cut = await ag.read(next.id, { ...request, track: 2 });
    assert.deepEqual(cut.parts.slice(0, 6), picture.parts);
    assert.equal(cut.parts.at(-1)?.type, "audio");
    verifySync(picture.parts.map((_, i) => ({ time: (5 + i) / 10, data: bytes(cut, i) })),
      bytes(cut, -1), { flash: 0.9, knock: 0.4 });
  });

  await t.test("a streamed recording over 64 MiB and the selection history survive a full restart", async () => {
    const tail = Buffer.alloc(second);
    for (let i = 0; i < tail.length; i++) tail[i] = i % 251;
    async function* recording() {
      yield header(4200 * second);
      const silence = Buffer.alloc(second * 60);
      for (let i = 0; i < 69; i++) yield silence;
      yield silence.subarray(0, 59 * second);
      yield tail;
    }
    const recordingVersion = await owner.upload("session.wav", recording());
    const { id } = recordingVersion;
    assert.equal(recordingVersion.bytes, 44 + 4200 * second);
    assert.ok(recordingVersion.bytes > 64 * 1024 ** 2);
    const limit = { start: 4199.25, end: 4199.5 };
    owner.manage({ op: "share", id, sharing: { hosts: ["antigravity", "codex"], limit } });
    const choice = ag.decide({ slot: "outro", id, base: 0 });
    const before = owner.state();
    close();
    const reopened = open(), who = { ...codex.who(), session: randomUUID() };
    assert.deepEqual(reopened.state().history, before.history);
    for (const { client, image, id } of covers) {
      const resumed = { ...client.who(), session: randomUUID() };
      assert.deepEqual(bytes(await reopened.read(resumed, id)), image);
    }
    assert.deepEqual(reopened.list(who).decisions.find(d => d.slot === "outro"), choice);
    const clip = await reopened.read(who, id, limit);
    assert.deepEqual(bytes(clip), Buffer.concat([header(4000), tail.subarray(4000, 8000)]));
    await assert.rejects(reopened.read(claude.who(), id, limit), { code: "access" });
  });
});
