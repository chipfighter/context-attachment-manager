import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BodyTooLarge } from "../../plugin/src/core/engine/request-body.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { readLargeReplay, type CheckOmissions } from "../../plugin/src/adapters/codex/request-reader.ts";
import { rewriteWsPayload } from "../../plugin/src/adapters/codex/ws-input.ts";
import { capacityFixture } from "./codex-capacity-fixture.ts";
import { ingressWS } from "./codex-ws-ingress-fixture.ts";

const base = 110*1024;
const bytes = (items: Record<string, any>[]) => Buffer.from(JSON.stringify({ type:"response.create", input:items }));

test("the managed bridge separates client and rewritten replay limits",async()=>{
  const result=await ingressWS(false);
  assert(result.first.decoded! <= 1024**2);
  assert.equal(result.absolute.forwarded,0);
  assert.equal(result.locked.forwarded,0);
  assert.deepEqual(result.first.ids,["s3","s4","s5","s6"]);
});

test("oversize WS needs proof of real, recoverable omissions at the identical call and image part",()=>{
  using root=mkdtempDisposableSync(join(tmpdir(),"cam-tight-ws-verify-"));
  const {ctx,append,input}=capacityFixture(root.path);
  for(let i=0;i<9;i++)append();
  const data=bytes(input);
  const parsed=readLargeReplay(data,ctx.sessionsDir,ctx.threadId,base);
  let evidence: Parameters<CheckOmissions> | undefined;
  const result=rewriteWsPayload(parsed.json,{...ctx,fullLimit:base,stageReplay:()=>{},
    checkOmissions:(...args)=>{evidence=args;parsed.check.verify(...args);}});
  assert(result.ok && evidence);
  parsed.check.assertApproved();
  assert.equal(result.report.replayOmitted,3);
  assert(Buffer.byteLength(JSON.stringify(result.json))<=base);
  const [index,refs,removed] = evidence;
  const verify=(custom:Parameters<CheckOmissions>[1])=>parsed.check.verify(index,custom,removed,[]);
  const first = refs[0], original = parsed.json.input[first.item];
  const callId=original.call_id;
  original.call_id="another";
  assert.throws(()=>verify(refs),BodyTooLarge);
  original.call_id=callId;
  assert.throws(()=>verify([{...first,part:1},...refs.slice(1)]),BodyTooLarge);
  assert.throws(()=>verify([{...first,contentId:refs[1].contentId},...refs.slice(1)]),BodyTooLarge);
  assert.throws(()=>verify(refs.concat(first)),BodyTooLarge);
  const another=readLargeReplay(data,ctx.sessionsDir,ctx.threadId,base);
  // Sufficiently many known bytes is not sufficient by itself. Enforce
  // the user's current selection when the final payload is available.
  writeSelection({threadId:ctx.threadId,auto:true,unchecked:{},pinned:Object.fromEntries(index.images.map(im=>
    [im.key,{id:im.id,at:"2026-09-24T10:00:00Z"}]))},ctx.dir);
  const denied = rewriteWsPayload(another.json,{...ctx,fullLimit:base,stageReplay:()=>{},
    checkOmissions:another.check.verify});
  assert(!denied.ok);
  assert.throws(()=>another.check.assertApproved(),BodyTooLarge);
});

test("unmatched images, duplicate keys, metadata, large plain text and partial first fields cannot earn credit",()=>{
  using root=mkdtempDisposableSync(join(tmpdir(),"cam-tight-ws-deny-"));
  const {ctx,append,input}=capacityFixture(root.path);
  for(let i=0;i<8;i++)append();
  const read=(buf:Buffer)=>readLargeReplay(buf,ctx.sessionsDir,ctx.threadId,base);
  assert.throws(()=>read(bytes([{type:"message",content:"x".repeat(base)}])),BodyTooLarge);
  assert.throws(()=>read(Buffer.alloc(2*base+1)),BodyTooLarge);
  assert.throws(()=>read(Buffer.from('{"input":[],"padding":"'+ "x".repeat(base)+'"}')),BodyTooLarge);
  const malformed=Buffer.from('{"input":[],"type":"response.create","input":'+JSON.stringify(input)+'}');
  assert.throws(()=>read(malformed),BodyTooLarge);
  const meta=read(Buffer.from(JSON.stringify({type:"response.create",input,metadata:input.at(-1)!.output[0]})));
  assert(!rewriteWsPayload(meta.json,{...ctx,fullLimit:base,stageReplay:()=>{},checkOmissions:meta.check.verify}).ok);
  assert.throws(()=>meta.check.assertApproved(),BodyTooLarge);
  const unknown=structuredClone(input);
  for(const item of unknown) if(item.output) item.output[0].image_url=item.output[0].image_url.replace("iVBOR", "XXBOR");
  assert.throws(()=>read(bytes(unknown)),BodyTooLarge);
  assert.throws(()=>read(bytes([{type:"message",content:[{type:"input_image",
    image_url:"data:image/png;base64,"+"A".repeat(base)}]}])),BodyTooLarge);
});
