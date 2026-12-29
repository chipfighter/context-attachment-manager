// Bridge native JSON requests to CAM's pure readers and rewrite plan. No session or filesystem access.
import { imageBlocks, rewriteBlocks } from "../../plugin/src/adapters/protocols/anthropic-messages/rewrite.ts";
import { geminiContents, geminiImageFilter, geminiImages, rewriteGemini, withContents } from "../../plugin/src/adapters/protocols/gemini/rewrite.ts";
import { chatImages, rewriteChat } from "../../plugin/src/adapters/protocols/openai-chat/rewrite.ts";
import { findImages } from "../../plugin/src/adapters/protocols/openai-responses/images.ts";
import { assignGeminiTurns, responseItems, userTurns, type Format } from "../../plugin/src/adapters/protocols/turns.ts";
import { allowsTool, declarations } from "../../plugin/src/adapters/protocols/tool-choice.ts";
import { rewriteItems } from "../../plugin/src/adapters/protocols/openai-responses/rewrite.ts";
import { CORE_FETCH_ID, fetchedIdIn, type ImageDigest, type ImageKind } from "../../plugin/src/core/images.ts";
import type { Lang } from "../../plugin/src/core/lang.ts";
import type { RewriteReport } from "../../plugin/src/core/plan.ts";
import { fetchWords, type Described } from "../../plugin/src/core/words.ts";

export type { Format };
export type Json = Record<string, any>;
type Image = ImageDigest & {
  msg?: number; item?: number; part?: number | null;
  key: string; kind: ImageKind; turn: number; data: string | null;
  replaceable: boolean; fetchedOf: string | null;
};
type Result = { body: Json; report: RewriteReport };
type History = {
  images: Image[]; turns: number;
  rewrite(ids: Map<string, string>, omit: Set<string>, lang: Lang, descriptions?: Map<string, string>): Result;
};

type Ref = { key: string | null };
type Writer = (
  describe: (ref: Ref) => Described | undefined, leaveOut: Set<string>, pixels: () => null,
  options: { lang: Lang; copies: Map<string, string>; auto: { currentTurn: number; numberedScreens: boolean }; fetched: (ref: Ref) => boolean },
) => Result;

function history(images: Image[], turns: number, write: Writer): History | null {
  // An ambiguous key (e.g. a repeated provider call ID) cannot identify a single occurrence.
  if (new Set(images.map(i => i.key)).size !== images.length) return null;
  const fetched = new Set(images.filter(i => i.fetchedOf).map(i => i.key));
  return { images, turns, rewrite(ids, omit, lang, descriptions) {
    const known = new Map<string, Described>();
    const copies = new Map<string, string>();
    const leaveOut = new Set<string>();
    for (const image of images) {
      const { key, turn, kind, width, height, fetchedOf } = image;
      const id = ids.get(key);
      if (!id || !CORE_FETCH_ID.test(id) || !image.replaceable || !image.data || !image.mime?.startsWith("image/")) continue;
      const drop = omit.has(key) && (turn < turns || (turn === turns && !fetchedOf && kind === "tool"));
      if (fetchedOf) {
        if (drop && id === fetchedOf) copies.set(key, id);
        continue;
      }
      const line = descriptions?.get(key);
      known.set(key, { id, name: null, label: null, turn, kind, width, height,
        ...(line ? { notes: { line, ratings: [] } } : {}) });
      if (drop) leaveOut.add(key);
    }
    // The shared plan already compares content digests. Avoid the optional disk-backed pixel cache.
    return write(ref => known.get(ref.key!), leaveOut, () => null,
      { lang, copies, auto: { currentTurn: turns, numberedScreens: true }, fetched: ref => fetched.has(ref.key!) });
  } };
}

// CAM caches digests on part identity. Give each read its own part wrappers because
// an SDK caller may reuse a part with new bytes. Share the large base64 strings.
export function snapshot(rows: Json[]): Json[] {
  const wrap = (part: Json): Json => part && typeof part === "object" && !Array.isArray(part) ? { ...part } : part;
  return rows.map(row => {
    const next = wrap(row);
    for (const key of ["content", "output", "parts"]) {
      if (!Array.isArray(row?.[key])) continue;
      next[key] = row[key].map((part: Json) => {
        if (part?.type === "tool_result" && Array.isArray(part.content)) {
          return { ...part, content: part.content.map(wrap) };
        }
        const fn = part?.functionResponse;
        if (Array.isArray(fn?.parts)) return { ...part, functionResponse: { ...fn, parts: fn.parts.map(wrap) } };
        return wrap(part);
      });
    }
    return next;
  });
}

function responses(body: Json, input: Json[]) {
  const normalized = responseItems(input);
  if (!normalized) return null;
  const { items, restore } = normalized;
  const { at, turns } = userTurns(items, "openai-responses");
  const images = findImages(items, true).map(ref => {
    const item = items[ref.item];
    const parts = item.type === "message" ? item.content : item.output;
    const data = ref.part === null ? item.result : ref.mime
      ? parts[ref.part].image_url.slice(("data:" + ref.mime + ";base64,").length) : null;
    return { ...ref, data, turn: at[ref.item], fetchedOf: ref.fetchedId };
  });
  return history(images, turns, (describe, omit, pixels, options) => {
    const out = rewriteItems(items, describe, omit, pixels, { ...options, allowRef: true });
    if (out.items === items) return { body, report: out.report };
    return { body: { ...body, input: restore(out) }, report: out.report };
  });
}

export function readHistory(format: Format, body: Json): History | null {
  if (format === "openai-responses") return Array.isArray(body?.input) ? responses(body, snapshot(body.input)) : null;
  if (format === "gemini") {
    const original = geminiContents(body);
    if (!original) return null;
    const contents = snapshot(original);
    const { images } = geminiImages(contents, true, geminiImageFilter);
    const turns = assignGeminiTurns(contents, images);
    return history(images, turns, (...args) => {
      const out = rewriteGemini(contents, images, ...args);
      return { body: withContents(body, out.contents), report: out.report };
    });
  }
  if (!Array.isArray(body?.messages)) return null;
  const messages = snapshot(body.messages);
  if (format === "openai-chat") {
    const { images, turns } = chatImages(messages, true);
    return history(images, turns, (...args) => {
      const out = rewriteChat(messages, images, ...args);
      return { body: { ...body, messages: out.messages }, report: out.report };
    });
  }
  if (format !== "anthropic-messages") return null;
  const { at, turns } = userTurns(messages, format);
  const images = imageBlocks(messages).filter(ref => ref.block.source.type === "base64").map(ref => {
    const content = messages[ref.msg].content;
    const list = ref.sub === null ? content : content[ref.part].content;
    const before = list[(ref.sub ?? ref.part) - 1];
    const fetchedOf = before?.type === "text" ? fetchedIdIn(String(before.text), true) : null;
    return { ...ref, key: ref.key ?? "m" + ref.msg + ":p" + ref.part, turn: at[ref.msg], fetchedOf, data: ref.block.source.data };
  });
  return history(images, turns, (...args) => {
    const out = rewriteBlocks(messages, images, ...args);
    return { body: { ...body, messages: out.messages }, report: out.report };
  });
}

const name = "cam_view_image";

export function declaration(format: Format, lang: Lang): Json {
  const { description } = fetchWords(lang);
  const ids = lang === "zh"
    ? '从占位文字或清单逐字复制完整图片编号，包括后缀，例如 ["IMG-004-0123456789ABCDEF01234567"]。需要多张时按顺序一次传入。'
    : 'Copy each complete image ID from the placeholder or catalog, including its suffix, e.g. ["IMG-004-0123456789ABCDEF01234567"]. Request multiple images together in order.';
  const parameters = {
    type: "object", properties: { ids: { type: "array", items: { type: "string" }, description: ids } },
    required: ["ids"], ...(format === "gemini" ? {} : { additionalProperties: false }),
  };
  const fn = { name, description, parameters };
  switch (format) {
    case "openai-chat": return { type: "function", function: fn };
    case "openai-responses": return { type: "function", ...fn };
    case "anthropic-messages": return { name, description, input_schema: parameters };
    case "gemini": return { functionDeclarations: [fn] };
  }
}

export function available(format: Format, body: Json): boolean {
  const request = format === "gemini" && !Array.isArray(body?.contents) && body?.request ? body.request : body;
  const matches = declarations(format, request).filter(fn => fn?.name === name);
  if (matches.length !== 1) return false;
  const schema = format === "anthropic-messages" ? matches[0].input_schema : matches[0].parameters;
  const ids = schema?.properties?.ids;
  if (schema?.type !== "object" || !Array.isArray(schema.required) || schema.required.length !== 1
    || schema.required[0] !== "ids" || ids?.type !== "array" || ids.items?.type !== "string") return false;
  // Unknown constraints (e.g. an enum on items) might prevent requesting the assigned ID.
  const only = (value: Json, ...keys: string[]) => Object.keys(value).every(k => keys.includes(k));
  if (!only(schema, "type", "properties", "required", "additionalProperties", "description")
    || !only(schema.properties, "ids") || !only(ids, "type", "items", "description")
    || !only(ids.items, "type", "description")) return false;

  return allowsTool(format, request, new Set([name]));
}
