import assert from "node:assert/strict";
import test from "node:test";
import { WsTurn } from "../../plugin/src/adapters/codex/ws.ts";
import { feedbackScenes } from "./eval-v20-feedback-scenes.ts";
import { returnScenes } from "./eval-v20-return-scenes.ts";
import { feedbackWire, profiles, provider } from "./eval-v20-feedback-wire.ts";
import { switchWire } from "./eval-v20-switch-wire.ts";

const job = (name: string) => feedbackScenes.find(s => s.name === name)!;
const sample = { step: 2, turn: "follow2", label: "follow2", input: 12500, shared: 9600, pauseMs: 17_000 };

test("the provider respects the shared prefix and inactivity only applies at a user pause", () => {
  for (const profile of profiles) assert.equal(provider(profile, { ...sample, shared: 0 }).cached, 0);
  assert.equal(provider("hot", sample).cached, 9600);
  assert.equal(provider("cold", sample).cached, 0);
  assert.equal(provider("ttl2", { ...sample, pauseMs: 119_999 }).cached, 9600);
  assert.equal(provider("ttl2", { ...sample, pauseMs: 120_000 }).cached, 0);
  assert.equal(provider("ttl2", { ...sample, label: "recall", pauseMs: 0 }).cached, 9600);
  for (const profile of ["missing", "intermittent"] as const) {
    assert.deepEqual(provider(profile, sample), { cached: 9600, report: false });
    assert.deepEqual(provider(profile, { ...sample, pauseMs: 420_000 }), { cached: 0, report: false });
  }
});

test("the harness rejects a synthetic receipt claiming tokens outside the accepted common prefix", async () => {
  await assert.rejects(switchWire(job("paper-size"), { feedback: p => ({ cached: p.shared + 1, report: true }) }),
    assert.AssertionError);
});

test("WS emits the billed usage only on reported completions, including a real zero", async t => {
  const usage: unknown[] = [];
  const observe = WsTurn.prototype.observe;
  t.mock.method(WsTurn.prototype, "observe", function(this: WsTurn, bytes: Buffer) {
    usage.push(JSON.parse(bytes.toString()).response.usage);
    return observe.call(this, bytes);
  });
  const { cam } = await feedbackWire(job("rubric-review"), { profile: "intermittent" });
  assert.deepEqual(usage, cam.rows.map(row => row.usage ?
    { input_tokens: row.input, input_tokens_details: { cached_tokens: row.cached } } : undefined));
  assert(cam.rows.some(r => r.usage && r.shared && !r.cached));
  assert(cam.rows.some(r => !r.usage && r.cached > 0));
  assert.equal(cam.total.reported, usage.filter(Boolean).length);
});

test("the first changed receipt cannot influence the frame that earned it", async () => {
  const scene = job("bike-return");
  const steady = await feedbackWire(scene, { profile: "hot" });
  const changed = await feedbackWire(scene, { profile: "hot-cold" });
  const first = steady.cam.rows.findIndex(r => r.label === "follow3");
  assert(first > 0);
  assert.deepEqual(changed.cam.rows.slice(0, first), steady.cam.rows.slice(0, first));
  const { cached, cost, ...frame } = changed.cam.rows[first];
  const { cached: hit, cost: reused, ...before } = steady.cam.rows[first];
  assert.deepEqual(frame, before);
  assert.equal(cached, 0);
  assert(hit > 0);
  assert.equal(cost - reused, hit * 19);
  assert.equal(steady.cam.total.hot, steady.cam.total.cost);
  assert(changed.cam.rows.slice(first).every(r => !r.cached));
  assert.deepEqual(changed.cam.rows.at(-1)!.images, []);
});

test("a model switch starts a new prefix and the following turn can reuse it", async () => {
  const scene = job("board-record");
  const a = await feedbackWire(scene, { profile: "cold-hot" });
  const b = await feedbackWire(scene, { profile: "model" });
  for (const side of ["native", "cam"] as const) {
    const before = a[side].rows, after = b[side].rows;
    const first = after.findIndex(r => r.label === "follow3");
    assert.deepEqual(before.slice(0, first), after.slice(0, first));
    assert(before.slice(0, first).every(r => r.cached === 0));
    assert(before[first].shared > 0 && before[first].cached === before[first].shared);
    assert.equal(after[first].firstChange, "header");
    assert.equal(after[first].shared, 0);
    assert.equal(after[first].cached, 0);
    assert(after[first + 1].cached > 0);
  }
});

test("missing HTTP usage keeps actual billing and retrieval charges independent of visible feedback", async () => {
  const scene = job("agility-finals");
  const ttl = await feedbackWire(scene, { http: true, profile: "ttl2" });
  const silent = await feedbackWire(scene, { http: true, profile: "missing" });
  assert.deepEqual(silent.native.rows.map(r => ({ ...r, usage: true })), ttl.native.rows);
  for (const arm of [silent.cam, silent.native]) {
    assert.equal(arm.checked, 2);
    assert.equal(arm.total.reported, 0);
    const turns = new Map<string, number>();
    for (const row of arm.rows) {
      assert(row.full && !row.usage);
      assert.equal(row.cached, (row.pauseMs ?? 0) < 120_000 ? row.shared : 0);
      assert.equal(row.cost, 20 * row.input - 19 * row.cached + 100 * row.output);
      turns.set(row.turn, (turns.get(row.turn) ?? 0) + row.cost);
    }
    assert.equal(arm.total.recalls, arm.rows.filter(r => r.label === "recall").length);
    assert.equal(arm.total.cost, [...turns.values()].reduce((n, value) => n + value, 0));
    assert.equal(arm.total.peak, Math.max(...turns.values()));
    assert(arm.total.hot < arm.total.cost! && arm.total.cost! < arm.total.allCold!);
  }
});

test("a continuously cold run preserves pins and verifies every visual comparison", async () => {
  const { cam, native } = await feedbackWire(job("glaze-trials"), { profile: "cold" });
  for (const arm of [cam, native]) {
    assert.equal(arm.checked, 4);
    assert.equal(arm.total.cached, 0);
    assert.equal(arm.total.cost, arm.total.allCold);
    assert.equal(arm.total.reported, arm.total.requests);
    assert(arm.rows.filter(r => r.turn !== "work").every(r => r.images.includes("s2")));
  }
});

test("cold in-turn replays cannot force an extra fetch immediately after changing to writing", async () => {
  const scene=returnScenes.find(s=>s.name==="bike-share-docks")!;
  for(const http of [false,true]) {
    const baseline=await feedbackWire(scene,{http,profile:"missing"});
    const {cam}=await feedbackWire(scene,{http,profile:"cold"});
    assert.equal(cam.checked,3);
    assert.deepEqual(cam.rows.find(r=>r.label==="follow1")!.images,baseline.cam.rows.find(r=>r.label==="follow1")!.images);
    assert.deepEqual(cam.rows.filter(r=>r.turn==="follow2").map(r=>r.images),[[],["fetch2"]]);
    assert.equal(cam.total.recalls,baseline.cam.total.recalls);
  }
});

test("partial and fluctuating reads stay bounded by the actual common prefix",()=>{
  const prompt={...sample,shared:1000};
  assert.equal(provider("mixed",prompt).cached,910);
  assert.equal(provider("mixed",{...prompt,turn:"follow3"}).cached,120);
  assert.equal(provider("jitter",prompt).cached,500);
  assert.equal(provider("ttl5",{...prompt,pauseMs:300000}).cached,0);
});
