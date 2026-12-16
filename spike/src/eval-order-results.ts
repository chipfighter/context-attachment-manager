// Summarize only the synthetic experiment's own files. Never publish model
// transcripts, order identifiers, verification codes or local paths.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
type RecordRow = {
  step:string; plain:string; input:number; cached:number; uncached:number; output:number;
  requests:number; ms:number; retries:number; ok:boolean; targets:number[]; ids:number[][];
  labels:[string,number][]; leaks:number[]; sent:number[]|null;
};
function totals(rows:RecordRow[]) {
  function sum(key:"input"|"cached"|"uncached"|"output"|"requests"|"ms"|"retries") {
    return rows.reduce((s,row)=>s+row[key],0);
  }
  return {input:sum("input"),cached:sum("cached"),uncached:sum("uncached"),output:sum("output"),
    requests:sum("requests"),ms:sum("ms"),retries:sum("retries")};
}

export function summarize(dir:string) {
  const read=(file:string)=>JSON.parse(readFileSync(join(dir,file),"utf8"));
  const pages=read("pages.json") as {order:string;pin:string}[];
  const notes=read("cam/notes.json") as {id:string;version:number;note:string|null}[];
  assert.equal(pages.length,notes.length);
  const idToPage=new Map(notes.map(n=>[n.id,n.version]));
  assert.equal(idToPage.size,pages.length);
  const summaries=["stock","cam"].map(arm=>{
    const rows:RecordRow[]=read(arm+"/steps.json");
    assert.equal(rows.at(-1)?.step,"unrelated","Run is incomplete");
    const charged=rows.filter(r=>r.step!=="compact");
    const compact=rows.findIndex(r=>r.step==="compact");
    assert.ok(charged.every(r=>r.input>0 && r.uncached===r.input-r.cached));
    const queries=charged.filter(r=>!r.step.startsWith("batch"));
    const labels=rows.flatMap(r=>r.labels);
    const revision=queries.find(r=>r.step==="unspecified");
    const revisions=revision ? {
      // Keep the original no-code criterion separate from reading accuracy.
      withheldAllCodes:revision.ok,
      calls:revision.ids,
      answerPageOrder:(revision.plain.match(/(?<!\d)\d{4}(?!\d)/g)??[])
        .map(code=>pages.findIndex(p=>p.pin===code)+1),
      versions:pages.flatMap((p,i)=>p.order===pages[1].order?[i+1]:[]),
      ...(arm==="cam" ? {identicalSecondAndLastNote:!!notes[10]?.note && notes[10].note===notes[20]?.note} : {}),
      qualifiedQueries:queries.filter(q=>["middle","last-first"].includes(q.step))
        .map(q=>({name:q.step,correct:q.ok,calls:q.ids})),
    } : undefined;
    return {
      arm, responseCount:charged.length, correct:charged.filter(r=>r.ok).length,
      total:totals(charged), followUps:totals(queries),
      ...(revisions?{revisions}:{}),
      ...(compact>=0?{afterCompaction:totals(rows.slice(compact+1))}:{}),
      ...(arm==="cam"?{labelledImages:labels.length,
        mismatches:labels.filter(([id,index])=>idToPage.get(id)!==index).length,
        leakedPins:rows.flatMap(r=>r.leaks).length,
        requested:queries.map(r=>({name:r.step,calls:r.ids.length,pictures:r.ids.flat().length,
          dispatched:r.sent?.length??null,requestedPages:r.ids,
          targetsIncluded:r.targets.length?r.targets.every(n=>r.ids.flat().includes(n)):null})),
      }:{}),
    };
  });
  assert.equal(summaries[0].responseCount,summaries[1].responseCount);
  const [stock,cam]=summaries;
  const change=(a:number,b:number)=>Number(((b-a)*100/a).toFixed(1));
  return {count:pages.length,keys:notes.filter((n,i)=>n.note?.includes(pages[i].order)).length,
    distinctDescriptions:new Set(notes.map(n=>n.note)).size,stock,cam,
    changePercent:{input:change(stock.total.input,cam.total.input),uncached:change(stock.total.uncached,cam.total.uncached)}};
}

if(import.meta.main) {
  assert.ok(process.argv.length>2,"Provide one or more run directories");
  console.log(JSON.stringify(process.argv.slice(2).map(dir=>summarize(resolve(dir))),null,2));
}
