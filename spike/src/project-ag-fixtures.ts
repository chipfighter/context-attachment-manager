// All project inputs are generated here. Never enumerate a user's workspace.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomInt } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { render } from "../../plugin/src/core/project/render.ts";
import type { ProjectStore } from "../../plugin/src/core/project/store.ts";
import type { Kind } from "../../plugin/src/core/project/types.ts";
import { makeScene } from "../transport/audio-scene.ts";
import { screenshotSequences } from "./screenshot-fixtures.ts";

export const actions = ["list", "decide", "read", "publish"] as const;
export const tool = (action: typeof actions[number]) => "mcp_context-attachment-manager_cam_project_" + action;
export const hash = (data: string) => createHash("sha256").update(data).digest("hex");
export const videoView = { start: 1, end: 2, frames: 1, sound: false };
export const audioView = { start: 0, end: 3 };
export const slot = "cover", file = "proof.png";

export async function clips(dir: string, pages: Buffer[]) {
  makeScene(dir);
  const movie = join(dir, "motion.mp4"), speech = join(dir, "speech.wav");
  const ff = (args: string[], input?: Buffer) => execFileSync("ffmpeg",
    ["-nostdin", "-v", "error", ...args], { input, windowsHide: true, timeout: 15_000 });
  // Distinct decoy frames flank the one-second window.
  ff(["-framerate", "1", "-f", "image2pipe", "-i", "pipe:0", "-pix_fmt", "yuv420p", "-c:v", "libx264",
    "-crf", "8", movie], Buffer.concat([pages[4], pages[3], pages[5]]));
  ff(["-i", join(dir, "line.wav"), "-af", "apad=whole_dur=6", "-c:a", "pcm_s16le", speech]);
  async function digest(path: string, mime: string, view: typeof videoView | typeof audioView) {
    const { parts } = await render(path, mime, view);
    assert.equal(parts.length, 1);
    assert.ok(parts[0].type !== "text");
    return hash(parts[0].data);
  }
  return { movie, speech, videoHash: await digest(movie, "video/mp4", videoView),
    audioHash: await digest(speech, "audio/wav", audioView) };
}

export async function seed(store: ProjectStore, project: string, mediaDir?: string, fixtureAudio?: Buffer) {
  const { pages, codes } = screenshotSequences(randomInt(1, 60_000)).next().value!;
  const inbox = join(project, "CAM-Inbox");
  mkdirSync(inbox);
  writeFileSync(join(inbox, file), pages[2]);
  store.manage({ op: "enable", enabled: true });
  if (process.platform !== "darwin") store.manage({ op: "inbox", enabled: true });
  const upload = (name: string, bytes: Buffer, asset?: string) =>
    store.upload(name, Readable.from([bytes]), { title: name, asset });
  const first = await upload("cover.png", pages[0]);
  const second = await upload("cover.png", pages[1], first.asset);
  assert.equal(second.version, 2);
  const media = mediaDir ? await clips(mediaDir, pages) : undefined;
  const video = media && await upload("motion.mp4", readFileSync(media.movie));
  const clip = media ? readFileSync(media.speech) : fixtureAudio;
  const audio = clip && await upload("speech.wav", clip);
  for (const v of [first, second, video, audio]) {
    if (v) store.manage({ op: "share", id: v.id, sharing: { hosts: ["antigravity"],
      ...(v.kind === "audio" ? { limit: audioView } : v.kind === "video" ? { limit: { start: 1, end: 2 } } : {}) } });
  }
  store.manage({ op: "decide", slot, id: first.id, base: 0 });
  const grant = () => {
    const peers = store.state().peers;
    assert.equal(peers.length, 1);
    const [peer] = peers;
    assert.equal(peer.host, "antigravity");
    assert.equal(peer.access, null);
    const kinds: Kind[] = ["image"];
    if (audio) kinds.push("audio");
    if (video) kinds.push("video");
    store.manage({ op: "access", key: peer.key, access: { list: kinds, read: kinds, publish: ["image"],
      decide: true, expires: Date.now() + 30 * 60_000 } });
    return () => store.manage({ op: "access", key: peer.key, access: null });
  };
  return { first, second, codes, grant, video, audio, media,
    imageHash: hash(pages[1].toString("base64")), proofHash: hash(pages[2].toString("base64")) };
}
