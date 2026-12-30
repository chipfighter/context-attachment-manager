// Exercises CAM's own stdio server only. No agents, engine or network.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempDisposableSync, mkdirSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const server=fileURLToPath(new URL("../plugin/src/plugin-server.ts",import.meta.url));
// Fail the discovery check if listing pulls in the implementation for calls.
const preload="data:text/javascript,"+encodeURIComponent(`
  import { registerHooks } from "node:module";
  registerHooks({resolve(specifier,context,next) {
    if (specifier.endsWith("/project-tools.ts")) throw Error("Unexpected project backend load");
    return next(specifier,context);
  }});
`);

for (const host of ["codex","claude","antigravity","opencode"]) {
  test("isolated CAM tools/list for "+host+" preserves ordinary tools and defers project operations", {timeout:15000}, async t=>{
    const tmp=mkdtempDisposableSync(join(tmpdir(),"cam-discovery-"));
    const home=tmp.path, data=join(home,"data"), projects=join(data,"state","projects","v1");
    const child=spawn(process.execPath,["--import",preload,server],{
      windowsHide:true,cwd:home,stdio:["pipe","pipe","inherit"],
      env:{ HOME:home,USERPROFILE:home,LOCALAPPDATA:home,APPDATA:home,TEMP:home,TMP:home,
        SystemRoot:process.env.SystemRoot, CAM_DATA_DIR:data,CODEX_HOME:join(home,"codex"),
        CLAUDE_CONFIG_DIR:join(home,"claude"),GEMINI_HOME:join(home,"gemini"),
        CAM_HOST:host,CAM_NO_ENGINE:"1",CAM_AUTO_UPDATE:"0" },
    });
    const exit=once(child,"exit");
    t.after(async ()=>{ child.kill(); await exit; tmp.remove(); });
    const replies=createInterface({input:child.stdout})[Symbol.asyncIterator]();
    const list=async id=>{
      child.stdin.write(JSON.stringify({jsonrpc:"2.0",id,method:"tools/list"})+"\n");
      const message=JSON.parse((await replies.next()).value);
      assert.equal(message.id,id);
      return message.result.tools;
    };
    const isProject=tool=>tool.name.startsWith("cam_project_");
    const ordinary=await list(1);
    assert.equal(ordinary.filter(isProject).length,0);
    mkdirSync(projects,{recursive:true});
    const all=await list(2);
    assert.deepEqual(all.filter(tool=>!isProject(tool)),ordinary);
    const extra=all.filter(isProject);
    assert.equal(extra.length,host==="opencode"?0:4);
    if (extra.length) {
      const read=extra.find(tool=>tool.name==="cam_project_read");
      assert.equal(read.inputSchema.properties.range.type,"string");
      assert.deepEqual(read.inputSchema.required,["id"]);
    }
    assert.deepEqual(readdirSync(projects),[]);
  });
}
