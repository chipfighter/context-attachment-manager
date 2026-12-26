// Opt-in signed-in Codex/Astra synthetic test. Windows only. No paid request
// until the installed proxy is running with the budgeted writer and a grant.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { engineTestPort } from "../src/proxy-test-ports.ts";
import { basename, dirname, join } from "node:path";
import { engineHealth } from "../../plugin/src/engine.ts";
import { runTurn, text } from "../src/testkit.ts";
import { root } from "./v20-pilot-tools.ts";
import { openProject, prepareC3 } from "./c3-client.ts";
import { scene } from "./c3-scene.ts";
import { limit } from "./c3-meter.ts";
import { budget } from "./astra-route.ts";

type Json=Record<string,any>;
const [flag,variant,id,transport]=process.argv.slice(2);
assert(!transport||transport==="--check-fallback");
assert(flag==="--online"&&["short","studio","long","cycle"].includes(variant)&&id&&/^[a-z0-9-]{1,20}$/.test(id));
const batch="c3-"+id, base=join(root,"local","c3");
mkdirSync(base,{recursive:true});mkdirSync(join(root,"local","astra-audio"),{recursive:true});
const log=(r:Json)=>console.log(JSON.stringify(r));
const lock=join(base,batch+".lock");
closeSync(openSync(lock,"wx"));
try { await run(); } finally { unlinkSync(lock); }

async function run(){
  const meter=budget(batch,limit);
  const dir=mkdtempSync(join(base,"run-"));
  log({run:basename(dir),variant});
  const port=await engineTestPort("media");
  const c=prepareC3(dir,port);
  using bin=c.bin;
  const {prompts,renders,answer,file}=scene(c.work,variant as Parameters<typeof scene>[1]);
  const out=join(dir,"out.jsonl"), active=join(dir,"active.json");
  const rows=():Json[]=>existsSync(out)?readFileSync(out,"utf8").trim().split(/\r?\n/).map(s=>JSON.parse(s)):[];
  const state=(thread:string,step:number)=>writeFileSync(active,JSON.stringify({thread,step,open:!!thread}));
  state("",0);
  const fd=openSync(join(dir,"engine.log"),"wx");
  const child=fork(join(import.meta.dirname,"c3-engine.ts"),["--port",String(port),"--stay",transport??"--force-http"],{
    ...{windowsHide:true},stdio:["ignore",fd,fd,"ipc"],env:{...process.env,CAM_C3_BATCH:batch,CAM_C3_RUN:dir,
      CAM_C3_SRC:dirname(c.server),CAM_DATA_DIR:c.data,CODEX_HOME:c.home,CAM_AUTO_UPDATE:"0",CAM_ENGINE_PORT:String(port),
      CAM_UPSTREAM_H2:"0",NO_PROXY:"127.0.0.1,localhost"}});
  closeSync(fd);
  const exit=once(child,"exit");
  try {
    const boot=await Promise.race([once(child,"message",{signal:AbortSignal.timeout(30000)}),exit]);
    assert(boot[0]?.ready,"engine failed");
    const health=await engineHealth(port,3000,undefined,c.data);
    assert(health&&health.pid===child.pid);
    meter.start(variant);
    const session=await openProject(c);
    const turns:Json[]=[];
    try{
      log({ready:true,build:health.build,oneGrant:true});
      for(const [i,prompt] of prompts.entries()){
        state(session.thread,i+1);
        const turn=await runTurn(session.app,session.thread,[text(prompt)],360000);
        state("",0);
        const sent=rows().filter(r=>r.turn===i+1);
        const summary={turn:i+1,target:renders[i],status:turn.status,ms:turn.ms,
          requests:sent.length,hinted:sent.filter(r=>r.hint).length,
          versions:sent.at(-1)?.exports,native:sent.some(r=>r.native),missing:sent.some(r=>r.missing),
          groups:sent.flatMap(r=>r.groups.filter((g:Json)=>g.isNew).map((g:Json)=>g.clips.map((v:Json)=>v.revision))),
          answer:turn.reply.slice(-300),usage:meter.total()};
        turns.push(summary);log(summary);
        const caption=variant==="cycle"&&i===1;
        if(turn.status!=="completed"||!sent.length||(!caption&&!sent.some(r=>r.hint))||!existsSync(join(c.work,file)))break;
        session.verify();
      }
      const inline=readFileSync(session.rollout,"utf8").split('"type":"input_audio"').length-1;
      const summary={variant,transport:transport??"http",build:health.build,turns,answer,inline,usage:meter.total()};
      writeFileSync(join(dir,"summary.json"),JSON.stringify(summary,null,2));
      log({answer,inline,done:turns.length===prompts.length});
    }finally{state("",0);await session.close();log({revoked:true,archived:true});}
  }finally{
    if(child.connected)child.disconnect();
    if(child.exitCode===null&&child.signalCode===null)await exit;
  }
}
