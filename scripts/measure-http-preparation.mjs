// Offline comparison of HttpRewriters.prepare. No client, provider or listener.
// Pass the path to a trusted checkout of the baseline. Both versions execute in
// this Node process with separate workers and the same synthetic read-only input.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";

const [baseline, iterations = "5", subset] = process.argv.slice(2);
if (!baseline || !/^(?:[3579]|11)$/.test(iterations) || (subset && subset !== "--small"))
  throw Error("Usage: node scripts/measure-http-preparation.mjs <baseline-directory> [3|5|7|9|11] [--small]");

const temp = mkdtempDisposableSync(join(tmpdir(),"cam-prep-"));
const home = temp.path, sessions = join(home,"codex","sessions"), dir = join(home,"selection");
Object.assign(process.env,{ HOME:home, USERPROFILE:home, CODEX_HOME:join(home,"codex"),
  CAM_DATA_DIR:join(home,"data"), CLAUDE_CONFIG_DIR:join(home,"claude"),
  GEMINI_HOME:join(home,"gemini"), CAM_NO_ENGINE:"1", NO_PROXY:"*" });
const median = values => values.toSorted((a,b)=>a-b)[values.length >> 1];
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const MiB = 1024 ** 2;
const pools = [];

async function measure(name, images, width, blockSize, repeat, currentBytes = 0) {
  const thread = randomUUID(), before = randomUUID(), turn = randomUUID();
  const at = new Date().toISOString();
  // The production index refreshes recent daily folders between full walks.
  const day = join(sessions,...at.slice(0,10).split("-"));
  mkdirSync(day,{recursive:true});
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
  const row = (type,payload) => JSON.stringify({timestamp:at,type,payload}) + "\n";
  const begin = turn_id => row("event_msg",{type:"task_started",turn_id}) +
    row("turn_context",{turn_id,disabled_plugin_ids:[]});
  const history = row("session_meta",{id:thread,source:"cli",thread_source:"user",timestamp:at}) +
    begin(before) + messages.map(m=>row("response_item",m)).join("") + begin(turn) + row("response_item",query);
  writeFileSync(join(day,"rollout-"+at.slice(0,19).replaceAll(":","-")+"-"+thread+".jsonl"),history);
  const { writeSelection } = await import("../plugin/src/core/selection.ts");
  writeSelection({threadId:thread,unchecked:{},auto:true,autoSince:at},dir);
  const body = Buffer.from(JSON.stringify({model:"offline",input:[...messages,query]}));
  const wire = zstdCompressSync(body);
  function* chunks() {
    for(let pos=0;pos<wire.length;pos+=blockSize) yield wire.subarray(pos,pos+blockSize);
  }
  const work = {thread,turn,fork:null,sessions,dir,path:"/responses",encoding:"zstd",native:false,
    limit:256*MiB,historyLimit:256*MiB,resumeGroups:false};
  const ms = [[],[]];
  let expected, outputBytes;
  for (let r=0; r<=repeat; r++) for (const i of (r%2?[1,0]:[0,1])) {
    let count=0;
    const req = Readable.from(chunks());
    const signal = new AbortController().signal;
    const start = performance.now();
    const {value,status} = await pools[i].prepare(req,work,signal,n=>{count=n;});
    const elapsed = performance.now()-start;
    status();
    if (r) ms[i].push(elapsed);
    assert.equal(count,wire.length);
    assert.ok(!value.report.historyUnavailable,`${name}, pair ${r}, ${i?"candidate":"baseline"} missing history`);
    assert.equal(value.report.replaced?.length ?? 0,images);
    const raw = value.edited ? value.body : zstdDecompressSync(value.body);
    // The adapter can add identification text immediately before a retained image.
    const last = JSON.parse(Buffer.from(raw).toString()).input.at(-1);
    assert.equal(last.id,query.id);
    assert.deepEqual(last.content[0],query.content[0]);
    const kept = last.content.filter(part=>part.type==="input_image");
    assert.equal(kept.length,currentBytes?1:0);
    if (currentBytes) assert.equal(digest(kept[0].image_url),digest(query.content[1].image_url));
    const hash = digest(raw);
    expected ??= hash;
    assert.equal(hash,expected,"decoded output differs");
    outputBytes = raw.length;
  }
  const [oldMs,newMs]=ms.map(median);
  const medianDelta=median(ms[1].map((elapsed,i)=>elapsed-ms[0][i]));
  console.log(JSON.stringify({name,repeat,blockSize,historyImages:images,currentBytes,wireBytes:wire.length,decodedBytes:body.length,
    outputBytes,medianMs:{baseline:+oldMs.toFixed(2),candidate:+newMs.toFixed(2)},pairedDeltaMs:+medianDelta.toFixed(2),
    ratio:+(oldMs/newMs).toFixed(2)}));
}

try {
  mkdirSync(sessions,{recursive:true});
  const file = "plugin/src/adapters/codex/http-pool.ts";
  for(const root of [resolve(baseline),resolve(import.meta.dirname,"..")]){
    const { HttpRewriters } = await import(pathToFileURL(join(root,file)));
    pools.push(new HttpRewriters());
  }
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
} finally {
  for(const pool of pools) pool.close();
  temp.remove();
}
