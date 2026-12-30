// Offline comparison of HttpRewriters.prepare. No client, provider or listener.
// Pass the path to a trusted checkout of the baseline. Both versions execute in
// this Node process with separate workers and the same synthetic read-only input.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";

const [baseline, iterations = "5", subset] = process.argv.slice(2);
const lifecycle = iterations === "--history" && (!subset || subset === "--baseline-first");
if (!baseline || (!lifecycle && (!/^(?:[3579]|11)$/.test(iterations) || (subset && subset !== "--small"))))
  throw Error("Usage: node scripts/measure-http-preparation.mjs <baseline-directory> [--history [--baseline-first] | [3|5|7|9|11] [--small]]");

const temp = mkdtempDisposableSync(join(tmpdir(),"cam-prep-"));
const home = temp.path, sessions = join(home,"codex","sessions"), dir = join(home,"selection");
Object.assign(process.env,{ HOME:home, USERPROFILE:home, CODEX_HOME:join(home,"codex"),
  CAM_DATA_DIR:join(home,"data"), CLAUDE_CONFIG_DIR:join(home,"claude"),
  GEMINI_HOME:join(home,"gemini"), CAM_NO_ENGINE:"1", NO_PROXY:"*" });
const median = values => values.toSorted((a,b)=>a-b)[values.length >> 1];
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const MiB = 1024 ** 2;
const pools = [];

async function startSession() {
  const thread = randomUUID();
  const at = new Date().toISOString();
  // The production index refreshes recent daily folders between full walks.
  const day = join(sessions,...at.slice(0,10).split("-"));
  mkdirSync(day,{recursive:true});
  const file = join(day,"rollout-"+at.slice(0,19).replaceAll(":","-")+"-"+thread+".jsonl");
  const row = (type,payload) => JSON.stringify({timestamp:at,type,payload}) + "\n";
  const begin = turn_id => row("event_msg",{type:"task_started",turn_id}) +
    row("turn_context",{turn_id,disabled_plugin_ids:[]});
  writeFileSync(file,row("session_meta",{id:thread,source:"cli",thread_source:"user",timestamp:at}));
  const { writeSelection } = await import("../plugin/src/core/selection.ts");
  writeSelection({threadId:thread,unchecked:{},auto:true,autoSince:at},dir);
  return {file,row,begin,thread};
}

async function measure(name, images, width, blockSize, repeat, currentBytes = 0) {
  const {file,row,begin,thread}=await startSession();
  const before = randomUUID(), turn = randomUUID();
  const messages = Array.from({length:images},(_,i)=>({
    type:"message",role:"user",id:"m"+i,content:[
      {type:"input_text",text:"Reference "+i},
      // Only the encoded size and data flow matter here, not image decoding.
      {type:"input_image",image_url:"data:image/png;base64,"+randomBytes(width).toString("base64")},
    ],
  }));
  const query = {type:"message",role:"user",id:"q",content:[{type:"input_text",text:"Where is the folder?"}]};
  if (currentBytes) query.content.push({
    type:"input_image",image_url:"data:image/png;base64,"+randomBytes(currentBytes).toString("base64"),
  });
  appendFileSync(file,begin(before) + messages.map(m=>row("response_item",m)).join("") + begin(turn) + row("response_item",query));
  const input=[...messages,query];
  const body = Buffer.from(JSON.stringify({model:"offline",input}));
  const wire = zstdCompressSync(body);
  const ms = [[],[]];
  let expected, outputBytes;
  for (let r=0; r<=repeat; r++) {
    const pair = await compare(thread,turn,wire,query,images,blockSize,r,name);
    if (r) pair.ms.forEach((elapsed,i)=>ms[i].push(elapsed));
    expected ??= pair.hash;
    assert.equal(pair.hash,expected,"decoded output differs between repeats");
    outputBytes=pair.outputBytes;
  }
  const [oldMs,newMs]=ms.map(median);
  const medianDelta=median(ms[1].map((elapsed,i)=>elapsed-ms[0][i]));
  console.log(JSON.stringify({name,repeat,blockSize,historyImages:images,currentBytes,wireBytes:wire.length,decodedBytes:body.length,
    outputBytes,medianMs:{baseline:+oldMs.toFixed(2),candidate:+newMs.toFixed(2)},pairedDeltaMs:+medianDelta.toFixed(2),
    ratio:+(oldMs/newMs).toFixed(2)}));
}

async function compare(thread,turn,wire,query,images,blockSize,r,name,marker) {
  function* chunks() {
    for(let pos=0;pos<wire.length;pos+=blockSize) yield wire.subarray(pos,pos+blockSize);
  }
  const work = {thread,turn,fork:null,sessions,dir,path:"/responses",encoding:"zstd",native:false,
    limit:256*MiB,historyLimit:256*MiB,resumeGroups:false};
  const ms = [];
  let expected, outputBytes;
  const candidateFirst = r%2 !== Number(subset==="--baseline-first");
  for (const i of candidateFirst ? [1,0] : [0,1]) {
    let count=0;
    const req = Readable.from(chunks());
    const signal = new AbortController().signal;
    const start = performance.now();
    const {value,status} = await pools[i].prepare(req,work,signal,n=>{count=n;});
    const elapsed = performance.now()-start;
    status();
    ms[i]=elapsed;
    assert.equal(count,wire.length);
    assert.ok(!value.report.historyUnavailable,`${name}, pair ${r}, ${i?"candidate":"baseline"} missing history`);
    assert.equal(value.report.replaced?.length ?? 0,images,`${name}, pair ${r} unexpected omissions`);
    const raw = value.edited ? value.body : zstdDecompressSync(value.body);
    // The adapter can add identification text immediately before a retained image.
    const output = JSON.parse(Buffer.from(raw).toString()).input;
    if (marker) assert.deepEqual(output.find(item=>item.type==="compaction"),marker);
    for (const item of output.slice(0,-1)) {
      for (const part of item.content ?? item.output ?? []) assert.notEqual(part.type,"input_image");
    }
    const last = output.at(-1);
    assert.equal(last.id,query.id);
    assert.deepEqual(last.content[0],query.content[0]);
    const kept = last.content.filter(part=>part.type==="input_image");
    const original=query.content.filter(part=>part.type==="input_image");
    assert.equal(kept.length,original.length);
    for (const [n,item] of kept.entries()) assert.equal(digest(item.image_url),digest(original[n].image_url));
    const hash = digest(raw);
    expected ??= hash;
    assert.equal(hash,expected,"decoded output differs");
    outputBytes = raw.length;
  }
  return {ms,hash:expected,outputBytes};
}

// Append to one live synthetic rollout. Insert two explicitly supplied
// replacement histories. No model generates or scores the summaries.
async function history() {
  const {file,row,begin,thread}=await startSession();
  let input=[], images=0, first, compactions=0;
  for (let n=1;n<=48;n++) {
    const turn=randomUUID();
    if (n===25 || n===41) {
      input=[{type:"compaction",id:"summary-"+(++compactions),encrypted_content:"opaque-"+n}];
      appendFileSync(file,row("compacted",{replacement_history:input}));
      images=0;
    }
    const query={type:"message",role:"user",id:"q"+n,content:[{type:"input_text",text:"第 "+n+" 步"}]};
    const reused=n===27 || n===43;
    const attach=reused || (n%3!==0 && n!==1 && n!==25 && n!==41);
    if (attach) {
      const image=reused ? first : {type:"input_image",image_url:"data:image/png;base64,"+randomBytes(512*1024).toString("base64")};
      first ??= image;
      query.content.push(image);
    }
    input.push(query);
    appendFileSync(file,begin(turn)+row("response_item",query));
    const body=Buffer.from(JSON.stringify({model:"offline",input}));
    const wire=zstdCompressSync(body);
    const {ms,outputBytes}=await compare(thread,turn,wire,query,images,65536,n,"history",compactions?input[0]:null);
    console.log(JSON.stringify({turn:n,compactions,historyImages:images,current:attach,reused,
      decodedBytes:body.length,wireBytes:wire.length,outputBytes,baselineMs:+ms[0].toFixed(2),candidateMs:+ms[1].toFixed(2)}));
    if (attach) images++;
    if (n%5===3) {
      // Simulate a tool result appearing before the next user request.
      const call_id="preview-"+n;
      const call={type:"function_call",name:"preview_frame",call_id,arguments:"{}"};
      const result={type:"function_call_output",call_id,output:[
        {type:"input_text",text:"Frame "+n},
        {type:"input_image",image_url:"data:image/png;base64,"+randomBytes(256*1024).toString("base64")},
      ]};
      input.push(call,result);
      appendFileSync(file,row("response_item",call)+row("response_item",result));
      images++;
    }
    const answer={type:"message",role:"assistant",id:"a"+n,content:[{type:"output_text",text:"Recorded "+n}]};
    input.push(answer);
    appendFileSync(file,row("response_item",answer)+row("event_msg",{type:"task_complete",turn_id:turn}));
  }
}

try {
  mkdirSync(sessions,{recursive:true});
  const file = "plugin/src/adapters/codex/http-pool.ts";
  for(const root of [resolve(baseline),resolve(import.meta.dirname,"..")]){
    const { HttpRewriters } = await import(pathToFileURL(join(root,file)));
    pools.push(new HttpRewriters());
  }
  if (lifecycle) await history();
  else await sizes();
} finally {
  for(const pool of pools) pool.close();
  temp.remove();
}

async function sizes() {
  const short = +iterations*10+1;
  await measure("text",0,0,65536,short);
  await measure("small current",0,0,65536,short,96*1024);
  await measure("small history",1,96*1024,65536,short);
  if (!subset) {
    await measure("current only",0,0,65536,+iterations,4*MiB);
    await measure("mixed",24,768*1024,65536,+iterations,3*MiB);
    await measure("fragmented",24,768*1024,4096,+iterations);
    await measure("many images",144,128*1024,65536,+iterations);
    await measure("large images",12,3*MiB,65536,+iterations);
  }
}
