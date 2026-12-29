// Real HTTP engine and synthetic Google route. The fixture redirects only the upstream TLS handshake to loopback.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs, { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import test, { type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { gzipSync, gunzipSync } from "node:zlib";
import { rewriteAntigravityStream, rewritePlatformRequest } from "../../plugin/src/adapters/protocols/any.ts";
import { antigravityRequestReader } from "../../plugin/src/adapters/protocols/gemini/request-reader.ts";
import { BodyTooLarge } from "../../plugin/src/core/engine/request-body.ts";
import { CORE_FETCH_REF_MARKER, namedRequestSession, referencedImage } from "../../plugin/src/core/request-index.ts";
import { ANTIGRAVITY_GOOGLE_ENDPOINT, registerRoute, routeBaseUrl } from "../../plugin/src/core/routes.ts";
import { fetchedLabel } from "../../plugin/src/core/words.ts";
import { engineHealth } from "../../plugin/src/engine.ts";
import { engineTestPort } from "./proxy-test-ports.ts";
import { png } from "./testkit.ts";

const MiB = 1024 ** 2;
type Options = { gzip?: boolean; status?: number; endpoint?: string };

async function fixture(t: TestContext, args = "") {
  const port = await engineTestPort("antigravity");
  const root = mkdtempSync(join(tmpdir(), "cam-ag-stream-"));
  const route = registerRoute({ platform: "antigravity", baseUrl: ANTIGRAVITY_GOOGLE_ENDPOINT }, root);
  const url = routeBaseUrl(port, route.id).replace("localhost", "127.0.0.1");
  let calls = 0;
  let encoding: string | undefined;
  let raw: Buffer;
  const upstream = http.createServer((req, res) => {
    calls++;
    encoding = req.headers["content-encoding"];
    const chunks: Buffer[] = [];
    req.on("data", chunk => chunks.push(chunk));
    req.on("end", () => {
      raw = Buffer.concat(chunks);
      res.end("{}");
    });
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const upstreamPort = (upstream.address() as { port: number }).port;
  const child = spawn(process.execPath, [fileURLToPath(new URL("./proxy-http-fixture.ts", import.meta.url))], {
    env: { ...process.env, CAM_DATA_DIR: root, CODEX_HOME: join(root, "codex"), CAM_LANG: "en", CAM_MAX_BODY_MIB: "8",
      CAM_TEST_ENGINE_ARGS: args, CAM_TEST_PROXY_PORT: String(port), CAM_TEST_UPSTREAM_PORT: String(upstreamPort), NO_PROXY: "*", no_proxy: "*" },
    stdio: ["ignore", "ignore", "pipe"], windowsHide: true,
  });
  let errors = "";
  child.stderr.on("data", chunk => { errors += chunk; });
  const closed = once(child, "close");
  t.after(async () => {
    child.kill();
    upstream.closeAllConnections();
    await Promise.all([closed, new Promise<void>(resolve => upstream.close(() => resolve()))]);
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const deadline = Date.now() + 10000;
  while ((await engineHealth(port, 300))?.pid !== child.pid) {
    assert.ok(child.exitCode === null && Date.now() < deadline, errors || "test engine did not start");
    await sleep(30);
  }
  const send = async (source: string | Buffer, { gzip, status = 200, endpoint = "/v1internal:streamGenerateContent" }: Options = {}) => {
    const before = calls;
    // Keep synthetic uploads on loopback even with NODE_USE_ENV_PROXY=1.
    const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const req = http.request(url + endpoint, {
        agent: false, method: "POST", signal: AbortSignal.timeout(15000),
        headers: { "content-type": "application/json", ...(gzip && { "content-encoding": "gzip" }) },
      }, resolve);
      req.once("error", reject);
      req.end(gzip && typeof source === "string" ? gzipSync(source) : source);
    });
    const reply = await text(response);
    assert.equal(response.statusCode, status, reply);
    if (status !== 200) {
      assert.equal(calls, before, "blocked request reached upstream");
      assert.equal(JSON.parse(reply).error.code, status === 413 ? "cam_body_too_large" : "cam_body_processing_failed");
      return "";
    }
    assert.equal(calls, before + 1);
    assert.equal(encoding, gzip ? "gzip" : undefined);
    return (gzip ? gunzipSync(raw) : raw).toString("utf8");
  };
  return { send, root };
}

const read = { name: "read_file" };
const tools = [{ functionDeclarations: [read] }];
const user = { role: "user", parts: [{ text: 'Review 🐧 "inlineData" and \\path.' }] };
const reply = { role: "model", parts: [{ text: "Done." }] };
const next = { role: "user", parts: [{ text: "Details?" }] };
function pair(file: string, mimeType: string, data?: string) {
  const video = mimeType === "video/mp4";
  const media = { inlineData: { data, mimeType }, ...(video && { videoMetadata: { contentLayers: ["FRAMES"] }, mediaProcessing: "STATIC" }) };
  return [
    { role: "model", parts: [{ functionCall: { ...read, args: { Path: "/fixture/" + file } } }] },
    { role: "user", parts: [{ functionResponse: { ...read, response: { output: data ? "Read." : "File missing." }, parts: data ? [media] : [] } }] },
  ];
}

function mixedRequest(audioBytes = 3_200_000) {
  const image = { inlineData: { mimeType: "image/png", data: Buffer.alloc(100_000, 1).toString("base64") } };
  const audio = pair("old.mp3", "audio/mpeg", Buffer.alloc(audioBytes, 255).toString("base64"));
  const prompt = "<USER_REQUEST>\nDetails?\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nfixture\n</ADDITIONAL_METADATA>";
  const contents = [{ ...user, parts: [...user.parts, image] }, ...audio, reply, { role: "user", parts: [{ text: prompt }] }];
  const declarations = [read, { name: "cam_view_image", description: CORE_FETCH_REF_MARKER }];
  return JSON.stringify({ request: { contents, tools: [{ functionDeclarations: declarations }] } });
}

test("while a previous engine owns the index, Gemini restores only complete, validated streams", async t => {
  const { send, root } = await fixture(t, `--wait-pid ${process.pid}`);
  const plain = JSON.stringify({ contents: [{ role: "user", parts: [{ text: "x".repeat(5 * MiB) }] }] }, null, 2);
  assert.ok(await send(plain, { gzip: true }) === plain);
  const mixed = mixedRequest();
  assert.ok(await send(mixed) === mixed);
  assert.equal(existsSync(join(root, "platforms", "antigravity")), false);
  await send(mixed.slice(0, -1), { status: 400 });
  await send(plain + " ".repeat(3 * MiB), { gzip: true, status: 413 });
});

test("Gemini index failures preserve images and independent read_file omissions without a handoff", t => {
  const root = mkdtempSync(join(tmpdir(), "cam-ag-index-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const key = namedRequestSession("antigravity", "test");
  const file = join(root, "platforms", "antigravity", "sessions", `${key}.json`);
  const rename = fs.renameSync;
  const hook = t.mock.method(fs, "renameSync", (...args: Parameters<typeof rename>) => {
    if (args[1] === file) throw Error("private write failure");
    rename(...args);
  });
  syncBuiltinESMExports();
  t.after(() => { hook.mock.restore(); syncBuiltinESMExports(); });
  const original = Buffer.from(mixedRequest());
  const reader = antigravityRequestReader();
  reader.write(original);
  const parsed = reader.finish();
  const offer = { prompt: "Details?", brief: "Synthetic handoff", take: () => null };
  const build = (limit = original.length, session = "test") => rewriteAntigravityStream(reader, parsed, session, root, "en", limit, offer);
  const control = build(original.length, "writable");
  assert.ok(control.raw.includes(offer.brief));
  assert.equal(control.report.omittedMedia, 1);
  assert.equal(control.report.replaced.length, 1);
  const expected = JSON.parse(original.toString());
  expected.request.contents[2] = JSON.parse(control.raw.toString()).request.contents[2];
  const partial = { format: "gemini", auto: true, images: 1, replaced: [], omittedMedia: 1 };
  const failed = build();
  assert.deepEqual(failed.report, { ...partial, imagesSkipped: "request index could not be saved" });
  assert.deepEqual(JSON.parse(failed.raw.toString()), expected);
  assert.equal(existsSync(file), false);
  writeFileSync(file, "private broken index");
  const damaged = build();
  assert.deepEqual(damaged.report, { ...partial, imagesSkipped: "request index could not be opened" });
  assert.ok(damaged.raw.equals(failed.raw));
  assert.equal(readFileSync(file, "utf8"), "private broken index");
  assert.throws(() => build(damaged.raw.length - 1), BodyTooLarge);
  reader.payloads.clear();
  assert.throws(() => build(), /unresolved inline data/);

  // A smaller, buffered request follows the same policy. A failed reread
  // invalidates the omission, leaving the original compressed bytes intact.
  const small = JSON.parse(mixedRequest(8192));
  const buffered = (body: Buffer) => rewritePlatformRequest("antigravity", "/v1internal:streamGenerateContent",
    body, "gzip", "test", root, "en", undefined, false, offer);
  const result = buffered(gzipSync(JSON.stringify(small)));
  assert.equal(result.report.imagesSkipped, damaged.report.imagesSkipped);
  assert.equal(result.report.omittedMedia, 1);
  assert.deepEqual(JSON.parse(gunzipSync(result.body).toString()), expected);
  small.request.contents.push(...pair("old.mp3", "audio/mpeg"));
  const intact = gzipSync(JSON.stringify(small));
  const skipped = buffered(intact);
  assert.deepEqual(skipped.report, { skipped: "request index could not be opened" });
  assert.ok(skipped.body.equals(intact));
});

test("Antigravity streams large Gemini and Code Assist requests through the HTTP engine", async t => {
  const { send, root } = await fixture(t);
  const video = Buffer.alloc(1_700_000, 0xff).toString("base64");
  const audio = Buffer.alloc(1_700_000, 5).toString("base64");
  const clip = pair("clip.mp4", "video/mp4", video);
  const history = [user, ...clip, ...pair("tone.mp3", "audio/mpeg", audio), reply, next];
  const source = JSON.stringify({ request: { contents: [...history, ...clip], tools } });
  assert.ok(Buffer.byteLength(source) > 4 * MiB && Buffer.byteLength(source) < 8 * MiB);

  await t.test("gzip retries omit both old reads but deliver the new copy intact", async () => {
    const first = await send(source, { gzip: true });
    const contents = JSON.parse(first).request.contents;
    assert.deepEqual(contents[0], user);
    for (const i of [2, 4]) {
      const fn = contents[i].parts[0].functionResponse;
      assert.equal(fn.parts.length, 0);
      assert.match(fn.response.output, /read_file/);
    }
    assert.ok(isDeepStrictEqual(contents.slice(-2), clip));
    assert.ok(first === await send(source, { gzip: true }), "replayed gzip request changed");
  });

  await t.test("direct Gemini requests restore a changed or failed source independently", async () => {
    const changed = video.slice(0, -4) + "AAA=";
    for (const latest of [changed, undefined]) {
      const reread = pair("clip.mp4", "video/mp4", latest);
      const body = JSON.stringify({ contents: [...history, ...reread], tools });
      const out = JSON.parse(await send(body, { endpoint: "/v1beta/models/test:generateContent" }));
      assert.ok(isDeepStrictEqual(out.contents.slice(1, 3), clip));
      assert.ok(isDeepStrictEqual(out.contents.slice(-2), reread));
      assert.equal(out.contents[4].parts[0].functionResponse.parts.length, 0);
    }
  });

  await t.test("without tools, inline media and unrelated data survive exactly", async () => {
    const input = { request: { contents: history }, metadata: { data: audio, text: '📝 "data": "ABC"' } };
    const escaped = JSON.stringify(input).replace("////", "\\/\\u002F//");
    assert.ok(isDeepStrictEqual(JSON.parse(await send(escaped)), input));
  });

  await t.test("tool JSON can contain its own inlineData fields beside real media", async () => {
    const value = { inlineData: { data: "ordinary text! ".repeat(5000) } };
    const response = { ...value, contents: [{ parts: [value] }] };
    const call = { role: "model", parts: [{ functionCall: { name: "lookup", args: value } }] };
    const result = { role: "user", parts: [{ functionResponse: { name: "lookup", response } }] };
    const contents = [...history, call, result];
    const sent = JSON.parse(await send(JSON.stringify({ request: { contents, tools } }))).request.contents;
    assert.ok(isDeepStrictEqual(sent.slice(-2), [call, result]));
    for (const i of [2, 4]) assert.deepEqual(sent[i].parts[0].functionResponse.parts, []);
  });

  await t.test("mixed requests keep an old image fetchable through the existing image index", async () => {
    const image = Buffer.concat([png(4, 4, () => [120, 0, 90]), Buffer.alloc(300_000, 9)]).toString("base64");
    const contents = [{ role: "user", parts: [...user.parts, { inlineData: { mimeType: "image/png", data: image } }] }, ...history.slice(1)];
    const declarations = [read, { name: "cam_view_image", description: CORE_FETCH_REF_MARKER }];
    const request = { contents, tools: [{ functionDeclarations: declarations }] };
    const sent = await send(JSON.stringify({ request }), { gzip: true });
    const match = sent.match(/(IMG-001)-([A-F0-9]{24})/);
    assert.ok(match && !sent.includes(image) && !sent.includes(video) && !sent.includes(audio));
    const stored = referencedImage("antigravity", match[1], match[2], root, null, null);
    assert.ok(stored && stored.data === image);
    const note = "[Resource offloaded to file:///fixture/media_0.png]";
    const label = fetchedLabel({ ...stored.seen, id: match[0], name: null, label: null }, "en");
    const output = label + "\n" + note;
    const fetch = { role: "user", parts: [{ functionResponse: { name: "cam_view_image", response: { output } } }] };
    const again = await send(JSON.stringify({ request: { ...request, contents: [...contents, fetch] } }));
    const fn = JSON.parse(again).request.contents.at(-1).parts[0].functionResponse;
    assert.ok(fn.parts?.length === 1 && fn.parts[0].inlineData.data === image);
    assert.ok(!fn.response.output.includes(note));
    for (const part of [
      { ...fetch.parts[0], thoughtSignature: "opaque" },
      { functionResponse: { ...fetch.parts[0].functionResponse, willContinue: true } },
      { functionResponse: { ...fetch.parts[0].functionResponse, startOffset: "1s" } },
    ]) {
      const wrapped = { ...fetch, parts: [part] };
      const delivered = await send(JSON.stringify({ request: { ...request, contents: [...contents, wrapped] } }), { gzip: true });
      assert.deepEqual(JSON.parse(delivered).request.contents.at(-1), wrapped);
    }
  });

  await t.test("invalid streamed JSON fails locally", async () => {
    await send(source.slice(0, -1), { status: 400 });
  });
  await t.test("unsafe streamed integers fail locally", async () => {
    await send(source.slice(0, -1) + ',"id":9007199254740993}', { gzip: true, status: 400 });
  });
  await t.test("invalid gzip before, during and after a large upload fails locally", async () => {
    await send(Buffer.alloc(5 * MiB, 0xff), { gzip: true, status: 400 });
    await send(gzipSync(source).subarray(0, -8), { gzip: true, status: 400 });
    await send(Buffer.concat([gzipSync(source), Buffer.from([0, 1])]), { gzip: true, status: 400 });
  });
  await t.test("decoded overflow fails locally, a small follow-up passes unchanged", async () => {
    await send(source + " ".repeat(8 * MiB + 1 - Buffer.byteLength(source)), { gzip: true, status: 413 });
    const small = JSON.stringify({ contents: [user], tools }, null, 2);
    assert.equal(await send(small), small);
  });
});
