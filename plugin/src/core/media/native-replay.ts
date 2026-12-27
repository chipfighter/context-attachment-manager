// The adapter binds a complete action to its verified source and identifies
// which clips survived a history trim. No platform cache or pricing model.
import { createHash } from "node:crypto";
import type { Lang } from "../lang.ts";
import { NATIVE_PLAYBACK_LIMIT, nativeSource, type NativeSource } from "./native-source.ts";

type Clip = NativeSource & { id: string };
export function nativeClip(scope: string, owner: string, row: number, part: number, mime: string, data: string): Clip | undefined {
  const source = nativeSource(mime, data);
  if (!source) return;
  const tag = createHash("sha256").update(JSON.stringify([scope, owner, row, part, source.mime, source.digest])).digest("hex");
  return { ...source, id: `AUD-${row + 1}-${part + 1}-${tag.slice(0, 24)}` };
}

export function nativePosition(id: unknown) {
  if (typeof id !== "string") return;
  const match = /^AUD-([1-9]\d{0,8})-([1-9]\d{0,8})-[0-9a-f]{24}$/.exec(id);
  if (match) return { row: Number(match[1]) - 1, part: Number(match[2]) - 1 };
}

function describe(clip: Clip) {
  const duration = clip.durationMs ? clip.durationMs + " ms" : "MP3";
  const span = clip.maxSpanMs ? ", endMs-startMs <= " + clip.maxSpanMs : "";
  return clip.id + " " + duration + span;
}

export type NativeGroup = {
  clips: { clip: Clip; part?: number }[];
  progressed: boolean;
  recent: boolean;
};
const content = (clip: Clip) => clip.mime + ":" + clip.digest;

// Only a consecutive run of verified repeats can extend the usual one-step
// lifetime. A digest matches content, never an owner or a read permission.
export function nativeComparison(groups: NativeGroup[]) {
  const seen = new Set<string>(), repeats: NativeGroup[] = [];
  const copies = new Set<Clip>();
  for (const group of groups) {
    for (const { clip } of group.clips) if (seen.has(content(clip))) copies.add(clip);
    if (group.recent && group.clips.every(({ clip }) => copies.has(clip))) repeats.push(group);
    else repeats.length = 0;
    for (const { clip } of group.clips) seen.add(content(clip));
  }
  const extra: NativeGroup[] = [];
  const active = new Set<string>();
  let remaining = 2 * NATIVE_PLAYBACK_LIMIT;
  for (let i = repeats.length - 1; i >= 0; i--) {
    const group = repeats[i];
    if (group.progressed) {
      if (!active.size) break;
      if (group.clips.some(({ clip }) => active.has(content(clip)))) continue;
      remaining -= group.clips.reduce((size, { clip }) => size + clip.bytes, 0);
      if (remaining < 0 || extra.length === 2) break;
      extra.push(group);
    }
    for (const { clip } of group.clips) active.add(content(clip));
  }
  const repeated = new Set(repeats.flatMap(group => group.clips.map(({ clip }) => content(clip))));
  return { extra, repeated, copies };
}

// Work backwards so a reference only promises audio that is actually present
// later in this request. Keep each occurrence's original ID for explicit reads.
export function planNativeReplay(groups: NativeGroup[], keepExtra: NativeGroup[],
    { repeated, copies }: ReturnType<typeof nativeComparison>, lang: Lang) {
  const attached = new Set<string>(), omitted = new Map<string, string>(), absent: string[] = [];
  let warned = false;
  for (let i = groups.length - 1; i >= 0; i--) {
    const group = groups[i], keep = !group.progressed || keepExtra.includes(group);
    for (let j = group.clips.length - 1; j >= 0; j--) {
      const { clip, part } = group.clips[j];
      const key = content(clip), label = describe(clip);
      if (part !== undefined && keep) {
        attached.add(key);
        continue;
      }
      let hint = "";
      const warn = repeated.has(key) && !warned;
      if (warn) warned = true;
      if (attached.has(key)) {
        hint = lang === "zh"
          ? "本次已附相同原声" + (warn ? "。请直接使用，避免反复回听" : "")
          : "same audio attached" + (warn ? ". Use it directly and avoid repeated replay." : "");
      } else if (repeated.has(key)) {
        hint = lang === "zh"
          ? "已重复返回，本次未附" + (warn ? "。请沿用已有判断，避免交替重复回听" : "")
          : "previously repeated, not attached here" + (warn ? ". Use prior observations and avoid alternating replays." : "");
      } else if (copies.has(clip)) {
        hint = lang === "zh" ? "与先前片段相同，可沿用已有判断" : "same as an earlier clip, use prior observations";
      } else if (part !== undefined) {
        hint = lang === "zh" ? "此前已附原声，确需核对时用 cam_read_audio" : "previously attached, use cam_read_audio only to verify a detail";
      }
      if (part === undefined) absent.push(hint ? label + " (" + hint + ")" : label);
      else omitted.set(clip.id, lang === "zh" ? `[历史音频 ${label}｜${hint}]` : `[Earlier audio ${label} — ${hint}]`);
    }
  }
  return { omitted, absent: absent.reverse() };
}

export function nativeManifest(entries: string[], lang: Lang) {
  const label = lang === "zh"
    ? "压缩前的音频，按出现顺序列出。需要时用 cam_read_audio 按 ID 回听。"
    : "Earlier audio in original order. Replay by ID with cam_read_audio as needed.";
  return [label, ...entries].join("\n");
}
