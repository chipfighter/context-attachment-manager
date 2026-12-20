// Run explicitly, outside the normal test suite. The large fixture exercises
// the real 256 MiB boundary via the real proxy and a loopback-only upstream.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, createReadStream, createWriteStream, mkdtempDisposableSync, statSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { buildOf, engineHealth } from "../../plugin/src/engine.ts";
import { capacityPng } from "./eval-v20-capacity.ts";
import { engineTestPort } from "./proxy-test-ports.ts";
import { line, startThread, THREAD, turn } from "./testfixtures.ts";

const MiB=1024**2;
const path="/backend-api/codex/responses";
const headers={"content-type":"application/json","content-encoding":"zstd",
  "x-codex-turn-metadata":JSON.stringify({thread_id:THREAD,turn_id:"audit"})};
function image(n:number,side:number){
  return {type:"input_image",image_url:"data:image/png;base64,"+capacityPng(n,side).toString("base64")};
}

async function run(large:boolean){
  using temp=mkdtempDisposableSync(join(tmpdir(),"cam-entry-"));
  const root=temp.path, home=join(root,"codex");
  const screens=large?260:20, side=large?512:144;
  const title={type:"message",role:"user",content:[{type:"input_text",text:"Inspect each page in order."}]};
  const file=startThread(join(home,"sessions"),THREAD,{source:"cli"},0,turn("audit")+
    line("turn_context",{turn_id:"audit",disabled_plugin_ids:[]})+line("response_item",title));
  const at="2026-09-24T10:00:00Z";
  writeSelection({threadId:THREAD,auto:true,autoSince:at,unchecked:{},
    pinned:{"function_call_output:s1#0":{id:"IMG-001",at}}},join(root,"selection"));
  const payload=join(root,"synthetic.zst");
  let decoded=0;
  function data(s:string){const b=Buffer.from(s); decoded+=b.length;return b;}
  function* frames(){
    yield data('{"model":"synthetic","input":['+JSON.stringify(title));
    for(let i=1;i<=screens;i++){
      const call={type:"function_call",name:"screenshot",arguments:"{}",call_id:"s"+i};
      const result={type:"function_call_output",call_id:call.call_id,output:[image(i,side)]};
      appendFileSync(file,line("response_item",call)+line("response_item",result));
      yield data(","+JSON.stringify(call)+","+JSON.stringify(result));
    }
    yield data("]}");
  }
  await pipeline(Readable.from(frames()),zlib.createZstdCompress(),createWriteStream(payload));
  const encoded=statSync(payload).size;
  if(large)assert(decoded>256*MiB && decoded<512*MiB);

  const seen:{decoded:number;encoded:number;originals:number}[]=[];
  const upstream=http.createServer((request,response)=>{
    const chunks:Buffer[]=[];
    request.on("data",(chunk:Buffer)=>chunks.push(chunk));
    request.on("end",()=>{
      const wire=Buffer.concat(chunks);
      const raw=zlib.zstdDecompressSync(wire,{maxOutputLength:64*MiB});
      const input=JSON.parse(raw.toString()).input;
      const tools=input.filter((m:any)=>m.call_id);
      assert.equal(tools.length,2*screens);
      let originals=0;
      for(let i=1;i<=screens;i++){
        const [call,result]=tools.slice(2*i-2,2*i);
        assert.equal(call.call_id,"s"+i);
        assert.equal(result.call_id,call.call_id);
        const kept=result.output.filter((p:any)=>p.type==="input_image");
        // Pinned first, 10 per retired wave, newest nine still active.
        if(i===1||i>screens-9){
          assert.deepEqual(kept,[image(i,side)]);
          originals++;
        }else assert.equal(kept.length,0);
      }
      seen.push({decoded:raw.length,encoded:wire.length,originals});
      response.end("{}");
    });
  });
  upstream.listen(0,"127.0.0.1");
  await once(upstream,"listening");
  const addr=upstream.address();
  assert(addr && typeof addr!=="string");
  const upstreamPort=addr.port;
  const port=await engineTestPort("perf");
  async function attempt(limit:string) {
    const child=spawn(process.execPath,[fileURLToPath(new URL("./proxy-http-fixture.ts",import.meta.url))],{
      windowsHide:true,env:{...process.env,NO_PROXY:"*",no_proxy:"*",CAM_DATA_DIR:root,CODEX_HOME:home,
        CAM_LANG:"zh",CAM_AUTO_UPDATE:"0",CAM_MAX_BODY_MIB:limit,CAM_TEST_PROXY_PORT:String(port),
        CAM_TEST_UPSTREAM_PORT:String(upstreamPort)},stdio:["ignore","ignore","inherit"]});
    const closed=once(child,"close");
    try{
      const until=Date.now()+12000;
      while((await engineHealth(port,500,undefined,root))?.pid!==child.pid){
        assert(Date.now()<until && child.exitCode===null,"test engine unavailable");
        await sleep(60);
      }
      const before=seen.length;
      const status=await new Promise<number>((resolve,reject)=>{
        const req=http.request({hostname:"127.0.0.1",port,path,method:"POST",agent:false,
          headers:{...headers,"content-length":encoded}},res=>{
          res.resume();res.on("end",()=>resolve(res.statusCode!));res.on("error",reject);
        });
        req.setTimeout(180000,()=>req.destroy(Error("loopback timeout")));
        req.on("error",reject);
        createReadStream(payload).on("error",reject).pipe(req);
      });
      return {status,upstream:seen.length-before};
    }finally{
      child.kill();
      await closed;
    }
  }
  try{
    const fixed=await attempt(large?"256":"1");
    const managed=await attempt("");
    let pinned;
    if(large){
      const pins=Array.from({length:screens},(_,i)=>["function_call_output:s"+(i+1)+"#0",
        {id:"IMG-"+String(i+1).padStart(3,"0"),at}]);
      writeSelection({threadId:THREAD,auto:true,autoSince:at,unchecked:{},pinned:Object.fromEntries(pins)},join(root,"selection"));
      pinned=await attempt("");
      assert.deepEqual(pinned,{status:413,upstream:0});
    }
    const result={build:buildOf(),screens,side,source:{encoded,decoded},fixed,managed,pinned,sent:seen.at(-1)};
    console.log(JSON.stringify(result,null,2));
    assert.deepEqual(fixed,{status:413,upstream:0});
    assert.deepEqual(managed,{status:200,upstream:1});
  }finally{
    upstream.closeAllConnections();
    upstream.close();
  }
}
await run(process.argv.includes("--large"));
