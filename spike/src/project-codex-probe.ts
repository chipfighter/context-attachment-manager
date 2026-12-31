// node spike/src/project-codex-probe.ts --offline
// --online is a separate, explicitly opt-in subscription run. All assets are synthetic.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomInt } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { ProjectStore } from "../../plugin/src/core/project/store.ts";
import { kinds, type Listing, type Sharing } from "../../plugin/src/core/project/types.ts";
import { sample } from "../transport/audio-clips.ts";
import { pdfFile } from "./pdf-fixtures.ts";
import { hash, offline, type Call, type Json } from "./project-codex-host.ts";
import { testImages } from "./testkit.ts";

async function fixtures(dir: string, store: ProjectStore) {
  const upload = async (name: string, data: Buffer, limit?: Sharing["limit"]) => {
    const v = await store.upload(name, Readable.from([data]));
    store.manage({ op: "share", id: v.id, sharing: { hosts: ["codex"], limit } });
    return v.id;
  };
  const file = "draft.png", inbox = join(dir, "project", "CAM-Inbox");
  mkdirSync(inbox);
  store.manage({ op: "enable", enabled: true });
  store.manage({ op: "inbox", enabled: true });
  const original = testImages.blueCircle(), draft = testImages.redSquare();
  writeFileSync(join(inbox, file), draft);
  const hidden = await store.upload("not-shared.png", Readable.from([testImages.whiteTriangle()]));
  const image = await upload("cover.png", original);
  const code = String(randomInt(1000, 10000));
  const pages = pdfFile({ pages: 3, update: { page: 2, text: "REF " + code } });
  const pdf = await upload("proof.pdf", pages, { page: 2 });
  const page = execFileSync("pdftoppm", ["-f", "2", "-l", "2", "-singlefile", "-scale-to", "1536", "-png", "-"],
    { input: pages, timeout: 10_000, windowsHide: true, stdio: "pipe" });
  const clip = sample(), soundtrack = sample();
  const audio = await upload("voice.wav", Buffer.from(clip.data, "base64"), { start: 0, end: 4 });
  const colors = randomInt(2) ? ["red", "blue"] : ["blue", "red"];
  execFileSync("ffmpeg", ["-v", "error", "-nostdin",
    ...colors.flatMap(color => ["-f", "lavfi", "-i", "color=" + color + ":s=320x180:r=10:d=2"]),
    "-f", "wav", "-i", "pipe:0", "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0[v]", "-map", "[v]", "-map", "2:a",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "alac", "-movflags", "+faststart", "clip.mp4"],
  { cwd: dir, input: Buffer.from(soundtrack.data, "base64"), timeout: 15_000, windowsHide: true });
  const video = await upload("clip.mp4", readFileSync(join(dir, "clip.mp4")), { start: 0, end: 4 });
  const line = "code-" + randomInt(1000, 10000);
  const log = await upload("status.log", Buffer.from("outside\n" + line + "\noutside\n"), { firstLine: 2, lastLine: 2 });
  function authorize(mode: "catalog" | "full" | "revoke") {
    const peers = store.state().peers;
    assert(peers.length === 1 && peers[0].host === "codex");
    const full = mode === "full";
    store.manage({ op: "access", key: peers[0].key, access: mode === "revoke" ? null : {
      expires: Date.now() + 600_000, list: [...kinds], read: full ? [...kinds] : [], publish: full ? ["image"] : [], decide: full,
    } });
  }
  return { store, authorize, file, image, pdf, audio, video, log, hidden: hidden.id, original, draft, page, clip, soundtrack, colors, code, line };
}
export type Fixture = Awaited<ReturnType<typeof fixtures>>;

export function verify(row: Json, f: Fixture, id: string) {
  const [label, ...parts] = row.parts;
  assert.equal(JSON.parse(label.text).id, id);
  const types = parts.map((p: Json) => p.type ?? "text");
  if (id === f.audio) {
    assert.deepEqual(types, ["audio"]);
    assert.equal(parts[0].hash, hash(f.clip.data));
  } else if (id === f.video) {
    assert.deepEqual(types, ["image", "image", "audio"]);
    assert.notEqual(parts[0].hash, parts[1].hash);
    assert.equal(parts[2].hash, hash(f.soundtrack.data));
  } else if (id === f.log) {
    assert.deepEqual(types, ["text"]);
    assert.equal(parts[0].text.trim(), f.line);
  } else {
    assert.deepEqual(types, ["image"]);
    const png = id === f.image ? f.original : id === f.pdf ? f.page : f.draft;
    assert.equal(parts[0].hash, hash(png.toString("base64")));
  }
}

async function regression(call: Call, f: Fixture) {
  const { store, authorize, image, file, pdf, audio, video, log } = f;
  const payload = (row: Json) => JSON.parse(row.parts[0].text);
  const listing = async (): Promise<Listing> => payload(await call("list", {}));
  await call("list", {}, "identity", "other");
  assert.equal(store.state().peers.length, 0);
  const pending = await call("list", {}, "access");
  const [peer] = store.state().peers;
  assert(peer && !peer.access && pending.parts[0].text.includes(peer.fingerprint));
  authorize("catalog");
  const catalog = await listing();
  assert.deepEqual(catalog.versions.map(v => v.id).sort(), [image, pdf, audio, video, log].sort());
  assert(catalog.versions.every(v => !v.readable));
  assert.deepEqual(catalog.write, { decide: false, publish: [] });
  const choice = { slot: "cover", base: 0, id: image };
  await call("read", { id: image }, "access");
  await call("decide", choice, "access");
  await call("publish", { file }, "access");
  assert.equal(store.state().decisions.length, 0);
  assert.equal(store.state().versions.length, 6);
  authorize("full");
  for (const state of ["other", "missing", "disputed"] as const) {
    await call("read", { id: image }, "identity", state);
  }
  const selected = payload(await call("decide", choice));
  assert(selected.id === image && selected.revision === 1 && selected.by === "codex");
  const published = payload(await call("publish", { file }));
  assert(published.id && published.source === "codex" && !published.sharing);
  const after = await listing();
  assert(after.versions.some(v => v.id === published.id && v.readable));
  assert.deepEqual(after.decisions, [selected]);
  await call("decide", { ...choice, id: published.id }, "conflict");
  assert.deepEqual(store.state().decisions, [selected]);
  await call("read", { id: f.hidden }, "access");
  await call("read", { id: pdf, page: 1 }, "access");
  await call("read", { id: audio, start: 0, end: 5 }, "access");
  await call("read", { id: log, firstLine: 1, lastLine: 2 }, "access");
  for (const args of [{ id: image }, { id: published.id }, { id: pdf, page: 2 }, { id: log, firstLine: 2, lastLine: 2 },
    { id: audio, start: 0, end: 4 }, { id: video, start: 0, end: 4, frames: 2, sound: true }]) {
    verify(await call("read", args), f, args.id);
  }
  authorize("revoke");
  await call("read", { id: image }, "access");
  assert.equal(store.state().peers.length, 0);
}

const flags = process.argv.slice(2);
assert(["--offline", "--online", "--offline --natural", "--online --natural"].includes(flags.join(" ")),
  "Specify --offline or --online, optionally followed by --natural.");
const folder = join(import.meta.dirname, "../../local");
mkdirSync(folder, { recursive: true });
const root = realpathSync.native(folder), dir = mkdtempSync(join(root, "project-codex-"));
try {
  const project = join(dir, "project");
  mkdirSync(project);
  const store = new ProjectStore(join(dir, "engine"), project, true);
  try {
    if (flags[1] === "--natural") await (await import("./project-codex-natural.ts")).natural(dir, store, flags[0] === "--online");
    else {
      const f = await fixtures(dir, store);
      if (flags[0] === "--offline") await offline(dir, call => regression(call, f));
      else await (await import("./project-codex-online.ts")).online(dir, f, verify);
    }
  } finally { store.close(); }
} finally {
  assert.equal(dirname(dir), root);
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
