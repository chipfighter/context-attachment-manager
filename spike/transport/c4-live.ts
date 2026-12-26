// Paid only with --online. Independent client, project, grant and engine
// per arm. Fixed synthetic editions are outside the project until needed.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { closeSync,existsSync,mkdirSync,mkdtempSync,openSync,readFileSync,unlinkSync,writeFileSync } from "node:fs";
import { basename,dirname,join } from "node:path";
import { engineHealth } from "../../plugin/src/engine.ts";
import { engineTestPort } from "../src/proxy-test-ports.ts";
import { runTurn,text } from "../src/testkit.ts";
import { budget } from "./astra-route.ts";
import { root } from "./v20-pilot-tools.ts";
import { openProject,prepareC3 } from "./c3-client.ts";
import { scene } from "./c4-scene.ts";
import { c4Limit } from "./c4-meter.ts";

type Json=Record<string,any>;
const [mode,arm,id,seedText]=process.argv.slice(2),seed=Number(seedText);
assert(mode==="--online"&&["c3","batch","wide","keep"].includes(arm));
assert(/^[a-z0-9-]{1,20}$/.test(id)&&Number.isSafeInteger(seed)&&seed>=0&&seed<=0xffffffff);
const batch="c4-"+id,base=join(root,"local","c3");
const ledger=budget(batch,c4Limit);
const log=(v:Json)=>console.log(JSON.stringify(v));
mkdirSync(base,{recursive:true});
mkdirSync(join(root,"local","astra-audio"),{recursive:true});
const lock=join(base,batch+".lock");
closeSync(openSync(lock,"wx"));
try {await run();} finally {unlinkSync(lock);}

async function run(){
  const dir=mkdtempSync(join(base,"run-"));
  const port=await engineTestPort("media");
  log({run:basename(dir),arm});
  const c=prepareC3(dir,port);
  using bin=c.bin;
  const {takes,prompt,targets,key}=scene(c.work,seed);
  const ref=join(dir,"reference");
  mkdirSync(ref);
  const hashes=takes.map(({data},i)=>{
    writeFileSync(join(ref,i+1+".wav"),data,{flag:"wx"});
    return createHash("sha256").update(data).digest("hex");
  });
  const job={arm,seed,hashes,targets:takes.map((_,i)=>targets(i+1)),answers:takes.map((_,i)=>key(i+1))};
  writeFileSync(join(c.work,"listen.json"),JSON.stringify({clips:[{file:"take.wav"}]}),{flag:"wx"});
  const token=createHash("sha256").update(JSON.stringify([hashes,prompt])).digest("hex");
  const check=join(base,batch+"-"+seed+".sha256");
  if(existsSync(check))assert.equal(readFileSync(check,"utf8"),token);
  else writeFileSync(check,token,{flag:"wx"});
  writeFileSync(join(dir,"job.json"),JSON.stringify(job));
  const active=(thread:string)=>writeFileSync(join(dir,"active.json"),JSON.stringify({thread,open:!!thread,targets:job.targets}));
  active("");
  const fd=openSync(join(dir,"engine.log"),"wx");
  const child=fork(join(import.meta.dirname,"c3-engine.ts"),["--port",String(port),"--stay","--force-http","--paired-c4"],{
    ...{windowsHide:true},stdio:["ignore",fd,fd,"ipc"],env:{...process.env,CAM_C3_BATCH:batch,CAM_C3_RUN:dir,
      CAM_C3_SRC:dirname(c.server),CAM_DATA_DIR:c.data,CODEX_HOME:c.home,CAM_AUTO_UPDATE:"0",CAM_ENGINE_PORT:String(port),
      CAM_C4_BASELINE:arm==="c3"?"1":"0",CAM_AUDIO_WINDOW:arm==="c3"?undefined:arm,
      CAM_UPSTREAM_H2:"0",NO_PROXY:"127.0.0.1,localhost"}});
  closeSync(fd);
  const exit=once(child,"exit");
  try{
    const boot=await Promise.race([once(child,"message",{signal:AbortSignal.timeout(30000)}),exit]);
    assert(boot[0]?.ready,"engine failed");
    const health=await engineHealth(port,3000,undefined,c.data);
    assert(health&&health.pid===child.pid);
    ledger.start(arm);
    const session=await openProject(c);
    try{
      active(session.thread);
      log({build:health.build,arm,ready:true});
      const result=await runTurn(session.app,session.thread,[text(prompt)],720000);
      active("");
      session.verify();
      const out=join(dir,"out.jsonl");
      const rows:Json[]=existsSync(out)?readFileSync(out,"utf8").trim().split(/\r?\n/).map(s=>JSON.parse(s)):[];
      const summary={build:health.build,arm,ms:result.ms,status:result.status,requests:rows.length,
        heard:rows.at(-1)?.heard,groups:rows.map(r=>r.groups.length),scores:rows.flatMap(r=>r.scores),
        inline:readFileSync(session.rollout,"utf8").split('"type":"input_audio"').length-1,
        answer:result.reply.slice(-200),usage:ledger.total()};
      writeFileSync(join(dir,"summary.json"),JSON.stringify(summary,null,2));
      log(summary);
    }finally{active("");await session.close();log({archived:true,revoked:true});}
  }finally{
    if(child.connected)child.disconnect();
    if(child.exitCode===null&&child.signalCode===null)await exit;
  }
}
