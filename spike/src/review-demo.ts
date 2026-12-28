// node spike/src/review-demo.ts [--lang zh|en]
// Fully local, synthetic transcripts. No installation or provider account.
import assert from "node:assert/strict";
import { Handoff } from "../../plugin/src/handoff.ts";
import { systemLang } from "../../plugin/src/core/language.ts";
import type { Display } from "../../plugin/src/core/review/brief.ts";
import { makeReceipt } from "../../plugin/src/core/handoff/receipt.ts";
import { images, workspace, type Client } from "./visual-fixtures.ts";

const args=process.argv.slice(2);
if (args.length && (args.length!==2 || args[0]!=="--lang" || !["zh","en"].includes(args[1])))
  throw Error("node spike/src/review-demo.ts [--lang zh|en]");
const zh=(args[1] ?? systemLang())==="zh";
const say=(cn:string,en:string)=>zh ? cn : en;

async function demo() {
  using cleanup=new DisposableStack();
  const w=workspace({after:fn=>cleanup.defer(fn)});
  const engine=new Handoff(w.root,w.homes);
  const writer=w.client("codex");
  async function tell(c:Client,text:string,pictures:string[]=[]) {
    console.log("  "+text);
    c.ask(text,pictures);
    await engine.prepare(c.peer,c.json);
    c.finish();
  }

  console.log(say("离线演示 · 三张合成 PNG，两个模拟对话，无模型调用。","Offline demo · Three synthetic PNGs, two simulated conversations, no model calls."));
  console.log(say("\n对话一","\nConversation 1"));
  await tell(writer,say("审核页就定第二版。标题放大，按钮改成绿色，列表行距加宽。",
    "Use the second version of the review page. Make the title bigger, turn the button green and add more space between rows."),images);
  await tell(writer,say("标题已经放大了，这一项我确认完成了。","I've checked the larger title. That change is done."));

  const reader=w.client("codex");
  console.log(say("\n对话二 · 没有重新上传图片","\nConversation 2 · No uploads"));
  reader.ask(say("审核页最后定的是哪版？还剩哪些修改没做？再核对一下原图。",
    "Which version of the review page did we settle on? What edits are left? Check the original image."));
  console.log("  "+reader.list.at(-1)!.content[0].text);
  const reopened=new Handoff(w.root,w.homes);
  const offer=await reopened.prepare(reader.peer,reader.json);
  assert(offer && offer.valid?.());
  offer.delivered?.();
  const info:Display=JSON.parse(offer.brief.split("\n").at(-1)!);
  assert.equal(info.selected,2);
  assert.deepEqual(info.feedback.map(t=>t.status),["done","open","open"]);
  console.log(say("\n已选第","\nSelected version ") + info.selected + (zh?"版":""));
  for (const item of info.feedback)
    console.log("  "+(item.status==="done"?say("已完成","Done"):say("待处理","Open"))+"  "+item.text);

  const refs=info.images.map(i=>i.ref);
  assert.equal(refs.length,1);
  const receipt=makeReceipt(w.root,"codex",reader.session,reader.turn,refs,"ctc_demo")!;
  reader.add({type:"custom_tool_call",name:"exec",id:"ctc_demo",call_id:"demo",input:"cam_view_image"});
  const original=await reopened.prepare(reader.peer,reader.json);
  assert.deepEqual(original?.take(receipt,"demo",refs)?.map(r=>r.data),[images[1]]);
  console.log(say("  核对原图时只取回了第二版，字节与上传原件一致。",
    "  Only version 2 was retrieved. Its bytes match the original upload."));
  reader.finish();
}
await demo();
