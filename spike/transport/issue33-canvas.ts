// Offline #33 experiment. Only the two testkit PNGs from the local cards
// fixture are eligible. Never install this transform in the proxy.
import { createHash } from "node:crypto";
import { decodePng } from "../../plugin/src/core/png.ts";
import { png, rgbaPng } from "../src/testkit.ts";

type Json = Record<string, any>;
const header = "data:image/png;base64,";
const side = 640;

// Match the two-card trial's single forwarding call, never a string, comment,
// other tool, or mixed script. No JavaScript from a request is executed.
function fixtureCall(call: Json): boolean {
  if (call?.type !== "custom_tool_call" || call.name !== "exec" ||
    (call.namespace != null && call.namespace !== "functions") ||
    (call.status != null && call.status !== "completed") ||
    typeof call.input !== "string" || call.input.length > 4096) return false;
  const tokens = call.input.match(/[a-zA-Z_$][\w$]*|===|"image"|'image'|\S/g) ?? [];
  let at = 0;
  const take = (token: string) => {
    if (tokens[at] !== token) return false;
    at++;
    return true;
  };
  const next = (...sequence: string[]) => sequence.every(take);
  const variable = () => {
    const v = tokens[at++];
    return v && /^[a-zA-Z_$][\w$]*$/.test(v) && v !== "image" && v !== "tools" ? v : null;
  };
  if (!take("const")) return false;
  const result = variable();
  if (!result || !next("=", "await", "tools", ".", "mcp__cards__imagegen_fixture", "(", "{", "}", ")")) return false;
  take(";");
  if (!next("for", "(", "const")) return false;
  const part = variable();
  if (!part || part === result || !next("of", result, ".", "content", ")")) return false;
  const loop = take("{");
  if (!next("if", "(", part, ".", "type", "===") || !(take("'image'") || take('"image"')) || !take(")")) return false;
  const branch = take("{");
  if (!next("image", "(", part, ")")) return false;
  take(";");
  if ((branch && !take("}")) || (loop && !take("}"))) return false;
  take(";");
  return at === tokens.length;
}

function original(part: Json, digest: string, edges: boolean) {
  if (part.file_id != null || typeof part.image_url !== "string" || !part.image_url.startsWith(header) ||
    part.image_url.length > 2 * 1024 ** 2) return;
  const data = part.image_url.slice(header.length);
  const bytes = Buffer.from(data, "base64");
  if (bytes.toString("base64") !== data || createHash("sha256").update(bytes).digest("hex") !== digest ||
    bytes.length < 57 || bytes[24] !== 8 || bytes[28] !== 0) return;
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  const alpha = bytes[25] === 6;
  if (bytes[25] !== 2 && !(edges && alpha)) return;
  if (edges ? !["673x509","960x640","1024x767"].includes(width + "x" + height)
    : width !== side || height !== side) return;
  try {
    const { pixels } = decodePng(bytes);
    const rgb = (x: number, y: number): [number, number, number] => {
      const p = (width * y + x) * 4;
      return [pixels[p], pixels[p + 1], pixels[p + 2]];
    };
    // Require the exact testkit layout, including signature, CRCs, one
    // IDAT, no tRNS or ancillary chunks, and no trailing bytes.
    const encode = (h: number) => alpha
      ? rgbaPng(width, h, (x,y) => y === height ? [0,0,0,0] : [...rgb(x,y), pixels[(width*y+x)*4+3]])
      : png(width, h, (x,y) => y === height ? [255,255,255] : rgb(x,y));
    if (encode(height).equals(bytes)) return { width, height, alpha, padded: () => encode(height + 1) };
  } catch { /* malformed fixture */ }
}

// Pass a freshly parsed wire envelope, with the full call history. Copy the
// path to the single change so any shared rollout items stay untouched.
export function applyCanvas(json: Json, expected: [string, string], edges = false): number {
  if (!Array.isArray(json?.input) || json.previous_response_id != null || json.generate === false ||
    !Array.isArray(expected) || expected.length !== 2 || expected[0] === expected[1] ||
    expected.some(s => typeof s !== "string" || !/^[a-f0-9]{64}$/.test(s))) return 0;
  const input: Json[] = json.input;
  const calls = input.filter(fixtureCall);
  if (calls.length !== 1) return 0;
  const call = calls[0], id = call.call_id;
  if (typeof id !== "string" || !id) return 0;
  const pair = input.filter(item => item?.call_id === id);
  const result = pair[1];
  if (pair.length !== 2 || pair[0] !== call || result.type !== "custom_tool_call_output" || !Array.isArray(result.output) ||
    result.isError || (result.status != null && result.status !== "completed")) return 0;
  const output: Json[] = result.output;
  if (!output.every(p => p?.type === "input_image" || (p?.type === "input_text" && typeof p.text === "string" &&
    !/cam_view_image|fetched original|取回的原图/i.test(p.text)))) return 0;
  const slots = output.flatMap((p, i) => p.type === "input_image" ? [i] : []);
  if (slots.length !== 2) return 0;
  const first = original(output[slots[0]], expected[0], edges);
  if (!first) return 0;
  const second = output[slots[1]];
  const next = original(second, expected[1], edges);
  if (!next || next.width !== first.width || next.height !== first.height || next.alpha !== first.alpha) return 0;
  const padded = next.padded();
  const updated = output.with(slots[1], { ...second, image_url: header + padded.toString("base64") });
  json.input = input.with(input.indexOf(result), { ...result, output: updated });
  return 1;
}
