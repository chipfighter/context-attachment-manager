// Offline checks over completed synthetic trials. Never inspect account
// files, conversation contents or raw audio to produce this summary.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { plan } from "./c3-scene.ts";

type Json=Record<string,any>;
const lines=(file:string):Json[]=>readFileSync(file,"utf8").trim().split(/\r?\n/).map(s=>JSON.parse(s));
const total=(rows:Json[],key:string)=>rows.reduce((sum,r)=>sum+r[key],0);
export function review(name:string){
  assert(/^run-[a-zA-Z0-9]{6}$/.test(name));
  const dir=join(import.meta.dirname,"../../local/c3",name);
  const summary=JSON.parse(readFileSync(join(dir,"summary.json"),"utf8"));
  const sent=lines(join(dir,"out.jsonl"));
  const calls=lines(join(dir,"data","plugin-server.jsonl")).filter(e=>e.event==="tools/call"&&e.name==="cam_listen");
  const folder=join(dir,"data","proxy");
  const audit=readdirSync(folder).filter(n=>n.endsWith(".jsonl")).sort().flatMap(n=>lines(join(folder,n)));
  const responses=audit.filter(e=>e.transport==="http"&&e.path==="/backend-api/codex/responses");
  const {renders}=plan(summary.variant);
  assert.equal(summary.inline,0);
  assert.equal(summary.turns.length,renders.length);
  assert.equal(responses.length,sent.length);
  assert(!existsSync(join(dir,"ws-blocked")));
  const ws=audit.filter(e=>e.transport==="websocket");
  if(summary.transport==="--check-fallback"){
    assert(ws.some(e=>e.upstreamStatus?.includes("101")));
    assert(ws.some(e=>e.reason==="audio requires HTTP"));
    assert(ws.some(e=>e.declined===426));
    assert(!ws.some(e=>e.frame==="input"));
  }
  let version=0, firstDeliveries=0, retained=0;
  for(const [i,expected] of renders.entries()){
    const turn=summary.turns[i];
    const rows=sent.filter(r=>r.turn===i+1);
    assert.equal(turn.status,"completed");
    assert.equal(rows.length,turn.requests);
    assert.equal(rows.filter(r=>r.fresh).length,expected);
    const caption=!expected&&i!==renders.length-1;
    assert.equal(turn.hinted,caption?0:rows.length);
    let groups=0;
    const prior:number[][]=[];
    for(const row of rows){
      const data=responses[row.n-1];
      assert.equal(data.status,200);
      assert.equal(data.rewrite?.audio?.missing??0,0);
      assert.equal(data.rewrite?.audio?.groups??0,row.groups.length);
      assert.equal(row.native,0);
      for(const g of row.groups) {
        if(!g.isNew){retained+=g.clips.length;continue;}
        const versions=g.clips.map((p:Json)=>p.revision);
        if(expected){
          // The model may choose to A/B the previous take while auditioning
          // a new export. It still has to request the new recording once.
          version++;
          assert(versions.every((n:number)=>n>=1&&n<=version));
          assert.equal(versions.filter((n:number)=>n===version).length,1);
          assert.equal(row.exports,version,"another overwrite preceded the first listen");
        } else {
          assert(!caption);
          assert.deepEqual(versions,[summary.variant==="cycle"?3:1,version]);
        }
        assert(g.clips.every((p:Json)=>p.first===0&&p.last===80000&&p.bytes===160044));
        prior.push(versions);
        groups++;
        firstDeliveries+=g.clips.length;
      }
      assert.deepEqual(row.groups.map((g:Json)=>g.clips.map((p:Json)=>p.revision)),prior);
    }
    assert.equal(groups,expected||(caption?0:1));
  }
  assert.equal(calls.length,version+1);
  assert(calls.every(c=>c.fromModel));
  const times=calls.map(c=>c.ms).sort((a,b)=>a-b);
  return {variant:summary.variant,build:summary.build,versions:version,invocations:calls.length,firstDeliveries,
    retained,requests:sent.length,wire:total(sent,"wire"),peak:Math.max(...sent.map(r=>r.wire)),
    input:total(sent.map(r=>r.usage),"input"),cached:total(sent.map(r=>r.usage),"cached"),
    output:total(sent.map(r=>r.usage),"output"),callMs:times,answer:summary.answer};
}
if(import.meta.main){
  const reports=process.argv.slice(2).map(review);
  assert(reports.length);
  for(const r of reports)console.log(JSON.stringify(r));
  const times=reports.flatMap(r=>r.callMs).sort((a,b)=>a-b);
  const sums=Object.fromEntries(["versions","invocations","firstDeliveries","retained","requests","wire","input","cached","output"]
    .map(k=>[k,total(reports,k)]));
  const medianMs=(times[Math.floor((times.length-1)/2)]+times[Math.floor(times.length/2)])/2;
  console.log(JSON.stringify({...sums,medianMs,cachedPercent:100*sums.cached/sums.input}));
}
