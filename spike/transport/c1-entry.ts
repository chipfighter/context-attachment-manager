// C1: an explicit, process-local test launcher in front of the installed
// plugin. Relay all stock MCP calls to its original server unmodified.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { PLUGIN_ID } from "../../plugin/src/adapters/codex/install.ts";
import { hash } from "./astra-edit-audit.ts";
import { verifyCall } from "./c1-binding.ts";
import { clip } from "./astra-studio.ts";
import { readPinned } from "./c1-file.ts";
import { receiptText } from "./c1-receipts.ts";
import { engineHealth } from "../../plugin/src/engine.ts";

type Json = Record<string, any>;
export const label = "cam_listen";
export const declaration = (bytes: boolean) => ({ name: label,
  description: bytes ? "Listen to a short project WAV. Use Code Mode to read the file inside the shell sandbox as base64, pass it as wav, and print the text receipt with text(result.content[0].text)."
    : "Listen to a WAV generated in this project. In Code Mode print the text receipt with text(result.content[0].text). A receipt alone is not audio.",
  inputSchema: { type: "object", additionalProperties: false, required: bytes ? ["file","wav"] : ["file"],
    properties: { file: { type: "string", description: "Project WAV name." },
      ...(bytes ? { wav: { type: "string", description: "Base64 from the sandboxed read. No data URL prefix." } } : {}) } } });

async function main() {
  const [dir, entry] = process.argv.slice(2);
  const root = resolve(import.meta.dirname, "../../local/c1");
  assert(dir && entry && /^run-[a-zA-Z0-9]{6}$/.test(relative(root, dir)) && relative(dir, realpathSync.native(dir)) === "");
  const cfg = JSON.parse(readFileSync(join(dir,"fixture.json"),"utf8"));
  const script = realpathSync.native(entry);
  assert.equal(relative(realpathSync.native(cfg.server),script), "");
  const audit = (e: Json) => appendFileSync(join(dir,"audit.jsonl"), JSON.stringify(e) + "\n");
  audit({ event: "launcher", installed: true, mode: cfg.mode });
  const child = spawn(process.execPath, [script], { windowsHide: true, stdio: ["pipe","pipe","inherit"],
    env: { ...process.env, CAM_NO_ENGINE:"1", CAM_AUTO_UPDATE:"0", CAM_DATA_DIR:join(dir,"data"), CODEX_MCP_NODE_PATH:process.execPath } });
  const listing = new Set<number>();
  const send = (line: string) => process.stdout.write(line + "\n");
  child.on("exit", () => process.stdin.destroy());
  createInterface({ input:child.stdout, crlfDelay:Infinity }).on("line", line => {
    const reply = JSON.parse(line);
    if (!listing.delete(reply.id) || !Array.isArray(reply.result?.tools)) { send(line); return; }
    const tools = reply.result.tools;
    assert(tools.some((t:Json) => t.name === "cam_view_image") && !tools.some((t:Json) => t.name === label));
    audit({ event:"list", stock:tools.length, tools:tools.filter((t: Json) => !t._meta?.ui).map((t:Json)=>t.name) });
    if (cfg.mode !== "stock") tools.push(declaration(cfg.mode === "bytes"));
    send(JSON.stringify(reply));
  });
  const state = () => JSON.parse(readFileSync(join(dir,"active.json"),"utf8"));
  const matchesEngine=async (expected:Json)=>{
    const health=await engineHealth(expected.port,800,undefined,join(dir,"data"));
    return health?.pid===expected.pid&&health?.startedAt===expected.startedAt&&health?.build===expected.build;
  };
  const call = async (p:Json) => {
    const meta = p._meta ?? {}, turn = meta["x-codex-turn-metadata"] ?? {};
    const facts: Json = { event:"probe", keys:Object.keys(meta), turnKeys:Object.keys(turn),
      pluginClaim:meta.plugin_id === PLUGIN_ID, hasItem:!!meta.itemId, hasCall:!!meta.callId,
      cwdMatches: !!turn.cwd && relative(cfg.work,turn.cwd)==="",
      workspaceFields: Array.isArray(turn.workspaces) ? turn.workspaces.map((w:Json)=>Object.keys(w)) : [] };
    const deny = (why:string) => {
      audit({ ...facts, reason: why });
      return { isError:true, content:[{ type:"text", text:"No audio delivered. This request is unavailable." }] };
    };
    try {
      const s = state();
      if (!s.active || s.plugin !== PLUGIN_ID || !s.route || s.route !== cfg.route || s.epoch !== cfg.epoch) return deny("inactive");
      if(s.engine && !await matchesEngine(s.engine))return deny("stale-engine");
      let verified;
      for (let n = 0; n < 7; n++) {
        const lines=readFileSync(s.rollout,"utf8").split(/\r?\n/);
        const history = lines.slice(0,-1).filter(Boolean).map(x=>JSON.parse(x));
        verified=verifyCall(meta,history,{ thread:s.thread,turn:s.turn,work:cfg.work,plugin:s.plugin });
        facts.waitMs = n*50;
        if(verified.ok)break;
        await sleep(50);
      }
      if (!verified?.ok || !verified.callId) return deny(verified?.reason ?? "no-call");
      facts.nested = meta.callId !== verified.callId;
      const args = p.arguments;
      if (cfg.mode === "path") return deny("path-is-not-grant");
      if (!args || !["take.wav","other.wav"].includes(args.file) || Object.keys(args).some(k=>!["file","wav"].includes(k))) return deny("outside-fixture");
      // Only these throwaway paths are pre-authorized by the harness. In bytes
      // mode the tool never opens the model's path, not even for comparison.
      let source: Buffer;
      if (cfg.mode === "bytes") {
        if (typeof args.wav !== "string" || !args.wav || args.wav.length > 1024*1024) return deny("missing-body");
        source = Buffer.from(args.wav,"base64");
        if (source.toString("base64") !== args.wav) {
          facts.encoding={length:args.wav.length,header:args.wav.indexOf("UklGR"),
            truncated:args.wav.includes("truncated"),lines:args.wav.split("\n").length,
            firstInvalid:args.wav.search(/[^a-zA-Z0-9+/=]/)};
          return deny("invalid-body");
        }
      } else {
        if (cfg.mode !== "grant" || !s.grant) return deny("no-grant");
        source = readPinned(cfg.work,cfg.pin,args.file);
      }
      const wav = clip(source, {}).data;
      const ref = "CAM-READY-" + randomBytes(16).toString("hex");
      const marker = receiptText(ref);
      const now = state();
      if(s.engine && !await matchesEngine(s.engine))return deny("stale-engine");
      if (now.epoch !== s.epoch || !now.active || now.turn !== s.turn || now.thread !== s.thread || now.grant !== s.grant ||
          now.route !== s.route || now.plugin !== s.plugin || now.rollout !== s.rollout)
        return deny("revoked");
      writeFileSync(join(dir,ref+".wav"),wav,{flag:"wx"});
      writeFileSync(join(dir,ref+".json"), JSON.stringify({ thread:s.thread,turn:s.turn,epoch:s.epoch,ref,route:s.route,mode:cfg.mode,
        itemId:verified.itemId,callId:verified.callId,marker,hash:hash(wav),file:args.file }),{flag:"wx"});
      audit({ ...facts, reason:"prepared", file:args.file, bytes:wav.length });
      return { content:[{type:"text",text:marker}] };
    } catch { return deny("fixture-error"); }
  };
  for await (const line of createInterface({input:process.stdin,crlfDelay:Infinity})) {
    if(!line.trim())continue;
    const {method,id,params}=JSON.parse(line);
    if(method==="tools/list")listing.add(id);
    if(method==="tools/call" && params?.name===label && cfg.mode!=="stock") {
      send(JSON.stringify({jsonrpc:"2.0",id,result:await call(params)}));
    } else child.stdin.write(line+"\n");
  }
  child.stdin.end();
}
if (import.meta.main) await main();
