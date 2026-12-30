// A cold, authenticated local round trip. Use the repository's loopback
// transport in an isolated child. No production routing or identity override.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import test from "node:test";
import { engineStartupMs } from "../../plugin/src/engine.ts";
import { projectProxyReady } from "./project-proxy-ready.ts";
import { callReviewedClaudeTool } from "../../plugin/src/mcp-claude.ts";
import { setHandoff } from "../../plugin/src/core/handoff/store.ts";
import { engineTestPort } from "./proxy-test-ports.ts";
import { workspace, choose, images, notes, inspect, question, tool, type Client } from "./visual-fixtures.ts";

type Json = Record<string, any>;
test("proxy restart, Codex → Claude → Codex, scoped controls and revocation during a thinking retry",
    { timeout: Math.max(30_000,2 * engineStartupMs() + 10_000) }, async t => {
  const w = workspace(t);
  const calls: {host:string; body:Json; raw:Buffer}[] = [];
  let rejectNext = false;
  const upstream = createServer(async (req, res) => {
    const buffers = [];
    for await (const part of req) buffers.push(part);
    const raw = Buffer.concat(buffers);
    const body = JSON.parse(raw.toString());
    calls.push({ host: req.headers.host!, body, raw });
    if (rejectNext) {
      rejectNext = false;
      setHandoff(w.root,false,w.project);
      res.writeHead(400,{"content-type":"application/json"});
      res.end(JSON.stringify({error:{message:"invalid thinking signature"}}));
    } else {
      res.writeHead(200,{"content-type":"application/json"});
      res.end("{}");
    }
  });
  upstream.listen(0,"127.0.0.1");
  await once(upstream,"listening");
  const upstreamPort = (upstream.address() as {port:number}).port;
  const port = await engineTestPort("handoff");
  const createEngine = () => spawn(process.execPath,[join(import.meta.dirname,"proxy-http-fixture.ts")],{
    env:{...process.env,CAM_DATA_DIR:w.root,CODEX_HOME:w.homes.codex,CODEX_SQLITE_HOME:w.homes.codex,
      CLAUDE_CONFIG_DIR:w.homes.claude,CAM_TEST_PROXY_PORT:String(port),CAM_TEST_UPSTREAM_PORT:String(upstreamPort),
      CAM_LANG:"zh",CAM_AUTO_UPDATE:"0",NO_PROXY:"*",no_proxy:"*"},
    windowsHide:true,stdio:"ignore",
  });
  let engine = createEngine();
  const ready = () => projectProxyReady(engine,port,w.root);
  const close = async () => {
    if(engine.exitCode !== null || engine.signalCode !== null) return;
    const ended = once(engine,"exit");
    engine.kill();
    await ended;
  };
  const base = "http://127.0.0.1:" + port;
  async function post(url:string, body:Json, headers:Record<string,string>={}) {
    const res=await fetch(url,{method:"POST",headers:{"content-type":"application/json",...headers},
      body:JSON.stringify(body),signal:AbortSignal.timeout(10_000)});
    const response=await res.text();
    assert.ok(res.ok,"unexpected loopback response "+res.status);
    return response && JSON.parse(response);
  }
  try {
    await ready();
    const a=w.client("codex"), b=w.client("claude");
    const panel={"x-cam-panel":"1"};
    const route=await post(base+"/__cam/routes",{platform:"claude",baseUrl:"https://api.anthropic.com"},panel);
    assert.equal(route.handoffVersion,1);
    const event = (event:string) => post(base+"/__cam/handoff",{session:b.session,event,promptId:b.turn},panel);
    const send = async (c:Client) => {
      if (c.host==="codex") await post(base+"/backend-api/codex/responses",c.json,{
        authorization:"Bearer synthetic","chatgpt-account-id":w.account.codex,
        "x-codex-turn-metadata":JSON.stringify({turn_id:c.turn,thread_id:c.session,turn_trigger:"composer",agent_path:"/root"}),
      });
      else await post(route.baseUrl+"/v1/messages?beta=true",c.json,{
        authorization:"Bearer sk-ant-oat01-synthetic","x-claude-code-session-id":c.session,"anthropic-version":"2023-06-01",
      });
      const request = calls.at(-1)!;
      assert.equal(request.host,c.host==="codex"?"chatgpt.com":"api.anthropic.com");
      return JSON.stringify(request.body);
    };
    a.ask(choose,images);
    await send(a);
    a.finish(notes);
    const endpoint = base + "/__cam/claude/fetch";
    const bind = {op:"bind", owner:b.session, session:b.session, call:"toolu_before_restart", ids:["IMG-001"]};
    const fetchAsClaude = (call:string, ids:string[]) => callReviewedClaudeTool("cam_view_image",{ids},
      {dataRoot:w.root,home:w.homes.claude},{CLAUDE_CODE_SESSION_ID:b.session},{"claudecode/toolUseId":call},port);
    for (const headers of [{"content-type":"application/json"}, {...panel,"content-type":"application/json",origin:base}]) {
      const blocked = await fetch(endpoint,{method:"POST",headers,body:JSON.stringify(bind)});
      assert.equal(blocked.status,403);
      await blocked.text();
    }
    await post(endpoint,bind,panel);
    await close();
    engine=createEngine();
    await ready();
    assert.equal((await fetchAsClaude(bind.call,bind.ids)).isError,true);
    b.ask(inspect);
    await event("prompt");
    const first=await send(b);
    assert.ok(!first.includes(images[1]));
    assert.match(first,/第二张最合适/);
    const ids=first.match(/REF-[a-f0-9]{24}/g)!;
    assert.equal(ids.length,3);
    const id="toolu_synthetic";
    const args={ids:[ids[1]]};
    await post(endpoint,{...bind,call:id,ids:args.ids},panel);
    const attempts = await Promise.all([fetchAsClaude(id,args.ids),fetchAsClaude(id,args.ids)]);
    assert.equal(attempts.filter(r=>!r.isError).length,1);
    const result = attempts.find(r=>!r.isError)!;
    b.add({role:"assistant",content:[{type:"tool_use",id,name:tool,input:args}],stop_reason:"tool_use"});
    b.add({role:"user",content:[{type:"tool_result",tool_use_id:id,content:result.content}]});
    const viewed=await send(b);
    assert.ok(viewed.includes(images[1]) && !viewed.includes(images[0]) && !viewed.includes(images[2]));
    assert.ok(!readFileSync(b.file,"utf8").includes(images[1]));
    b.finish();
    await event("end");
    b.ask("还是改用第一版，第二版不用了。");
    await event("prompt");
    const changed=await send(b);
    assert.ok(!changed.includes(images[1]));
    b.finish();
    await event("end");
    a.ask(question);
    const answer=await send(a);
    assert.match(answer,/改用第一版/);
    a.finish();
    b.ask(inspect);
    await event("prompt");
    rejectNext=true;
    const count=calls.length;
    const native = Buffer.from(JSON.stringify(b.json));
    const retried=await send(b);
    assert.equal(calls.length,count+2);
    assert.match(JSON.stringify(calls[count].body),/改用第一版/);
    assert.doesNotMatch(retried,/CAM 同项目|极光工作台|红色按钮/);
    assert.deepEqual(calls[count+1].raw,native);
    const logs=join(w.root,"proxy");
    for(const file of readdirSync(logs)) {
      const contents=readFileSync(join(logs,file),"utf8");
      for(const sensitive of [choose,images[0],ids[0],"极光工作台","sk-ant-oat01-synthetic","改用第一版"])
        assert.ok(!contents.includes(sensitive));
    }
  } finally {
    await close();
    upstream.closeAllConnections();
    await new Promise<void>(resolve=>upstream.close(()=>resolve()));
  }
});
