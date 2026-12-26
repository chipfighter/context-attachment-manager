// Desktop-bundled CLI + marketplace plugin. The temporary launcher adds only
// the closed C1 probe. The actual cached plugin, its manifest and user config
// are never edited. Offline runs install from this checkout into a throwaway home.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempDisposableSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { codexHome } from "../../plugin/src/adapters/codex/codexconfig.ts";
import { findCodexCli, runCodex } from "../../plugin/src/adapters/codex/codexcli.ts";
import { PLUGIN_ID, PLUGIN, MARKETPLACE, SERVER_NAME } from "../../plugin/src/adapters/codex/install.ts";
import { AppServer } from "../src/appserver.ts";
import { root, settings } from "./v20-pilot-tools.ts";
import { systemEnv } from "./v20-replay-host.ts";
import { pinRoot } from "./c1-file.ts";

export const model = "gpt-6.3-astra";
export const dummy = "sk-c1-offline";
export const base = join(root,"local","c1");
export type Mode = "stock" | "path" | "grant" | "bytes";
export function prepare(mode:Mode, url:string, live:boolean) {
  assert(process.platform === "win32");
  mkdirSync(base,{recursive:true});
  const dir = mkdtempSync(join(base,"run-"));
  const data = join(dir,"data"), home = live ? codexHome() : join(dir,"home");
  mkdirSync(data);
  const cli=findCodexCli(); assert(cli);
  const version=JSON.parse(readFileSync(join(root,"plugin",".codex-plugin","plugin.json"),"utf8")).version;
  const cached=join(home,"plugins","cache",MARKETPLACE,PLUGIN,version);
  const server=join(cached,"src","plugin-server.ts"), launcher=join(dir,"c1-node.cmd");
  const blocked="http://127.0.0.1:1";
  const env:Record<string,string|undefined> = live ? {
    CODEX_THREAD_ID:undefined,CODEX_SESSION_ID:undefined,CODEX_APP_TOOLS_PIPE_PATH:undefined,
    OPENAI_API_KEY:undefined,OPENAI_BASE_URL:undefined,CODEX_WINDOWS_REGISTERED_CORE:undefined,
    CODEX_APP_RUNTIME_CLI_PATH:undefined,CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY:undefined,
    CODEX_MCP_PARENT_BINDING:undefined,CODEX_MCP_PARENT_PID:undefined,
  } : { ...Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined])), ...systemEnv(),
    CODEX_SQLITE_HOME:home, OPENAI_API_KEY:dummy, HOME:home, USERPROFILE:home, APPDATA:home, LOCALAPPDATA:home,
    TMP:home,TEMP:home,TMPDIR:home,HTTP_PROXY:blocked,HTTPS_PROXY:blocked,ALL_PROXY:blocked };
  Object.assign(env,{ CODEX_HOME:home,CAM_DATA_DIR:data,CAM_NO_ENGINE:"1",CAM_AUTO_UPDATE:"0",CAM_LANG:"zh",
    CODEX_MCP_NODE_PATH:launcher,NO_PROXY:"localhost,127.0.0.1",no_proxy:"localhost,127.0.0.1" });
  if (!live) {
    mkdirSync(home);
    for (const args of [["plugin","marketplace","add",root],["plugin","add",PLUGIN_ID]]) {
      const r=runCodex(cli,args,env);
      assert(r.ok,"offline local plugin installation failed: "+r.output.slice(-250));
    }
  }
  const epoch=randomBytes(12).toString("hex");
  const cfg=settings(dir,home,url,false);
  const work=cfg.work;
  const appConfig=join(home,"config.toml");
  if (existsSync(appConfig) && /^\[mcp_servers\.codex_attachment_manager\]/m.test(readFileSync(appConfig,"utf8")))
    throw Error("Conflicting standalone CAM server");
  assert(existsSync(server) && existsSync(join(cached,".mcp.json")));
  const pin=mode==="grant"?pinRoot(work):undefined;
  writeFileSync(join(dir,"fixture.json"),JSON.stringify({server,work,mode,epoch,route:url,pin}));
  const bridge=join(import.meta.dirname,"c1-entry.ts");
  for (const p of [bridge,dir,process.execPath]) assert(!/[%"!\r\n]/.test(p));
  writeFileSync(launcher,'@echo off\r\n"' + process.execPath + '" "' + bridge + '" "' + dir + '" %*\r\n');
  const options=cfg.options.filter(s=> !/^(model=|model_reasoning_effort=|features\.(plugins|code_mode|shell_tool)|plugins\.codex-attachment-manager@)/.test(s))
    .filter(s=>live||!s.startsWith("features.respect_system_proxy="));
  options.push('model="'+model+'"','model_reasoning_effort="low"',"features.plugins=true","features.shell_tool=true",
    "features.code_mode=true","features.code_mode_only=true",'plugins."'+PLUGIN_ID+'".enabled=true');
  if(!live) options.push("features.respect_system_proxy=false",'windows.sandbox="unelevated"',
    "chatgpt_base_url="+JSON.stringify(url.split("/backend-api")[0]));
  const bin=mkdtempDisposableSync(join(dir,"bin-"));
  const ffmpeg=execFileSync("where.exe",["ffmpeg.exe"],{encoding:"utf8",windowsHide:true}).split(/\r?\n/)[0];
  for (const name of ["ffmpeg.exe","ffprobe.exe"])copyFileSync(join(dirname(ffmpeg),name),join(bin.path,name));
  options.push("shell_environment_policy.set.PATH="+JSON.stringify(bin.path+";"+process.env.PATH));
  const launch=()=>new AppServer(cli,options.flatMap(s=>["-c",s]),env,join(dir,"client.log"));
  const audit=()=>existsSync(join(dir,"audit.jsonl"))?readFileSync(join(dir,"audit.jsonl"),"utf8").trim().split(/\r?\n/).map(s=>JSON.parse(s)):[];
  return {dir,data,home,server,epoch,work,launch,audit,bin};
}

export async function checkPlugin(app:AppServer,thread:string,mode:Mode) {
  const ready=await app.waitFor(n=>n.method==="mcpServer/startupStatus/updated" &&
    String(n.params.name).endsWith(SERVER_NAME) && n.params.status!=="starting",25000);
  assert.equal(ready.params.status,"ready",ready.params.error??"MCP unavailable");
  const list=await app.request("mcpServerStatus/list",{threadId:thread});
  const server=list.data.find((s:any)=>String(s.name).endsWith(SERVER_NAME));
  assert(server && server.pluginId===PLUGIN_ID, "CAM was not loaded by its marketplace identity");
  const tools=Object.keys(server.tools);
  assert(tools.includes("cam_view_image")&&tools.includes("cam_read_log"));
  assert.equal(tools.includes("cam_listen"),mode!=="stock","test launcher not active");
  return {name:server.name,plugin:server.pluginId,toolCount:tools.length};
}
