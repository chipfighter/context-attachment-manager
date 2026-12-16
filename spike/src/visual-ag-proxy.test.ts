// Both real engine listeners talk to synthetic loopback responses only.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { gzipSync, gunzipSync } from "node:zlib";
import test from "node:test";
import { agFetchName } from "../../plugin/src/adapters/protocols/gemini/handoff.ts";
import { ANTIGRAVITY_GOOGLE_ENDPOINT, registerRoute, routeBaseUrl } from "../../plugin/src/core/routes.ts";
import { engineHealth } from "../../plugin/src/engine.ts";
import { callPlatformTool } from "../../plugin/src/mcp-core.ts";
import { engineTestPort } from "./proxy-test-ports.ts";
import { agFixture, googleHeaders, googleRoute, profile } from "./visual-antigravity-fixtures.ts";
import { choose, images, inspect, notes, question, workspace } from "./visual-fixtures.ts";

test("App handoff over both engine listeners, buffered and streamed, with no images in later requests", {timeout:45_000},async t=>{
  const w=workspace(t), a=agFixture(w), c=w.client("codex");
  let sent:any;
  const server=createServer(async (req,res)=>{
    const chunks:Buffer[]=[];
    for await (const b of req) chunks.push(b);
    const body=Buffer.concat(chunks);
    sent=JSON.parse((req.headers["content-encoding"]==="gzip"?gunzipSync(body):body).toString());
    const response=req.url==="/v1internal:loadCodeAssist"?profile():Buffer.from("{}");
    res.writeHead(200,{"content-type":"application/json","content-encoding":"gzip"});res.end(gzipSync(response));
  });
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const port=await engineTestPort("agHandoff");
  const engine=spawn(process.execPath,[join(import.meta.dirname,"proxy-http-fixture.ts")],{
    windowsHide:true,stdio:"ignore",env:{...process.env,CAM_DATA_DIR:w.root,GEMINI_HOME:a.home,CODEX_HOME:w.homes.codex,
      CLAUDE_CONFIG_DIR:join(w.root,"absent"),CAM_TEST_PROXY_PORT:String(port),CAM_TEST_UPSTREAM_PORT:String((server.address() as any).port),
      CAM_LANG:"en",NO_PROXY:"*",no_proxy:"*",CAM_AUTO_UPDATE:"0"}
  });
  try {
    for (let i=0;i<50 && (await engineHealth(port,400,undefined,w.root))?.pid!==engine.pid;i++) await sleep(100);
    const route=registerRoute({platform:"antigravity",baseUrl:ANTIGRAVITY_GOOGLE_ENDPOINT},w.root);
    const base=routeBaseUrl(port,route.id).replace("localhost","127.0.0.1");
    async function post(url:string,body:any,headers:Record<string,string>=googleHeaders) {
      const res=await fetch(url,{method:"POST",headers:{"content-type":"application/json","content-encoding":"gzip",...headers},
        body:gzipSync(JSON.stringify(body)),signal:AbortSignal.timeout(10000)});
      assert.equal(res.status,200);
      await res.text();
      return sent;
    }
    const codex=()=>post("http://127.0.0.1:"+port+"/backend-api/codex/responses",c.json,{
      authorization:"Bearer synthetic","chatgpt-account-id":w.account.codex,
      "x-codex-turn-metadata":JSON.stringify({turn_id:c.turn,thread_id:c.session})});
    const ask=(large=false)=>post(base+googleRoute.url,{...a.json,...large?{padding:"b".repeat(5*1024**2)}:{}});
    await post(base+"/v1internal:loadCodeAssist",{});
    c.ask(choose,images);await codex();c.finish(notes);
    a.ask(question);
    const text=JSON.stringify((await ask()).request.contents);
    assert.ok(text.includes("第二张最合适"));
    assert.doesNotMatch(text,/REF-|inlineData/);
    a.finish();a.ask(inspect);
    const first=(await ask(true)).request.contents;
    const ids=(JSON.stringify(first).match(/REF-[a-f0-9]{24}/g)??[]).slice(1,2);
    assert.equal(ids.length,1);
    const marker=callPlatformTool("antigravity","cam_view_image",{ids},w.root,{
      "antigravity.google/conversation_id":a.session,"antigravity.google/root_conversation_id":a.session}).content[0].text;
    a.call(agFetchName,{ids},marker);
    for (const large of [false,true]) {
      const out=await ask(large);
      assert.equal(out.request.contents.at(-1).parts[0].functionResponse.parts[0].inlineData.data,images[1]);
      assert.equal(out.padding?.length,large?5*1024**2:undefined);
    }
    a.finish();
    a.ask("Actually, use the first version instead.");
    await ask();a.finish();
    c.ask(question);
    assert.ok(JSON.stringify((await codex()).input).includes("use the first version instead"));
    c.finish();
    a.ask("Reply OK");
    const unrelated=JSON.stringify((await ask()).request.contents);
    assert.doesNotMatch(unrelated,/inlineData|第二张最合适|CAM design history/);
    a.finish();
  } finally {
    if(engine.exitCode===null && !engine.signalCode) {const done=once(engine,"exit");engine.kill();await done;}
    server.close();server.closeAllConnections();
  }
});
