// Isolated same-turn trial. Only WsTurn can nominate an unpinned, verified
// generator result. No import of this module from the installed plugin.
import { crc32, deflate, inflate } from "node:zlib";
import { withZlibSlot } from "../../plugin/src/core/engine/transport.ts";
import { findImages } from "../../plugin/src/adapters/protocols/openai-responses/images.ts";
import type { WsPreview } from "../../plugin/src/adapters/codex/ws.ts";

const prefix = "data:image/png;base64,";
const max = 8 * 1024 ** 2;
const signature = Buffer.from("89504e470d0a1a0a", "hex");

function chunk(name: string, data: Buffer) {
  const out = Buffer.alloc(data.length + 12);
  out.writeUInt32BE(data.length);
  out.write(name,4);
  data.copy(out,8);
  out.writeUInt32BE(crc32(out.subarray(4,-4)),out.length - 4);
  return out;
}

// Preserve the original filtered scanlines exactly. Reject profiles, metadata,
// animated, paletted, interlaced, damaged, excessively large or ambiguous PNGs.
// A refusal leaves the visual guard responsible for requesting HTTP replay.
export async function previewPng(url: string): Promise<string | null> {
  if (!url.startsWith(prefix) || url.length > Math.ceil(max / 3) * 4 + prefix.length) return null;
  const bytes = Buffer.from(url.slice(prefix.length),"base64");
  if (bytes.length > max || bytes.length < 57 || bytes.toString("base64") !== url.slice(prefix.length) ||
    !bytes.subarray(0,8).equals(signature)) return null;
  const parts: Buffer[] = [];
  let header: Buffer | undefined, end = false;
  for (let pos = 8; pos + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(pos), next = pos + length + 12;
    if (next > bytes.length || crc32(bytes.subarray(pos + 4,next - 4)) !== bytes.readUInt32BE(next - 4)) return null;
    const type = bytes.toString("latin1",pos + 4,pos + 8), data = bytes.subarray(pos + 8,next - 4);
    if (pos === 8 && type === "IHDR" && length === 13) header = Buffer.from(data);
    else if (header && type === "IDAT" && parts.length < 1024) parts.push(data);
    else if (type === "IEND" && !length && next === bytes.length) end = true;
    else return null;
    pos = next;
  }
  if (!header || !parts.length || !end || header[8] !== 8 || ![2,6].includes(header[9]) ||
      header[10] || header[11] || header[12]) return null;
  const width = header.readUInt32BE(0), height = header.readUInt32BE(4);
  if (Math.min(width,height) < 128 || width > 2048 || height >= 2048 || width*(height+1) > 2_100_000) return null;
  const alpha = header[9] === 6, line = 1 + width * (alpha ? 4 : 3);
  const raw = await withZlibSlot(() => new Promise<Buffer | null>(resolve => {
    const compressed = Buffer.concat(parts);
    inflate(compressed, { maxOutputLength: line*height, info: true }, (err, result) => {
      if (err) return resolve(null);
      const { engine, buffer } = result as unknown as { engine: { bytesWritten: number }; buffer: Buffer };
      resolve(engine.bytesWritten === compressed.length && buffer.length === line*height ? buffer : null);
    });
  }));
  if (!raw) return null;
  for (let pos = 0; pos < raw.length; pos += line) if (raw[pos] > 4) return null;
  const row = Buffer.alloc(line,alpha ? 0 : 255);
  row[0] = 0;
  const compressed = await withZlibSlot(() => new Promise<Buffer | null>(resolve =>
    deflate(Buffer.concat([raw,row]), { maxOutputLength: max }, (err, data) => resolve(err ? null : data))));
  if (!compressed || compressed.length + 57 > max || compressed.length > bytes.length + 65536) return null;
  header.writeUInt32BE(height + 1,4);
  return prefix + Buffer.concat([signature,chunk("IHDR",header),chunk("IDAT",compressed),chunk("IEND",Buffer.alloc(0))]).toString("base64");
}

// Evaluate in wire order. A complete retry starts from the beginning and
// makes the very same choices, independent of connection or batch boundaries.
export const generatedPreview: WsPreview = async (body, eligible, previous) => {
  let last = previous, count = 0;
  const input = body.input.slice();
  for (const ref of findImages(input)) {
    const item = input[ref.item];
    if (item.type !== "function_call_output" && item.type !== "custom_tool_call_output") continue;
    const { width, height, contentId } = ref;
    if (!width || !height || ref.part === null) return false;
    const part = item.output[ref.part];
    if (last && last.width === width && last.height === height && last.contentId !== contentId) {
      if (!eligible.has(part) || count >= 8) return false;
      const url = await previewPng(part.image_url);
      if (!url) return false;
      const next = { ...part, image_url: url };
      input[ref.item] = { ...item, output: item.output.with(ref.part,next) };
      const hash = findImages([{ type: item.type, output: [next] }])[0].contentId;
      last = { width, height: height + 1, contentId: hash };
      count++;
    } else last = { width, height, contentId };
  }
  if (count) body.input = input;
  return count > 0;
};
