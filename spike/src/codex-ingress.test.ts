import assert from "node:assert/strict";
import { globSync, mkdtempDisposableSync, openSync, closeSync, writeSync, readFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { rewriteCodexInput } from "../../plugin/src/adapters/codex/engine.ts";
import { codexHistoryLimit, codexRequestReader, type CheckOmissions } from "../../plugin/src/adapters/codex/request-reader.ts";
import { BodyTooLarge, readManagedBody, requestLimit } from "../../plugin/src/core/engine/request-body.ts";
import { encodeBody } from "../../plugin/src/core/engine/transport.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { capacityFixture } from "./eval-v20-capacity.ts";
import { THREAD } from "./testfixtures.ts";

const MiB=1024**2;
const body=(parts:Iterable<Buffer>)=>Readable.from(parts) as IncomingMessage;

test("explicit limits including the default value never create extra history space",()=>{
  const prev=process.env.CAM_MAX_BODY_MIB;
  try{
    delete process.env.CAM_MAX_BODY_MIB;
    assert.equal(codexHistoryLimit(requestLimit(true)),256*MiB);
    assert.equal(codexHistoryLimit(requestLimit(false)),0);
    for(const n of ["1","256"," 0256 ","512","invalid"]){
      process.env.CAM_MAX_BODY_MIB=n;
      assert.equal(codexHistoryLimit(requestLimit(true)),0);
    }
  }finally{
    if(prev===undefined)delete process.env.CAM_MAX_BODY_MIB;
    else process.env.CAM_MAX_BODY_MIB=prev;
  }
});

test("a plain stream never borrows from the image budget, even on corrupt compressed input",async()=>{
  const raw=Buffer.alloc(5*MiB+1,32);
  for(const encoding of ["identity","gzip","br","zstd"]){
    const wire=encodeBody(raw,encoding);
    await assert.rejects(readManagedBody(body([wire]),encoding,raw.length-1,()=>{},
      ()=>codexRequestReader("",THREAD,null,true),MiB),BodyTooLarge);
  }
  await assert.rejects(readManagedBody(body([Buffer.alloc(7*MiB)]),"gzip",5*MiB,()=>{},
    ()=>codexRequestReader("",THREAD,null,true),3*MiB),BodyTooLarge);
  const reader=codexRequestReader("",THREAD,null,true);
  assert.throws(()=>reader.write(Buffer.from([0xff])));
  const numeric=codexRequestReader("",THREAD,null,true);
  numeric.write(Buffer.from('{"bad":1e999}'));
  assert.throws(()=>numeric.finish());
});

test("only verified, actually omitted occurrences qualify for a larger streamed input",async()=>{
  using root=mkdtempDisposableSync(join(tmpdir(),"cam-entry-test-"));
  const {ctx,append,input}=capacityFixture(root.path,512);
  for(let n=0;n<27;n++)append();
  const {sessionsDir,turnId,dir}=ctx;
  const limit=25*MiB;
  const raw=Buffer.from(JSON.stringify({input,note:'📑 "image_url": mock:123'}));
  const more=raw.length-limit;
  assert.ok(more>0 && more<3*MiB);
  async function parse(parts:Buffer[],allowance=more,encoding="identity"){
    const reader=codexRequestReader(sessionsDir,THREAD,null,true);
    const r=await readManagedBody(body(parts),encoding,limit,()=>{},()=>reader,allowance);
    assert.ok(r.streamed && r.historyRequired);
    return {reader,r};
  }
  await assert.rejects(parse([raw],more-1),BodyTooLarge);
  const {reader,r}=await parse([raw.subarray(0,limit-3),raw.subarray(limit-3,limit+2),raw.subarray(limit+2)]);
  assert.equal(r.historyRequired,more);
  const original=r.parsed.json.input;
  function check(required=more){
    return reader.check(original,required);
  }
  function rewrite(verify:CheckOmissions){
    const json={input:original};
    const {report}=rewriteCodexInput({json,text:r.parsed.text},THREAD,sessionsDir,dir,turnId,null,
      undefined,false,null,verify);
    return {json,report};
  }
  const proof=check();
  assert.throws(()=>proof.assertApproved(),BodyTooLarge);
  let replay!:Parameters<CheckOmissions>;
  const {json,report}=rewrite((...args)=>{replay=args;proof.verify(...args);});
  proof.assertApproved();
  assert.equal(report.replaced.length,20);
  assert.ok(Buffer.byteLength(JSON.stringify(json))<limit);
  assert.deepEqual(json.input.at(-1).output.at(-1),input.at(-1)!.output[0]);
  const [index,refs,replaced]=replay;
  // The early buffered part of the stream and the seven working frames
  // cannot subsidize this body. Exactly five deferred frames were removed.
  const exact=refs.slice(15,20).reduce((n,f)=>n+f.base64Chars,0);
  check(exact).verify(...replay);
  assert.throws(()=>check(exact+1).verify(...replay),BodyTooLarge);
  // Even a trial cannot use a protected frame as an omitted screenshot.
  const protectedIndex={...index,nativeVideoKeys:new Set([refs[15].key])};
  assert.throws(()=>check(exact).verify(protectedIndex,refs,replaced,[],"trial"),BodyTooLarge);
  assert.throws(()=>check(exact).verify(index,refs,replaced,[refs[15]]),BodyTooLarge);
  assert.throws(()=>check(exact).verify(index,refs,replaced,[{...refs[0],key:"new-pin"}]),BodyTooLarge);
  assert.throws(()=>check().verify({...index,requestAmbiguous:true},refs,replaced,[]),BodyTooLarge);
  assert.throws(()=>check().verify(index,[...refs,refs[0]],replaced,[]),BodyTooLarge);
  assert.throws(()=>check().verify(index,refs,[...replaced,replaced[0]],[]),BodyTooLarge);
  assert.throws(()=>check().verify(index,refs.map((v,i)=>i===16?{...v,mime:"image/jpeg"}:v),replaced,[]),BodyTooLarge);
  const at="2026-09-24T10:00:00Z";
  writeSelection({threadId:THREAD,auto:true,autoSince:at,unchecked:{},
    pinned:Object.fromEntries(refs.map((ref,i)=>[ref.key,{id:index.images[i].id,at}]))},dir);
  assert.throws(()=>rewrite(check().verify),BodyTooLarge);
  writeSelection({threadId:THREAD,auto:false,autoSince:at,unchecked:{}},dir);
  assert.throws(()=>rewrite(check().verify),BodyTooLarge);

  // Force a matching URL into metadata and a repeated top-level field.
  const extra=Buffer.from(',"meta":'+JSON.stringify(input.at(-1)!.output[0])+'}');
  const fake=await parse([raw.subarray(0,-1),extra],more+extra.length);
  assert.throws(()=>fake.reader.check(fake.r.parsed.json.input,more).verify(...replay),BodyTooLarge);
  const duplicate=await parse([raw.subarray(0,-1),Buffer.from(',"note":0}')],more+64);
  assert.throws(()=>duplicate.reader.check(duplicate.r.parsed.json.input,more),BodyTooLarge);
  const zipped=await parse([encodeBody(raw,"zstd")],more,"zstd");
  zipped.reader.check(zipped.r.parsed.json.input,more).verify(...replay);

  // Change the underlying file without changing its length after approval.
  const file=join(sessionsDir,globSync("**/*.jsonl",{cwd:sessionsDir})[0]);
  const field=input[34].output[0].image_url;
  const offset=readFileSync(file).indexOf(field);
  assert.ok(offset>0);
  const fd=openSync(file,"r+");
  try{writeSync(fd,Buffer.from(field[99]==="A"?"B":"A"),0,1,offset+99);}
  finally{closeSync(fd);}
  assert.throws(()=>check().verify(...replay),BodyTooLarge);
});
