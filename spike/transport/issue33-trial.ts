// Isolated historical controls. The installed engine never reads these
// flags or selects an experimental preview from its environment.
import { isEntryPoint } from "../../plugin/src/core/entry.ts";
import { runProxy } from "../../plugin/src/proxy.ts";
import type { WsPreview } from "../../plugin/src/adapters/codex/ws.ts";

export function runTrial(preview?: WsPreview, observeInput?: (json:string)=>void) {
  const transportTrial = process.argv.includes("--test-native-ws");
  const rebaseFirstImage = process.argv.includes("--test-ws-rebase");
  const guardToolImages = process.argv.includes("--test-ws-guard");
  return runProxy(transportTrial ? { transportTrial, rebaseFirstImage, guardToolImages, preview } : undefined, observeInput);
}

if (isEntryPoint(import.meta.url)) await runTrial();
