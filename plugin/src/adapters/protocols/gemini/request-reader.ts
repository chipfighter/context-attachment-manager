// Antigravity may repeat native media many times. A later failed or changed read
// can still require every original. Keep reversible binary blocks until the last
// turn is known, without keeping a JSON/base64 copy or spooling the conversation.
import { createHash, randomUUID } from "node:crypto";
import { imageSize, rememberImageDigest } from "../../../core/images.ts";
import { BodyTooLarge, requestLimit } from "../../../core/engine/request-body.ts";
import { hasUnsafeInteger } from "../../../core/engine/transport.ts";

const BLOCK = 64 * 1024;
type Json = Record<string, any>;

// All blocks except the last contain complete base64 quanta without padding.
// Node's base64 decoder silently ignores invalid input, so validate before use.
class Payload {
  private blocks: Buffer[] = [];
  length = 0;
  hash = createHash("sha256");
  private tail = "";

  append(raw: string, final: boolean) {
    const value = this.tail + (raw.includes("\\") ? JSON.parse('"' + raw + '"') : raw);
    // Keep the last quartet verbatim, including padding and any unused bits.
    const end = Math.max(0, Math.floor((value.length - 1) / 4) * 4);
    const data = value.slice(0, end);
    this.tail = value.slice(end);
    if ((data && /[^a-zA-Z0-9+/]/.test(data)) || (final && !/^[a-zA-Z0-9+/]+={0,2}$/.test(this.tail))) {
      throw new Error("invalid inline data");
    }
    if (data) {
      this.blocks.push(Buffer.from(data, "base64"));
      this.hash.update(data);
      this.length += data.length;
    }
    if (final) {
      this.hash.update(this.tail);
      this.length += this.tail.length;
    }
  }

  *base64() {
    for (const block of this.blocks) yield block.toString("base64");
    yield this.tail;
  }

  bytes() {
    return Buffer.concat([...this.blocks, Buffer.from(this.tail, "base64")]);
  }

  header() {
    // Match imageDigest's first 96 KiB of base64, including boundary quanta.
    const header = Buffer.allocUnsafe(Math.min(72 * 1024, Math.floor(this.length * 3 / 4)));
    let at = 0;
    for (const block of this.blocks) {
      at += block.copy(header, at);
      if (at === header.length) break;
    }
    if (at < header.length) at += header.write(this.tail, at, "base64");
    return header.subarray(0, at);
  }
}

export type InlinePayloads = ReadonlyMap<string, Payload>;

export function antigravityRequestReader() {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const metadataLimit = requestLimit(false);
  const prefix = "@cam-" + randomUUID() + "-";
  const payloads = new Map<string, Payload>();
  const inline: boolean[] = [];
  let members = 0;
  let text = "", literal = "", key = "";
  let quoted = false, escaped = false, colon = false, data = false;
  let payload: Payload | undefined;

  function flush(final: boolean) {
    payload ??= new Payload();
    // An escaped slash or unicode escape may straddle two network chunks.
    const partial = final ? 0 : /\\(?:u[\da-fA-F]{0,3})?$/.exec(literal)?.[0].length ?? 0;
    payload.append(literal.slice(0, literal.length - partial), final);
    literal = literal.slice(literal.length - partial);
    if (final) {
      // Compare the unescaped values. Escaping every slash must not turn a
      // small reread into a different version of the same file.
      if (payload.length < BLOCK) text += JSON.stringify([...payload.base64()].join(""));
      else {
        const marker = prefix + payload.hash.digest("hex");
        if (!payloads.has(marker)) payloads.set(marker, payload);
        text += JSON.stringify(marker);
      }
      payload = undefined;
    }
  }

  // Recognize only a direct data string in an inlineData object, in either
  // property order. JSON.parse still checks the entire reduced document.
  function scan(chunk: string) {
    let start = 0;
    const outside = /["{}[\]:,]/g, inside = /["\\]/g;
    let at = 0;
    if (escaped && chunk.length) { at++; escaped = false; }
    while (at < chunk.length) {
      const tokens = quoted ? inside : outside;
      tokens.lastIndex = at;
      const hit = tokens.exec(chunk);
      if (!hit) break;
      at = tokens.lastIndex;
      if (quoted) {
        if (hit[0] === "\\") {
          if (at === chunk.length) escaped = true;
          at++;
          continue;
        }
        literal += chunk.slice(start, hit.index);
        if (payload || (data && literal.length >= BLOCK)) flush(true);
        else {
          text += '"' + literal + '"';
          if (literal.length <= 60) key = literal.includes("\\") ? JSON.parse('"' + literal + '"') : literal;
        }
        literal = "";
        quoted = false;
        start = at;
      } else if (hit[0] === '"') {
        text += chunk.slice(start, hit.index);
        data = colon && key === "data" && inline.at(-1) === true;
        quoted = true;
        colon = false;
        key = "";
        start = at;
      } else if (hit[0] === ":") {
        members++;
        colon = true;
      } else {
        if (hit[0] === "{" || hit[0] === "[") inline.push(hit[0] === "{" && colon && key === "inlineData");
        if (hit[0] === "}" || hit[0] === "]") inline.pop();
        key = "";
        colon = false;
      }
    }
    if (quoted) {
      literal += chunk.slice(start);
      if (data && literal.length >= BLOCK) flush(false);
    } else text += chunk.slice(start);
    // Streaming raises the limit for inline media, not arbitrary JSON metadata.
    if (text.length + literal.length > metadataLimit) throw new BodyTooLarge(metadataLimit);
  }

  // Build only the final outgoing body. No full-size base64 JS string is
  // needed, including when the provider must receive every original.
  function materialize(source: string, limit: number) {
    const pieces: (string | Payload)[] = [];
    let start = 0, bytes = 0;
    for (const hit of source.matchAll(new RegExp('"' + prefix + '[a-f0-9]{64}"', "g"))) {
      const payload = payloads.get(hit[0].slice(1, -1));
      if (!payload) throw new Error("unresolved inline data");
      const part = source.slice(start, hit.index + 1);
      pieces.push(part, payload);
      bytes += Buffer.byteLength(part) + payload.length;
      start = hit.index + hit[0].length - 1;
    }
    const last = source.slice(start);
    pieces.push(last);
    bytes += Buffer.byteLength(last);
    if (bytes > limit) throw new BodyTooLarge();
    const body = Buffer.allocUnsafe(bytes);
    let offset = 0;
    for (const part of pieces) {
      if (typeof part === "string") offset += body.write(part, offset);
      else for (const block of part.base64()) offset += body.write(block, offset, "ascii");
    }
    if (offset !== bytes) throw new Error("incomplete inline data");
    return body;
  }

  return {
    payloads, materialize,
    write(chunk: Buffer) {
      for (let i = 0; i < chunk.length; i += BLOCK) scan(decoder.decode(chunk.subarray(i, i + BLOCK), { stream: true }));
    },
    finish() {
      scan(decoder.decode());
      if (quoted || inline.length) throw new Error("incomplete Gemini request");
      if (Buffer.byteLength(text) > metadataLimit) throw new BodyTooLarge(metadataLimit);
      if (hasUnsafeInteger(text)) throw new Error("unsafe integer");
      const json: Json = JSON.parse(text, (_key, value) => {
        if (typeof value === "number" && (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))) {
          throw new Error("invalid numeric range");
        }
        if (value && typeof value === "object" && !Array.isArray(value)) members -= Object.keys(value).length;
        const media = value?.inlineData;
        const stored = media && payloads.get(media.data);
        if (stored && typeof media.mimeType === "string" && media.mimeType.startsWith("image/")) {
          const size = imageSize(stored.header());
          rememberImageDigest(value, { contentId: media.data.slice(prefix.length), mime: media.mimeType,
            base64Chars: stored.length, width: size?.width ?? null, height: size?.height ?? null });
        }
        return value;
      });
      // Each colon outside strings must still have a corresponding property.
      // JSON.parse silently drops earlier values of duplicate keys.
      if (members !== 0) throw new Error("ambiguous Gemini request");
      return { text, json };
    },
  };
}
