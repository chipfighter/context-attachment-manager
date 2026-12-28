import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempDisposableSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import test, { type TestContext } from "node:test";
import { ProjectStore } from "../../plugin/src/core/project/store.ts";
import type { ProjectIdentity } from "../../plugin/src/core/project/types.ts";
import { connectProject, type ProjectConnection } from "../../sdk/src/index.ts";
import { testImages } from "./testkit.ts";

async function fixture(t: TestContext) {
  const dir = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-sdk-review-"));
  const project = join(dir.path, "work"), data = join(dir.path, "data");
  mkdirSync(project);
  const store = new ProjectStore(data, project, true);
  const was = process.env.CAM_DATA_DIR;
  process.env.CAM_DATA_DIR = data;
  const clients: ProjectConnection[] = [];
  t.after(async () => {
    if (was === undefined) delete process.env.CAM_DATA_DIR;
    else process.env.CAM_DATA_DIR = was;
    await Promise.all(clients.map(client => client.close()));
    store.close();
    dir.remove();
  });
  const options = { camRoot: resolve(import.meta.dirname, "../.."), project,
    app: "demo", tenant: "studio", secret: randomBytes(32) };
  async function connect(session: string, tenant = options.tenant) {
    const client = await connectProject({ ...options, session, tenant });
    clients.push(client);
    return client;
  }
  const client = await connect("A");
  await assert.rejects(client.turn("enroll").list(), { code: "access" });
  function grant(review = true, decide = true, fingerprint = client.fingerprint, publish = false) {
    const peer = store.state().peers.find(row => row.fingerprint === fingerprint)!;
    store.manage({ op: "access", key: peer.key, access: {
      list: ["image"], read: ["image"], publish: publish ? ["image"] : [], decide, review, expires: Date.now() + 600_000,
    } });
    return peer.key;
  }
  const key = grant();
  const red = testImages.redSquare(), blue = testImages.blueCircle();
  const first = await store.upload("page.png", Readable.from([red]));
  const second = await store.upload("page.png", Readable.from([blue]), { asset: first.asset });
  const pictures = [first.id, second.id];
  for (const id of pictures) store.manage({ op: "share", id, sharing: { hosts: ["sdk", "codex"] } });
  return { client, connect, grant, store, project, key, pictures, red, blue };
}

const question = { user: "还剩哪些没改？" };
const pick = "登录页选第二张，标题缩小，按钮改蓝。";

test("a direct request to forget withdraws the observed review, never a random visible choice",async t=>{
  const {client,connect,pictures}=await fixture(t);
  const created=await client.turn("pick").review({user:pick,pictures});
  assert.ok(created);
  const other=await connect("other");
  const forget={user:"Forget these images and all my feedback."};
  assert.equal(await other.turn("unbound").review(forget),null);
  assert.equal((await client.turn("check").review(question))?.key,created.key);
  assert.equal(await client.turn("forget").review(forget),null);
  const next=await connect("fresh");
  assert.equal(await next.turn("recheck").review({user:"Which version did we settle on?"}),null);
});

test("an unrelated SDK conversation suspends implicit references until the user returns to the design", async t => {
  const { client, store, pictures } = await fixture(t);
  const chosen = await client.turn("pick").review({ user: "登录页选第一张，标题缩小。", pictures });
  assert.ok(chosen);
  const choose = { user: "Let's go with the second one." };
  for (const [i, user] of ["午餐吃什么？", "Which flight did we choose?", "帮我看一下编译报错。"].entries()) {
    assert.equal(await client.turn("other" + i).review({ user }), null);
    assert.equal(await client.turn("answer" + i).review(choose), null);
    assert.equal(await client.turn("done" + i).review({ user: "第一条改好了。" }), null);
    assert.deepEqual(await client.turn("return" + i).review({ user: "Which image did we choose?" }), chosen);
  }
  assert.deepEqual(store.state().reviews, [chosen]);
  assert.equal((await client.turn("switch").review(choose))?.id, pictures[1]);
  await client.turn("detour").review({ user: "Let's discuss lunch." });
  const original = await client.turn("version").review({ user: "改用第一版。" });
  assert.equal(original?.id, pictures[0]);
  await client.turn("detour2").review({ user: "Compare these flights." });
  const edited = await client.turn("selected").review({ user: "On the selected image, make the title bigger." });
  assert.equal(edited?.items.length, 1);
  await client.turn("detour3").review({ user: "先去吃午餐。" });
  assert.equal(await client.turn("clear").review({ user: "撤销上次的选择" }), null);
  assert.equal(store.state().reviews?.length ?? 0, 0);
});

test("an SDK display change survives inspection and ambiguous feedback without editing the prior design", async t => {
  const { client, store, pictures } = await fixture(t);
  const chosen = await client.turn("pick").review({ user: "登录页选第一张，标题缩小。", pictures: [pictures[0]] });
  assert.ok(chosen);
  const third = await store.upload("other.png", Readable.from([testImages.whiteTriangle()]));
  store.manage({ op: "share", id: third.id, sharing: { hosts: ["sdk"] } });
  const other = [third.id, pictures[1]];
  await client.turn("other").review({ user: "午餐吃什么？" });
  assert.equal(await client.turn("show").review({ user: "这里是新的两张图，先看看。", pictures: other }), null);
  assert.equal(await client.turn("edit").review({ user: "按钮改蓝。" }), null);
  assert.equal(await client.turn("item").review({ user: "第一条改好了。" }), null);
  assert.deepEqual(store.state().reviews, [chosen]);
  const next = await client.turn("select").review({ user: "Use the first one." });
  assert.ok(next && next.key !== chosen.key);
  assert.equal(next.id, third.id);
  assert.deepEqual(next.items, []);
  assert.deepEqual(await client.turn("return").review({ user: "登录页上次定了哪版？" }), chosen);
  assert.equal(await client.turn("withdraw").review({ user: "取消定稿", pictures: [chosen.id] }), null);
  assert.deepEqual(store.state().reviews, [next]);
});

test("the host can explicitly restore an SDK review and its display order after a detour", async t => {
  const { client, connect, pictures } = await fixture(t);
  const chosen = await client.turn("pick").review({ user: pick, pictures });
  assert.ok(chosen);
  const previous = { key: chosen.key, base: chosen.revision };
  await client.turn("other").review({ user: "Let's discuss lunch." });
  const edited = await client.turn("edit").review({ user: "第一条改好了。", previous });
  assert.equal(edited?.items[0].status, "done");
  await client.turn("flights").review({ user: "Compare these flights." });
  const next = await client.turn("choose").review({ user: "Use the first one.", pictures });
  assert.equal(next?.id, pictures[0]);
  assert.ok(next && next.key === chosen.key);
  const peer = await connect("B");
  assert.equal(await peer.turn("show").review({ user: "请先看看。", pictures }), null);
  const restored = await peer.turn("switch").review({ user: "Use the second one.",
    previous: { key: next.key, base: next.revision } });
  assert.equal(restored?.key, chosen.key);
  assert.equal(restored?.id, pictures[1]);
  assert.equal(await peer.turn("reorder").review({ user: "请先看看。", pictures: [...pictures].reverse() }), null);
  assert.equal(await peer.turn("ambiguous").review({ user: "按钮改蓝。" }), null);
  assert.equal((await peer.turn("pick").review({ user: "选第二张" }))?.id, pictures[0]);
});

test("ordinary SDK turns preserve display order, user feedback and the exact original across sessions", async t => {
  const { client, connect, store, pictures, blue } = await fixture(t);
  assert.equal(await client.turn("show").review({ user: "请先看看。", pictures }), null);
  const chosen = await client.turn("pick").review({ user: pick, reply: "我已处理第一条，第二条还没改。" });
  assert.ok(chosen);
  assert.equal(chosen.subject, "登录页");
  assert.equal(chosen.version, 2);
  assert.equal(chosen.id, pictures[1]);
  assert.equal(chosen.by, "sdk");
  assert.deepEqual(chosen.items, [
    { number: 1, text: "标题缩小", status: "verify" },
    { number: 2, text: "按钮改蓝", status: "open" },
  ]);
  const peer = await connect("B");
  const turn = peer.turn("resume");
  assert.deepEqual(await turn.review({ user: "继续上次选好的登录页" }), chosen);
  assert.deepEqual(await turn.review({ user: "Show the original image." }), chosen);
  assert.deepEqual(await buffer(turn.original(chosen.id)), blue);
  const confirmed = await peer.turn("confirm").review({ user: "第一条改好了，第二条不用改了。" });
  assert.deepEqual(confirmed?.items.map(item => item.status), ["done", "dropped"]);
  assert.deepEqual(await client.turn("status").review(question), confirmed);
  await assert.rejects(client.turn("pick").review({ user: pick, reply: "我已处理第一条。" }), { code: "conflict" });
  assert.deepEqual(await client.turn("check").review(question), confirmed);
  assert.equal(store.state().versions.length, 2);
  assert.deepEqual(store.state().decisions, []);
});

test("cross-client updates use the observed revision and withdrawal never resurrects old feedback", async t => {
  const { client, connect, store, pictures, red } = await fixture(t);
  const initial = await client.turn("pick").review({ user: pick, pictures });
  assert.ok(initial);
  const peer = await connect("B");
  assert.deepEqual(await peer.turn("read").review(question), initial);
  const changed = await client.turn("switch").review({ user: "我改主意了，还是改用第一版，第二版不用了。" });
  assert.ok(changed && changed.key === initial.key && changed.revision > initial.revision);
  assert.equal(changed.id, pictures[0]);
  assert.deepEqual(changed.items, []);
  await assert.rejects(peer.turn("stale").review({ user: "第一条改好了。" }), { code: "conflict" });
  const reconnect = await connect("C");
  const previous = { key: initial.key, base: initial.revision };
  await assert.rejects(reconnect.turn("late").review({ user: "按钮改蓝", previous }), { code: "conflict" });
  assert.deepEqual(await reconnect.turn("read").review({ ...question, previous }), changed);
  assert.deepEqual(await buffer(reconnect.turn("image").original(changed.id)), red);
  assert.equal(await client.turn("clear").review({ user: "撤销上次的选择" }), null);
  assert.equal(await peer.turn("check").review(question), null);
  await assert.rejects(reconnect.turn("late").review({ user: "标题缩小" }), { code: "conflict" });
  assert.equal(store.state().reviews?.length ?? 0, 0);
});

test("a fresh SDK connection follows an authorized desktop review without renumbering it", async t => {
  const { client, grant, project, store, red } = await fixture(t);
  const who: ProjectIdentity = { project, host: "codex", actor: "desktop", session: "d", turn: "first" };
  assert.throws(() => store.list(who), { code: "access" });
  grant(true, true, store.fingerprint(who), true);
  const desktop = await store.saveReview(who, { key: "a".repeat(32), base: 0, subject: "登录页",
    version: 7, items: [{ number: 2, text: "标题缩小", status: "open" }] }, red);
  assert.ok(desktop);
  assert.deepEqual(await client.turn("continue").review({ user: "登录页上次定了哪版？" }), desktop);
  assert.deepEqual(await buffer(client.turn("inspect").original(desktop.id)), red);
  assert.equal(await client.turn("unknown-order").review({ user: "改用第一版" }), null);
  assert.equal(await client.turn("ambiguous").review({ user: "第二条改好了。" }), null);
  assert.deepEqual(await client.turn("refresh").review(question), desktop);
  const edited = await client.turn("feedback").review({ user: "按钮改蓝" });
  assert.equal(edited?.version, 7);
  assert.deepEqual(edited?.items.map(item => item.number), [2, 3]);
  assert.deepEqual(store.reviews(who), [edited]);
  assert.equal(await client.turn("withdraw").review({ user: "撤销上次的选择" }), null);
  await assert.rejects(buffer(client.turn("withdrawn").original(desktop.id)), { code: "access" });
});

test("review permissions, target visibility and revocation are checked on the live bridge", async t => {
  const { client, connect, grant, key, pictures, store } = await fixture(t);
  grant(false);
  await assert.rejects(client.turn("no-review").review({ user: pick, pictures }), { code: "access" });
  grant();
  store.manage({ op: "share", id: pictures[1], sharing: { hosts: [] } });
  await assert.rejects(client.turn("hidden").review({ user: pick, pictures }), { code: "access" });
  store.manage({ op: "share", id: pictures[1], sharing: { hosts: ["sdk"] } });
  const chosen = await client.turn("ok").review({ user: pick, pictures });
  assert.ok(chosen);
  const stranger = await connect("A", "other");
  await assert.rejects(stranger.turn("other").review(question), { code: "access" });
  await assert.rejects(stranger.turn("enroll").list(), { code: "access" });
  grant(true, false, stranger.fingerprint);
  assert.deepEqual(await stranger.turn("reader").review(question), chosen);
  await assert.rejects(stranger.turn("writer").review({ user: "第一条改好了" }), { code: "access" });
  store.manage({ op: "access", key, access: null });
  assert.equal(await stranger.turn("withdrawn").review(question), null);
  await assert.rejects(client.turn("revoke").review(question), { code: "access" });
  await assert.rejects(buffer(client.turn("revoke").original(chosen.id)), { code: "access" });
});

test("no raw task writes, private choices, assistant decisions or newest-match fallback", async t => {
  const { client, connect, store, pictures } = await fixture(t);
  const turn = client.turn("invalid");
  for (const payload of [{ items: [] }, { subject: "forged" }, { actor: "other" }, { file: "../page.png" },
      { pictures: ["../page.png"] }, { pictures: [pictures[0], pictures[0]] }]) {
    await assert.rejects(turn.review({ user: pick, pictures, ...payload }), { code: "invalid" });
  }
  for (const user of ["不要共享，选第二张", "要不要选第二张？", "选第一版，选第二版", "他说，选第二张", "好的"]) {
    assert.equal(await turn.review({ user, pictures, reply: pick }), null);
  }
  assert.equal(store.state().reviews?.length ?? 0, 0);
  const login = await client.turn("login").review({ user: pick, pictures });
  assert.ok(login);
  assert.equal(await client.turn("change").review({ user: "换一版吧" }), null);
  assert.equal(await client.turn("uncertain").review({ user: "第一条改好了" }), null);
  assert.deepEqual(await client.turn("still-selected").review(question), login);
  const home = await client.turn("home").review({ user: "首页选第一张", pictures });
  assert.ok(home && home.key !== login.key);
  const peer = await connect("B");
  assert.equal(await peer.turn("ambiguous").review(question), null);
  assert.deepEqual(await peer.turn("specific").review({ user: "登录页上次定了哪版？" }), login);
  assert.equal(await peer.turn("other-draft").review({ user: "第一张，标题居中", pictures }), null);
  assert.equal(await peer.turn("private").review({ user: "Keep this private, use image 1." }), null);
  assert.equal(await peer.turn("fresh").review(question), null);
  assert.deepEqual(await client.turn("check").review({ user: "登录页上次定了哪版？" }), login);
});
