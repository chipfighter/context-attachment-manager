import { isDeepStrictEqual } from "node:util";
import { agFetchName, agText } from "../../plugin/src/adapters/protocols/gemini/handoff.ts";
import { actions, hash, tool } from "./project-ag-fixtures.ts";

type Json = Record<string, any>;
export type Turn = {
  step: string;
  prompt: string;
  calls: { name: string; args: Json }[];
  digest?: string;
};

// One fresh conversation per probe. No unmarked turn, history replay, file
// reference, unexpected call or unfamiliar binary may reach the model.
export function inspectRequest(body: Json, active: Turn) {
  const { request, model, userAgent } = body;
  const contents: Json[] = request.contents;
  const user = contents.filter(c => c.role === "user");
  // The App's Flash selector also reports an internal tier name in 2.41.1.
  if (userAgent !== "antigravity" || !/^gemini-(?:[a-z0-9.-]*flash[a-z0-9.-]*|4-hydrogen-tiered-high)$/i.test(model) ||
      user.length !== 1 || user[0] !== contents[0] ||
      user[0].parts.filter((p: Json) => agText(p.text) === active.prompt).length !== 1) throw Error("turn");
  const declared = new Set(request.tools.flatMap((t: Json) => t.functionDeclarations ?? []).map((d: Json) => d.name));
  const available = actions.filter(action => declared.has(tool(action)));
  if (!declared.has(agFetchName)) throw Error("missing-fetch");
  if (active.calls.some(c => !declared.has(c.name))) throw Error("declarations");
  const parts = contents.flatMap(c => c.parts);
  const calls = parts.flatMap(p => p.functionCall ?? []);
  const results = parts.flatMap(p => p.functionResponse ?? []);
  if (calls.length !== results.length || calls.length > active.calls.length) throw Error("count");
  for (const [i, call] of calls.entries()) {
    const { toolSummary, ...args } = call.args ?? {};
    if (call.name !== active.calls[i].name || !isDeepStrictEqual(args, active.calls[i].args) ||
        results[i].id !== call.id || results[i].name !== call.name) throw Error("call");
  }
  const binary = parts.flatMap(p => [p, ...p.functionResponse?.parts ?? []]);
  if (binary.some(p => p.fileData || p.file_data || p.inline_data)) throw Error("file");
  const data = binary.filter(p => p.inlineData);
  const mime = active.step === "audio" ? "audio/wav" : "image/png";
  const expected = calls.at(-1)?.name === tool("read");
  if (data.length !== Number(expected) || expected && (data[0].inlineData.mimeType !== mime ||
      hash(data[0].inlineData.data) !== active.digest)) throw Error("media");
  if (expected && active.step === "audio") {
    const value = JSON.parse(results.at(-1).response.output);
    if (value.audioDelivery !== "attached" || value.id !== active.calls.at(-1)!.args.id ||
        "projectAudio" in value) throw Error("media");
  }
  return { step: active.step, model, available, calls: calls.length, media: data.length ? mime : null };
}
