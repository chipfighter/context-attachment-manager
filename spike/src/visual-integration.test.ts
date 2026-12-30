// Offline proxy tests. Exercise the same route admission, active turn, MCP and
// final request builders as the two real hosts. Never connect to a model.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { IncomingHttpHeaders } from "node:http";
import { routeOf } from "../../plugin/src/proxy.ts";
import { Handoff } from "../../plugin/src/handoff.ts";
import { handoffPeer } from "../../plugin/src/handoff-scope.ts";
import { callClaudeTool } from "../../plugin/src/mcp-claude.ts";
import { rewriteClaudeBody } from "../../plugin/src/adapters/claude/engine.ts";
import { rewriteBody, rewriteCodexInput } from "../../plugin/src/adapters/codex/engine.ts";
import { WsTurn } from "../../plugin/src/adapters/codex/ws.ts";
import { registerRoute } from "../../plugin/src/core/routes.ts";
import { claudeSelectionDirOf, selectionDirOf } from "../../plugin/src/core/paths.ts";
import { makeReceipt } from "../../plugin/src/core/handoff/receipt.ts";
import { setHandoff } from "../../plugin/src/core/handoff/store.ts";
import { workspace, choose, images, inspect, notes, tool, type Client } from "./visual-fixtures.ts";

const codex = "/backend-api/codex/responses";
const headersFor = (c:Client):IncomingHttpHeaders => c.host === "codex" ? {
  authorization:"Bearer synthetic", "chatgpt-account-id":c.peer.account,
  "x-codex-turn-metadata": JSON.stringify({thread_id:c.session,turn_id:c.turn}),
} : {
  authorization:"Bearer sk-ant-oat01-synthetic", "x-claude-code-session-id":c.session,
  "anthropic-version":"2023-06-01",
};
function admit(c:Client,root:string) {
  const headers = headersFor(c);
  const url = c.host === "codex" ? codex : "/__cam/routes/" +
    registerRoute({platform:"claude",baseUrl:"https://api.anthropic.com"},root).id + "/v1/messages?beta=true";
  const route = routeOf(url,headers,root)!;
  const peer = handoffPeer(route,headers);
  assert.ok(peer);
  return {peer,route,headers};
}

test("first-party scope accepts a Claude subscription, not an API key, relay, alternate path or agent", t=>{
  const w = workspace(t);
  for (const host of ["claude","codex"] as const) {
    const c = w.client(host); c.ask(inspect);
    const {route,headers} = admit(c,w.root);
    for (const extra of [{authorization:"Bearer sk-ant-api03-synthetic"},{"x-api-key":"synthetic"},
      {authorization:undefined},{origin:"http://localhost"},host==="claude"?{"x-claude-code-agent-id":"child"}:{"x-codex-parent-thread-id":"child"}]) {
      assert.equal(handoffPeer(route,{...headers,...extra}),null);
    }
    for (const extra of [{host:"example.invalid"},{url:"/v1/alternate"},{protocol:"http:"},{port:8888}]) {
      assert.equal(handoffPeer({...route,...extra},headers),null);
    }
  }
});

async function upload(w:ReturnType<typeof workspace>,source:Client) {
  const engine = new Handoff(w.root,w.homes);
  source.ask(choose,images);
  if(source.host==="claude") engine.event({event:"prompt",session:source.session,promptId:source.turn});
  assert.equal(await engine.prepare(admit(source,w.root).peer,source.json),null);
  source.finish(notes);
}

test("Codex to Claude: first text-only message, ordered MCP pair, cache boundaries and clean next turn", async t=>{
  const w=workspace(t);
  await upload(w,w.client("codex"));
  const engine = new Handoff(w.root,w.homes);
  const c=w.client("claude");
  async function send() {
    const body = Buffer.from(JSON.stringify(c.json));
    const offer = await engine.prepare(admit(c,w.root).peer,c.json);
    const rewritten = rewriteClaudeBody(body,undefined,c.session,claudeSelectionDirOf(w.root),w.homes.claude,
      {},null,[],"zh",undefined,undefined,false,offer);
    if (offer) {
      const native = rewritten.attempts.at(-1)!;
      assert.equal(native.edited,false);
      assert.equal(native.report.handoff,undefined);
      assert.deepEqual(native.body,body);
    }
    return {offer,raw:rewritten.body.toString(),report:rewritten.report};
  }
  c.ask(inspect);
  assert.equal((await send()).offer,null,"requires native prompt id");
  engine.event({event:"prompt",session:c.session,promptId:c.turn});
  const first=await send();
  assert.ok(first.offer);
  assert.equal(first.report.handoff.images,0);
  const ids=first.raw.match(/REF-[a-f0-9]{24}/g)!;
  assert.equal(ids.length,3);
  const selected=[ids[1],ids[0]], id="toolu_test";
  const result=callClaudeTool("cam_view_image",{sessionId:c.session,ids:selected},
    {dataRoot:w.root,home:w.homes.claude},{CLAUDE_CODE_SESSION_ID:c.session},{"claudecode/toolUseId":id});
  assert.equal(result.content.length,1);
  assert.equal(result.content[0].type,"text");
  c.add({role:"assistant",content:[{type:"tool_use",name:tool,id,input:{ids:selected}}],stop_reason:"tool_use"});
  c.add({role:"user",content:[{type:"tool_result",tool_use_id:id,content:result.content,cache_control:{type:"ephemeral"}}]});
  const second=await send();
  assert.equal(second.report.handoff.images,2);
  const parts=JSON.parse(second.raw).messages.at(-1).content[0].content;
  assert.deepEqual(parts.filter((i:any)=>i.type==="image").map((i:any)=>i.source.data),[images[1],images[0]]);
  assert.ok(!readFileSync(c.file,"utf8").includes(images[1]));
  assert.ok(!second.raw.includes("CAM_REF_V1"));
  engine.event({event:"end",session:c.session,promptId:c.turn});
  assert.equal(second.offer!.valid!(),false);
  c.finish();
  c.ask("Answer OK.");
  engine.event({event:"prompt",session:c.session,promptId:c.turn});
  const next=await send();
  assert.ok(!next.raw.includes(images[1]));
  assert.equal(next.report.handoff,undefined);
  assert.equal(next.report.images,0);
});

for (const path of ["HTTP","stream","WS"]) test("Claude to Codex "+path+" preserves native prompt and consumes a single signed, paired tool result",async t=>{
  const w=workspace(t);
  await upload(w,w.client("claude"));
  const engine=new Handoff(w.root,w.homes);
  const c=w.client("codex");
  c.ask(inspect);
  const {peer}=admit(c,w.root);
  const sessionsDir=join(w.homes.codex,"sessions"),dir=selectionDirOf(w.root);
  const usage: number[][] = [];
  const wsInputBytes: number[] = [];
  const ws=new WsTurn({threadId:c.session,sessionsDir,dir,handoff:(_turn,json,delta)=>engine.prepare(peer,json,delta),
    onUsage: event => usage.push([event.requests,event.images,event.omitted,event.handoffImages,event.bytesReduced])});
  t.after(() => ws.close());
  async function send(delta=false) {
    const json=c.json;
    const body=Buffer.from(JSON.stringify(json));
    if(path==="WS") {
      const frame={...json,type:"response.create",client_metadata:{thread_id:c.session,turn_id:c.turn},
        ...delta?{previous_response_id:"resp_test",input:json.input.slice(-1)}:{}};
      const input = Buffer.from(JSON.stringify(frame));
      wsInputBytes.push(input.length);
      const prepared = await ws.prepare(input);
      // Production checks the source grant immediately before writing the frame.
      await ws.checkSelection();
      return prepared.data.toString();
    }
    const offer=await engine.prepare(peer,json);
    if (path==="HTTP") return rewriteBody(body,undefined,c.session,sessionsDir,dir,c.turn,null,undefined,{handoff:offer}).body.toString();
    rewriteCodexInput({json,text:body.toString()},c.session,sessionsDir,dir,c.turn,null,undefined,false,offer);
    return JSON.stringify(json);
  }
  const first=await send();
  const refs=first.match(/REF-[a-f0-9]{24}/g)!;
  assert.equal(refs.length,3);
  assert.ok(!first.includes(images[1]));
  const call={type:"custom_tool_call",name:"exec",id:"ctc_test",call_id:"call_test",input:"cam_view_image"};
  if(path==="WS") ws.observe(Buffer.from(JSON.stringify({type:"response.completed",response:{id:"resp_test",status:"completed",output:[call]}})));
  const marker=makeReceipt(w.root,"codex",c.session,c.turn,[refs[1]],call.id);
  c.add(call);
  c.add({type:"custom_tool_call_output",call_id:call.call_id,output:[{type:"input_text",text:marker}]});
  const second=await send(true);
  if (path==="WS") {
    const brief = [1,0,0,0,wsInputBytes[0]-Buffer.byteLength(first)];
    assert(brief[4]<0);
    assert.deepEqual(usage,[brief]);
    ws.observe(Buffer.from(JSON.stringify({type:"response.completed",response:{id:"resp_final",status:"completed"}})));
    assert.deepEqual(usage,[brief,[1,0,0,1,wsInputBytes[1]-Buffer.byteLength(second)]]);
  }
  assert.ok(second.includes(images[1]));
  assert.ok(!second.includes(images[0]));
  assert.ok(!second.includes("CAM_REF_V1"));
  assert.ok(!readFileSync(c.file,"utf8").includes(images[1]));
});

test("Codex must have a current native plugin declaration, not a mention in user text or an older enabled turn",async t=>{
  for(const variant of ["origin","remove","missing","disabled"]) {
    const w=workspace(t);
    await upload(w,w.client("claude"));
    const c=w.client("codex");
    c.ask(inspect);
    const lines=readFileSync(c.file,"utf8").trim().split("\n").map(s=>JSON.parse(s));
    const declared=lines.find(l=>l.payload.role==="developer");
    if(variant==="origin") declared.payload.internal_chat_message_metadata_passthrough.content_item_metadata[0].provenance.type="user";
    if(variant==="remove"){
      const removed=structuredClone(declared);
      removed.payload.content[0].text="<tools>\nRemoved deferred tool namespaces:\n- mcp__codex_attachment_manager\n</tools>";
      lines.splice(lines.indexOf(declared)+1,0,removed);
    }
    if(variant==="missing") lines.splice(lines.findIndex(l=>l.type==="turn_context"),1);
    if(variant==="disabled") lines.find(l=>l.type==="turn_context").payload.disabled_plugin_ids=["codex-attachment-manager@local"];
    writeFileSync(c.file,lines.map(l=>JSON.stringify(l)).join("\n")+"\n");
    assert.equal(await new Handoff(w.root,w.homes).prepare(c.peer,c.json),null,variant);
  }
});

test("missing identity, wrong actor, and switching off cannot leak even a description",async t=>{
  for(const which of ["missing","wrong","off"]) {
    const w=workspace(t);
    await upload(w,w.client("codex"));
    const c=w.client("claude");
    c.ask(inspect);
    const engine=new Handoff(w.root,w.homes);
    engine.event({event:"prompt",session:c.session,promptId:c.turn});
    if(which==="missing") writeFileSync(c.file,readFileSync(c.file,"utf8").split("\n").slice(1).join("\n"));
    if(which==="wrong") w.account.claude=w.account.codex;
    if(which==="off") setHandoff(w.root,false);
    assert.equal(await engine.prepare(c.peer,c.json),null);
  }
});
