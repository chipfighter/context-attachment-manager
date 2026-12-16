// Native tool calls and results for a host-managed model loop.
import { CORE_FETCH_ID } from "../../plugin/src/core/images.ts";
import { fetchedLabel } from "../../plugin/src/core/words.ts";
import type { Format, Json } from "./protocol.ts";

/** Encoded image bytes only, without a data URL prefix. */
export type Original = { id: string; mime: string; data: string };

const name = "cam_view_image";
const validId = (id: unknown): id is string => typeof id === "string" && CORE_FETCH_ID.test(id);
const validCallId = (format: Format, id: unknown): id is string =>
  typeof id === "string" && (id.trim() !== "" || (format === "gemini" && id === ""));
function validBase64(data: unknown): boolean {
  if (typeof data !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return false;
  // Accept unpadded base64 too. Check the length without decoding large screenshots.
  return data.endsWith("=") ? data.length % 4 === 0 : data.length % 4 !== 1;
}

/** Parse one completed Responses output item, Chat tool call, Anthropic block or Gemini part.
 * Keep the original model message in history, including any signatures and other calls.
 */
export function parseCall(format: Format, item: Json): { callId: string; ids: string[] } | null {
  let callId: unknown;
  let args: Json;
  switch (format) {
    case "openai-responses":
    case "openai-chat": {
      const responses = format === "openai-responses";
      if (item?.type !== (responses ? "function_call" : "function")) return null;
      if (responses && item.status !== undefined && item.status !== "completed") return null;
      const fn = responses ? item : item.function;
      if (fn?.name !== name || typeof fn.arguments !== "string") return null;
      callId = responses ? item.call_id : item.id;
      try { args = JSON.parse(fn.arguments); } catch { return null; }
      break;
    }
    case "anthropic-messages":
      if (item?.type !== "tool_use" || item.name !== name) return null;
      callId = item.id;
      args = item.input;
      break;
    case "gemini":
      if (item?.functionCall?.name !== name || item.functionCall.willContinue) return null;
      callId = item.functionCall.id === undefined ? "" : item.functionCall.id;
      args = item.functionCall.args;
      break;
    default:
      return null;
  }
  if (!validCallId(format, callId) || !args || typeof args !== "object" || Array.isArray(args)
    || Object.keys(args).length !== 1 || !Object.hasOwn(args, "ids") || !Array.isArray(args.ids) || !args.ids.length) return null;
  const ids = [...args.ids];
  return ids.every(validId) ? { callId, ids } : null;
}

/** Append the returned items to history after the model's call. For parallel calls, combine
 * Anthropic result blocks or Gemini response parts into a single user message in call order.
 */
export function toolResult(format: Format, callId: string, images: readonly Original[], lang: "zh" | "en" = "en"): Json[] {
  if (format === "openai-chat") {
    throw new TypeError("Chat Completions has no standard image tool result. Use OpenAI Responses or your gateway's native image result.");
  }
  if (!validCallId(format, callId)) throw new TypeError("Expected the model's callId.");
  if (!images.length) throw new TypeError("Expected at least one image.");
  const labels = images.map(({ id, mime, data }) => {
    if (!validId(id) || typeof mime !== "string" || !/^image\/[a-zA-Z0-9.+-]+$/.test(mime) || !validBase64(data)) {
      throw new TypeError("Expected an image ID, image MIME type and base64 bytes.");
    }
    return fetchedLabel({ id, name: null, label: null, kind: "tool", turn: null, width: null, height: null }, lang);
  });
  switch (format) {
    case "openai-responses": {
      const output = images.flatMap(({ mime, data }, i) => [
        { type: "input_text", text: labels[i] },
        { type: "input_image", image_url: `data:${mime};base64,${data}`, detail: "auto" },
      ]);
      return [{ type: "function_call_output", call_id: callId, output }];
    }
    case "anthropic-messages": {
      const content = images.flatMap(({ mime, data }, i) => [
        { type: "text", text: labels[i] },
        { type: "image", source: { type: "base64", media_type: mime, data } },
      ]);
      return [{ role: "user", content: [{ type: "tool_result", tool_use_id: callId, content }] }];
    }
    case "gemini": {
      // Gemini's nested parts accept media only. The reader pairs each output line with a part.
      const parts = images.map(({ mime, data }) => ({ inlineData: { mimeType: mime, data } }));
      const functionResponse = { name, ...(callId && { id: callId }), response: { output: labels.join("\n") }, parts };
      return [{ role: "user", parts: [{ functionResponse }] }];
    }
    default:
      throw new TypeError("Unsupported image tool format.");
  }
}
