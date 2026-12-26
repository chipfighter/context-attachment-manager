// Same synthetic Codex thread as the audio fixture, with a video-only grant.
import { audioPublisher } from "../../plugin/src/adapters/codex/audio-announcement.ts";
import type { VideoSpec } from "../../plugin/src/core/media/video-decode.ts";
import { VideoStore } from "../../plugin/src/core/media/video-store.ts";
import { mediaFixture } from "./media-relay-fixture.ts";

type Choice = VideoSpec & { file: string; revision?: number; cursor?:string };

export function videoFixture(dir: string, budget = 256 * 1024 ** 2, target = 32 * 1024 ** 2) {
  return mediaFixture<Choice>(dir, {
    file: "take.mp4", tool: "cam_view_clip", marker: /CAM-VIDEO-[a-f0-9]{32}/, budget, target,
    Store: VideoStore, publish: root => audioPublisher(root, "video"),
    invoke: (relay, _publisher, args, meta) => relay.viewClip(args, meta),
  });
}
