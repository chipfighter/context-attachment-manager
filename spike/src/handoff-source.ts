// Isolated handoff experiment. The host supplies one trusted, session-routed path.
// Never invoke either host's history discovery, parent lookup or mutable index cache.
import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { buildClaudeIndex, claudeImageData, isPrompt, type ClaudeRecord } from "../../plugin/src/adapters/claude/claude-index.ts";
import { isUserThread } from "../../plugin/src/adapters/codex/binding.ts";
import { buildIndex, imageData, type Parsed } from "../../plugin/src/adapters/codex/thread-index.ts";
import { fetchedIdIn } from "../../plugin/src/core/images.ts";
import { addNotes, type Notes } from "../../plugin/src/core/notes.ts";
import type { IndexedImage } from "../../plugin/src/core/session.ts";

export type Host = "codex" | "claude";
export type Source = { host: Host; session: string; project: string; file: string };
type Entry = {
  id: string; key: string; digest: string; mime: string; note: string;
  ratings: string[]; ratingTurns: number[]; data: () => string | null;
};
type Row = Record<string, any>;
const sha = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");

function snapshot(file: string): Buffer {
  if (!isAbsolute(file) || !file.endsWith(".jsonl") || !lstatSync(file).isFile()) throw new Error("invalid origin");
  const fd = openSync(file, "r");
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size <= 0 || stat.size > 32 * 1024 * 1024) throw new Error("invalid origin size");
    const bytes = Buffer.alloc(stat.size);
    for (let pos = 0; pos < bytes.length;) {
      const n = readSync(fd, bytes, pos, bytes.length - pos, pos);
      if (!n) throw new Error("short read");
      pos += n;
    }
    const end = fstatSync(fd);
    if (end.size !== stat.size || end.mtimeMs !== stat.mtimeMs || bytes.at(-1) !== 10 || !isUtf8(bytes)) throw new Error("unstable origin");
    return bytes;
  } finally { closeSync(fd); }
}

function directory(path: string): string {
  if (!isAbsolute(path) || !statSync(path).isDirectory()) throw new Error("invalid project");
  return realpathSync.native(path);
}

// Ratings are model transcriptions. Require the user's words in the same turn,
// outside quotes, code, host markup, CAM records and tool results. Match whole
// clauses to avoid turning a negative statement into a positive one.
function directWords(value: string): string[] {
  const text = value.replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g, "\n")
    .replace(/“[^”]*(?:”|$)|‘[^’]*(?:’|$)|「[^」]*(?:」|$)|『[^』]*(?:』|$)|"[^"]*(?:"|$)|`[^`]*(?:`|$)|(?:^|\s)'[^']*'/g, '"');
  return text.split(/\r?\n/).filter(line => !/^\s*(?:>|<|\[\/\/\]|\[(?:图片|Image) IMG-)/.test(line))
    .flatMap(line => line.split(/[。！？.!?；;]/))
    .filter(part => !/["<>]/.test(part));
}

const normalize = (text: string) => text.replace(/[\s.,，。:：;；!?！？]/g, "");
// The rest of a sentence may change the subject before its last clause.
// Skip it when a second label or ordinal makes attribution uncertain.
const anotherReference = /IMG[- ]?\d+|(?:第|图(?:片)?)\s*[一二三四五六七八九十百零两\d]+|[一二三四五六七八九十百零两\d]+\s*(?:号|张|幅|版)|#\s*\d+|\b(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|\d+(?:st|nd|rd|th)|(?:image|photo|option|version|draft|design)\s*\d+)\b/i;
function confirmed(phrase: string, id: string, words: string[], uploads: Upload[], turn: number): boolean {
  const wanted = normalize(phrase);
  if (!wanted) return false;
  const known = uploads.filter(({ image }) => image.turn !== null && image.turn <= turn);
  const batches = new Set(known.map(({ image }) => image.turn));
  return words.some(part => {
    const label = /^\s*(?:图(?:片)?\s*)?(?:(IMG-\d+)|第\s*([一二三四五六七八九十]|\d+)\s*张)/i.exec(part);
    const ordinal = label?.[2];
    // With several upload turns, "first" might mean the first of the latest batch.
    if (ordinal && batches.size !== 1) return false;
    const number = ordinal && (Number(ordinal) || "一二三四五六七八九十".indexOf(ordinal) + 1);
    const named = number ? known[number - 1]?.image.id : label?.[1]?.toUpperCase();
    if (label ? named !== id : known.length !== 1) return false;
    const body = part.slice(label?.[0].length ?? 0);
    if (anotherReference.test(body)) return false;
    return [part, body, ...body.split(/[,，]/)].some(s => normalize(s) === wanted);
  });
}

// Keep the source proof tied to all metadata and notes, even when an editor
// replaces a file without changing its size. No path or image enters the manifest.
function verifiedData({ file, project }: Source, origin: string, digest: string, value: string) {
  const root = directory(project);
  return () => {
    try { return directory(project) === root && sha(snapshot(file)) === origin && sha(value) === digest ? value : null; }
    catch { return null; }
  };
}

type Upload = { image: IndexedImage & { item: number }; data: string | null };
type Reply = { item: number; turn: number; text: string };
function entries(source: Source, origin: string, uploads: Upload[], replies: Reply[], words: Map<number, string[]>): Entry[] {
  // Replay the normal CAM parser in occurrence order. The session-wide notes
  // can otherwise retain a first feature line written before the upload existed.
  const byId = new Map(uploads.map(({ image }) => [image.id, image]));
  const notes = new Map<string, Notes>();
  for (const reply of replies) {
    addNotes(notes, reply.text, reply.turn, id => {
      const image = byId.get(id);
      return image?.turn && image.turn <= reply.turn && image.item < reply.item ? id : null;
    });
  }
  const result: Entry[] = [];
  for (const { image, data } of uploads) {
    const { id, key, contentId: digest, mime, turn } = image;
    const info = notes.get(id);
    if (!info?.line || !turn || !data || mime !== "image/png" || !image.pixelSha256 || sha(data) !== digest) continue;
    const bytes = Buffer.from(data, "base64");
    if (bytes.toString("base64") !== data || !bytes.subarray(-12).equals(Buffer.from("0000000049454e44ae426082", "hex"))) continue;
    const ratings: string[] = [], ratingTurns: number[] = [];
    for (const r of info.ratings) {
      if (r.turn === null || r.turn < turn || !confirmed(r.text, id, words.get(r.turn) ?? [], uploads, r.turn)) continue;
      ratings.push(r.text);
      ratingTurns.push(r.turn);
    }
    result.push({ id, key, digest, mime, note: info.line, ratings, ratingTurns, data: verifiedData(source, origin, digest, data) });
  }
  return result;
}

function codex(source: Source, project: string, origin: string, rows: Parsed[]): Entry[] {
  const meta = rows[0].payload;
  if (rows[0].type !== "session_meta" || meta.id !== source.session || directory(meta.cwd) !== project ||
    !isUserThread(meta) || meta.history_base != null || meta.forked_from_thread_id != null ||
    !(["cli", "vscode", "appServer", "app_server", "desktop"].includes(meta.source) || meta.source?.custom === "desktop")) return [];
  const words = new Map<number, string[]>();
  const turns = new Set<string>();
  const userEvents = new Map<number, string[]>();
  const replies: Reply[] = [];
  let item = -1;
  for (const [i, { type, payload }] of rows.entries()) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload) || (i && type === "session_meta") ||
      type === "compacted" || (type === "turn_context" && payload.cwd != null && directory(payload.cwd) !== project)) return [];
    if (type === "event_msg") {
      if (payload.type === "thread_rolled_back") return [];
      if (payload.type === "task_started") {
        if (!payload.turn_id || turns.has(payload.turn_id)) return [];
        turns.add(payload.turn_id);
        words.set(turns.size, []);
      }
      // The Responses input may also carry project instructions as user messages.
      if (payload.type === "user_message") {
        const lines = userEvents.get(turns.size) ?? [];
        if (typeof payload.message === "string") lines.push(...directWords(payload.message));
        userEvents.set(turns.size, lines);
      }
    }
    if (type !== "response_item") continue;
    item++;
    if (!payload.type || typeof payload.type !== "string") return [];
    if (payload.type !== "message" || !Array.isArray(payload.content)) continue;
    for (const part of payload.content) {
      if (typeof part?.text !== "string") continue;
      if (payload.role === "user" && part.type === "input_text") words.get(turns.size)?.push(...directWords(part.text));
      if (payload.role === "assistant" && part.type === "output_text") replies.push({ item, turn: turns.size, text: part.text });
    }
  }
  const index = buildIndex(source.session, rows, { strict: true });
  const uploads: Upload[] = [];
  for (const image of index.images) {
    if (image.source !== "upload" || image.part === null) continue;
    const item = index.items![image.item];
    if (item.type !== "message" || item.role !== "user" || item.content[image.part]?.type !== "input_image" ||
      fetchedIdIn(item.content[(image.openTag ?? image.part) - 1]?.text ?? "", true)) continue;
    uploads.push({ image, data: imageData(index.items!, image) });
  }
  return entries(source, origin, uploads, replies, new Map([...words, ...userEvents]));
}

function claude(source: Source, project: string, origin: string, rows: ClaudeRecord[]): Entry[] {
  const seen = new Set<string>();
  for (const row of rows) {
    if (row.isSidechain || row.agentId || row.forkedFrom || row.parentSessionId || row.isCompactSummary || row.compactMetadata) return [];
    if (row.type === "user" || row.type === "assistant") {
      if (row.sessionId !== source.session || directory(row.cwd) !== project || !row.uuid || row.message?.role !== row.type ||
        (row.parentUuid !== null && !seen.has(row.parentUuid!))) return [];
    }
    if (row.uuid) {
      if (seen.has(row.uuid)) return [];
      seen.add(row.uuid);
    }
  }
  const index = buildClaudeIndex(source.session, rows);
  const words = new Map<number, string[]>();
  const direct = new Set<string>();
  const replies: Reply[] = [];
  let turn = 0;
  for (const [item, row] of index.chain.entries()) {
    if (row.type === "assistant" && !row.isMeta && Array.isArray(row.message?.content)) {
      for (const part of row.message.content) {
        if (part?.type === "text" && typeof part.text === "string") replies.push({ item, turn, text: part.text });
      }
    }
    if (!isPrompt(row)) continue;
    turn = index.turnNumbers.get(row.uuid!) ?? 0;
    if (!turn || row.isMeta || row.origin?.kind === "peer") continue;
    const content = row.message.content;
    if (Array.isArray(content) && content.some(p => p?.type === "tool_result")) continue;
    direct.add(row.uuid!);
    const texts = typeof content === "string" ? [content] : content.filter((p: Row) => p?.type === "text").map((p: Row) => p.text);
    words.set(turn, texts.flatMap(directWords));
  }
  const uploads: Upload[] = [];
  for (const image of index.images) {
    if (image.source !== "upload" || image.part === null || !direct.has(image.recordUuid)) continue;
    const row = index.chain[image.item];
    if (row.uuid !== image.recordUuid || row.message.content[image.part]?.source?.type !== "base64" ||
      fetchedIdIn(row.message.content[image.part - 1]?.text ?? "", true)) continue;
    uploads.push({ image, data: claudeImageData(index, image) });
  }
  return entries(source, origin, uploads, replies, words);
}

export function readSource(source: Source): Entry[] {
  try {
    if (!source.session || !source.session.trim()) return [];
    const project = directory(source.project);
    const bytes = snapshot(source.file);
    const origin = sha(bytes);
    const rows = bytes.toString("utf8", 0, bytes.length - 1).split("\n").map(line => JSON.parse(line));
    if (rows.some(row => !row || typeof row.type !== "string" || !row.type)) return [];
    if (source.host === "codex") return codex(source, project, origin, rows);
    if (source.host === "claude") return claude(source, project, origin, rows);
  } catch { /* Missing or unverified source. Never fall back to another session. */ }
  return [];
}
