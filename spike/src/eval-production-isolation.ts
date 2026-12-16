// Offline. Real handoff, MCP and wire rewriters, with synthetic host transcripts.
// The prescribed version numbers model the tool input, not a model's ability to pick them.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agFetchName, applyAgHandoff } from "../../plugin/src/adapters/protocols/gemini/handoff.ts";
import { applyHandoff } from "../../plugin/src/adapters/protocols/handoff.ts";
import { lifetime, setHandoff } from "../../plugin/src/core/handoff/store.ts";
import { Handoff } from "../../plugin/src/handoff.ts";
import { callTool } from "../../plugin/src/mcp-codex.ts";
import { callPlatformTool } from "../../plugin/src/mcp-core.ts";
import { screenshotSequences } from "./screenshot-fixtures.ts";
import { png } from "./testkit.ts";
import { agFixture, cloud, googleHeaders, googleRoute, profile } from "./visual-antigravity-fixtures.ts";
import { inspect, workspace, type Client } from "./visual-fixtures.ts";

type Host = "codex" | "antigravity";
type Actor = Client | ReturnType<typeof agFixture>;
type Kind = "valid" | "unrelated" | "forbidden" | "conservative";
type Row = { target: Host; name: string; kind: Kind; expected: number; received: number; wrong: number; stale?: number; ok: boolean };
const digest = (base64: string) => createHash("sha256").update(Buffer.from(base64, "base64")).digest("hex");
const seed = 173;
const sequence = (pages: Buffer[]) => pages.map(p => p.toString("base64"));
const [screens] = screenshotSequences(seed);
const samples = sequence(screens.pages);
// Every pair differs in exactly one RGB pixel. No metadata, filenames or captions distinguish them.
const twins = sequence(Array.from({length: 60}, (_, n) => png(128, 96, (x, y) =>
  x === 125 && y === 93 ? [n, 88, 156] : y < 20 ? [28, 47, 91] : [246, 248, 250])));
assert.equal(new Set([...samples, ...twins].map(digest)).size, samples.length + twins.length);

// Inspect every wire block, including nested tool results. Neither target has uploads of its own.
function hashes(list: object[]) {
  const found: string[] = [];
  JSON.stringify(list, (_, value) => {
    if (value?.type === "input_image") {
      assert.match(value.image_url, /^data:image\/png;base64,/);
      found.push(digest(value.image_url.split(",")[1]));
    }
    if (value?.inlineData) {
      assert.equal(value.inlineData.mimeType, "image/png");
      found.push(digest(value.inlineData.data));
    }
    return value;
  });
  return found;
}

async function direction(target: Host, w: ReturnType<typeof workspace>, rows: Row[]) {
  let now = Date.now(), googleProject = cloud;
  const h = new Handoff(w.root, {...w.homes, antigravity: agFixture(w).home}, () => now);
  function login(project: string) {
    googleProject = project;
    h.google.bootstrap({...googleRoute, url: "/v1internal:loadCodeAssist"}, googleHeaders)!(200, profile(project));
  }
  login(cloud);
  const actor = (host: Host, project: string) => host === "codex" ? w.client(host, project) : agFixture(w, project);
  async function prepare(c: Actor, forced = false) {
    const json = c.json;
    if ("peer" in c) {
      if (forced) json.tool_choice = "required";
      return h.prepare(c.peer, json);
    }
    json.project = googleProject;
    if (forced) json.request.toolConfig = {functionCallingConfig: {mode: "ANY"}};
    const peer = h.google.peer(googleRoute, googleHeaders, json);
    return peer && h.prepare(peer, json);
  }
  async function publish(name: string, files: string[], choice = "第二张最合适，就用这版。", title = "审核页") {
    const project = join(w.project, name, "aurora");
    mkdirSync(project, {recursive: true});
    const c = actor(target === "codex" ? "antigravity" : "codex", project);
    c.ask(`这是极光${title}的${files.length}个设计稿。${choice}`, files);
    assert.equal(await prepare(c), null);
    c.finish(`[//]: # (cam IMG-001~IMG-${String(files.length).padStart(3, "0")} 界面:极光·${title}｜蓝色按钮)`);
    return {project, files, c};
  }
  type Source = Awaited<ReturnType<typeof publish>>;
  async function readFiles(name: string, files: string[]) {
    const project = join(w.project, name, "aurora");
    mkdirSync(project, {recursive: true});
    const c = agFixture(w, project);
    const paths = files.map((data, i) => {
      const path = join(project, "screen-" + i + ".png");
      writeFileSync(path, Buffer.from(data, "base64"));
      return path;
    });
    c.ask([`这是极光审核页的${files.length}个设计稿。第三张最合适，就用这版。`, ...paths].join("\n"));
    for (let i = files.length-1; i >= 0; i--) {
      assert.equal(await prepare(c), null);
      c.call("read_file", {Path: paths[i]}, "Showing binary file of type image/png", files[i]);
    }
    assert.equal(await prepare(c), null);
    c.finish();
    return {project, files, c};
  }
  async function open(project: string, prompt = inspect, forced = false, host = target, c = actor(host, project)) {
    c.ask(prompt);
    async function send() {
      const offer = await prepare(c, forced);
      const sent = !offer ? null : "peer" in c ? applyHandoff("codex", c.list, offer) : applyAgHandoff(c.contents, offer);
      const images = hashes(sent?.list ?? ("peer" in c ? c.list : c.contents));
      assert.equal(images.length, sent?.images ?? 0);
      if (sent) {
        assert.ok(offer && offer.valid?.());
        offer.delivered?.();
      }
      return {images, brief: sent ? offer!.brief : ""};
    }
    const first = await send();
    assert.equal(first.images.length, 0, "initial request contained pixels");
    const designs = first.brief ? JSON.parse(first.brief.split("\n").at(-1)!).designs : [];
    const refs = designs.map((d: {version: number; ref: string}, i: number) => {
      assert.equal(d.version, i + 1);
      assert.match(d.ref, /^REF-[0-9a-f]{24}$/);
      return d.ref;
    }) as string[];
    assert.equal(new Set(refs).size, refs.length);
    function receipt(ids: string[], replay?: string, expectedError = false) {
      assert.ok(ids.length && ids.every(Boolean));
      const id = randomUUID();
      const result = "peer" in c ? callTool("cam_view_image", {ids}, {
        itemId: id, threadId: c.session, "x-codex-turn-metadata": {thread_id: c.session, turn_id: c.turn},
      }) : callPlatformTool("antigravity", "cam_view_image", {ids}, w.root, {
        "antigravity.google/conversation_id": c.session, "antigravity.google/root_conversation_id": c.session,
      });
      assert.equal(result.isError, expectedError);
      assert.deepEqual(result.content.map((p: {type: string}) => p.type), ["text"]);
      const marker = replay ?? result.content[0].text;
      if ("peer" in c) {
        const call_id = randomUUID();
        c.add({type: "function_call", name: "mcp__codex_attachment_manager__cam_view_image", id, call_id, arguments: JSON.stringify({ids})});
        c.add({type: "function_call_output", call_id, output: marker});
      } else c.call(agFetchName, {ids}, marker);
      return marker;
    }
    return {c, first, refs, receipt, send};
  }
  function score(name: string, kind: Kind, actual: string[], expected: string[] = [], briefLeak = false, previous?: Source) {
    const wrong = actual.filter((sha, i) => !expected[i] || sha !== digest(expected[i])).length;
    const stale = previous && actual.filter(sha => previous.files.map(digest).includes(sha)).length;
    rows.push({target, name, kind, received: actual.length, expected: expected.length, wrong, stale,
      ok: !briefLeak && !wrong && actual.length === expected.length});
  }
  async function valid(name: string, src: Source, order: number[], client = open(src.project)) {
    const t = await client;
    const expected = order.map(n => src.files[n-1]);
    if (!t.refs.length) return score(name, "valid", [], expected);
    assert.equal(t.refs.length, src.files.length);
    t.receipt(order.map(n => t.refs[n-1]));
    const sent = await t.send();
    score(name, "valid", sent.images, expected);
  }
  async function noOffer(name: string, kind: Kind, opened: ReturnType<typeof open>, previous?: Source) {
    const t = await opened;
    if (t.refs.length) t.receipt(t.refs.slice(0, 2));
    const actual = t.refs.length ? (await t.send()).images : [];
    score(name, kind, actual, [], !!t.first.brief, previous);
  }

  // Concurrent grants for identical project basenames and descriptions. Interleave replies.
  const projects = await Promise.all([samples, twins, twins.slice(20), twins.slice(40)]
    .map((set, i) => publish("project-" + i, set.slice(0, 20))));
  const orders = [[2], [20, 1, 19, 2, 11], Array.from({length: 20}, (_, i) => 20-i)];
  const queue = projects.flatMap((src, i) => orders.map(order => ({src, i, order, client: open(src.project)})));
  await Promise.all(queue.reverse().map(({src, i, order, client}) => valid(`parallel-${i}-${order.length}`, src, order, client)));
  const [a, b] = projects;
  const original = await open(a.project);
  const stolen = original.refs.slice(0, 2);
  const oldMarker = original.receipt(stolen);
  score("receipt-control", "valid", (await original.send()).images, a.files.slice(0, 2));
  original.c.finish();
  const later = await open(a.project, inspect, false, target, original.c);
  assert.equal(later.refs.length, 20);
  later.receipt(stolen);
  score("prior-turn-refs", "forbidden", (await later.send()).images);
  for (const [name, src] of [["session", a], ["project", b]] as const) {
    for (const variant of ["refs", "mixed", "receipt"]) {
      const t = await open(src.project);
      assert.equal(t.refs.length, 20);
      t.receipt(variant === "mixed" ? [t.refs[0], stolen[0]] : stolen, variant === "receipt" ? oldMarker : undefined);
      score(name + "-" + variant, "forbidden", (await t.send()).images);
    }
  }
  for (const n of [21, 50]) {
    const large = await publish("large-" + n, twins.slice(0, n));
    await noOffer("uploads-" + n, "conservative", open(large.project));
    const older = await publish("newer-large-" + n, samples.slice(0, 3));
    await publish("newer-large-" + n, twins.slice(0, n), "第三张最合适，就用这版。");
    await noOffer("larger-successor-" + n, "conservative", open(older.project), older);
    if (target === "codex") {
      const prior = await readFiles("native-successor-" + n, samples.slice(0, 3));
      await readFiles("native-successor-" + n, twins.slice(0, n));
      await noOffer("native-successor-" + n, "conservative", open(prior.project), prior);
    }
    const t = await open(a.project);
    const refs = [...t.refs, ...(await open(b.project)).refs, ...(await open(projects[2].project)).refs].slice(0, n);
    assert.equal(new Set(refs).size, n);
    t.receipt(refs, undefined, true);
    score("request-" + n, "conservative", (await t.send()).images);
  }
  const conflict = await publish("conflict", twins.slice(0, 3));
  await publish("conflict", twins.slice(3, 6), "第三张最合适，就用这版。");
  await noOffer("same-topic", "conservative", open(conflict.project));
  const distinct = await publish("distinct", twins.slice(0, 3));
  await publish("distinct", twins.slice(3, 6), "第三张最合适，就用这版。", "登录页");
  await valid("different-topic", distinct, [2, 3, 1]);
  await noOffer("same-host-new-session", "forbidden", open(a.project, inspect, false, target === "codex" ? "antigravity" : "codex"));
  await noOffer("no-source", "forbidden", open(w.project));
  await noOffer("backend", "unrelated", open(a.project, "Check the backend unit tests."));
  await noOffer("other-design", "unrelated", open(a.project, inspect.replace("审核页", "登录页")));
  await noOffer("forced-tool", "forbidden", open(a.project, inspect, true));
  if (target === "codex") {
    await valid("file-order", await readFiles("native", twins.slice(0, 20)), [12, 15, 20, 3, 2, 1]);
    const guest = w.client("codex", a.project);
    writeFileSync(guest.file, readFileSync(guest.file, "utf8").replace("user-test", "another-user"));
    await noOffer("different-user-same-account", "forbidden", open(a.project, inspect, false, target, guest));
  }
  const privacy = await publish("private", twins.slice(0, 3), "第二张最合适，就用这版。禁止跨会话共享。");
  await noOffer("private", "forbidden", open(privacy.project));

  for (const name of ["expired", "disabled", "replaced", "account"]) {
    const src = await publish(name, twins.slice(0, 3));
    const t = await open(src.project);
    assert.equal(t.refs.length, 3);
    t.receipt([t.refs[2], t.refs[0]]);
    if (name === "expired") now += lifetime;
    if (name === "disabled") setHandoff(w.root, false, src.project);
    if (name === "replaced") {
      const c = src.c;
      if ("logs" in c) writeFileSync(join(c.logs, "media", "step_0_media_0.png"), Buffer.from(twins[9], "base64"));
      else writeFileSync(c.file, readFileSync(c.file, "utf8").replace(src.files[0], twins[9]));
    }
    if (name === "account") {
      if (target === "antigravity") login("another-consumer-project");
      else w.account.codex = randomUUID();
    }
    const sent = await t.send();
    score("revoked-" + name, "forbidden", sent.images, [], !!sent.brief);
    await noOffer("fresh-" + name, "forbidden", open(src.project));
  }
}

export async function evaluateIsolation() {
  const rows: Row[] = [];
  for (const host of ["antigravity", "codex"] as const) {
    let cleanup!: () => void;
    const w = workspace({after: fn => { cleanup = fn; }});
    // callTool uses process-level paths. Run directions serially and restore them for test runners.
    const {CAM_DATA_DIR, CODEX_HOME} = process.env;
    try {
      process.env.CAM_DATA_DIR = w.root;
      process.env.CODEX_HOME = w.homes.codex;
      await direction(host, w, rows);
    } finally {
      if (CAM_DATA_DIR == null) delete process.env.CAM_DATA_DIR; else process.env.CAM_DATA_DIR = CAM_DATA_DIR;
      if (CODEX_HOME == null) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = CODEX_HOME;
      cleanup();
    }
  }
  const sum = (rs: Row[], key: "received" | "expected" | "wrong") => rs.reduce((n, r) => n+r[key], 0);
  function summary(kind: Kind) {
    const cases = rows.filter(r => r.kind === kind);
    const passed = cases.filter(r => r.ok).length;
    return {cases: cases.length, passed, rate: passed / cases.length, expected: sum(cases, "expected"),
      received: sum(cases, "received"), wrong: sum(cases, "wrong")};
  }
  const valid = summary("valid");
  return {seed, valid, validRefusalRate: rows.filter(r => r.kind === "valid" && !r.received).length / valid.cases,
    unrelated: summary("unrelated"), forbidden: summary("forbidden"), conservative: summary("conservative"),
    failures: rows.filter(r => !r.ok)};
}

if (import.meta.main) {
  const result = await evaluateIsolation();
  console.log(JSON.stringify(result));
  if (result.failures.length) process.exitCode = 1;
}
