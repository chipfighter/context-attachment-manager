// Real isolated Codex app-server + local marketplace install + loopback Responses.
// Run: node spike/src/handoff-codex-probe.ts [--ws] [--discovery [--env-claims]]
// Only the model is scripted. Check receipt transport before any engine substitution.
// The copied plugin, private profile, logs and signing key are deleted on exit.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Duplex } from "node:stream";
import { gunzipSync, zstdDecompressSync } from "node:zlib";
import { AppServer } from "./appserver.ts";
import { text, testImages } from "./testkit.ts";
import { findCodexCli, runCodex } from "../../plugin/src/adapters/codex/codexcli.ts";
import { PLUGIN_ID, SERVER_NAME } from "../../plugin/src/adapters/codex/install.ts";
import { WsDecoder, wsFrame } from "../../plugin/src/core/engine/ws-frames.ts";
import { receiptKey, verifyReceipt } from "../../plugin/src/core/handoff/receipt.ts";
import { nativeSession } from "../../plugin/src/handoff-native.ts";
import { isEntryPoint } from "../../plugin/src/core/entry.ts";

type Json = Record<string, any>;
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
export async function runCodexProbe(ws = false, discovery = false, envClaims = false) {
  const base = resolve(tmpdir());
  const scratch = mkdtempSync(join(base, "cam-handoff-codex-"));
  try {
    return await probe(scratch, ws, discovery, envClaims);
  } finally {
    assert.equal(dirname(scratch),base);
    await rm(scratch,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  }
}

async function probe(scratch:string, ws:boolean, discovery:boolean, envClaims:boolean) {
  const cli = process.platform === "win32" ? "codex.exe" : findCodexCli();
  if (!cli) throw Error("Codex CLI unavailable");
  const root = resolve(import.meta.dirname, "../..");
  const [home, data, work, market, profile] = ["codex", "cam", "work", "market", "profile"].map(n => join(scratch, n));
  for (const path of [home, data, work, market, profile]) mkdirSync(path);
  const log = join(scratch, "mcp.jsonl");
  const proxy = "http://127.0.0.1:1";
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.keys(process.env)
    .filter(k => !/^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|PROGRAMFILES.*|OS|LANG)$/i.test(k)).map(k => [k, undefined]));
  Object.assign(env, {
    RUST_LOG:"warn", CODEX_HOME: home, CODEX_SQLITE_HOME: home, CAM_DATA_DIR: data, CAM_AUTO_UPDATE: "0", CAM_NO_ENGINE: "1",
    CODEX_MCP_NODE_PATH: process.execPath, HOME: profile, USERPROFILE: profile, LOCALAPPDATA: profile, APPDATA: profile,
    TMP: profile, TEMP: profile, TMPDIR: profile, HTTP_PROXY: proxy, HTTPS_PROXY: proxy, ALL_PROXY: proxy, NO_PROXY: "localhost,127.0.0.1",
    http_proxy: proxy, https_proxy: proxy, all_proxy: proxy, no_proxy: "localhost,127.0.0.1",
  });
  const system = {...process.env, ...env};
  cpSync(join(root, ".agents", "plugins"), join(market, ".agents", "plugins"), {recursive:true});
  cpSync(join(root, "plugin"), join(market, "plugin"), {recursive:true});
  const manifest = join(market, "plugin", ".mcp.json");
  const config = JSON.parse(readFileSync(manifest, "utf8"));
  const mcp = config.mcpServers[SERVER_NAME];
  mcp.env = {CAM_NO_ENGINE:"1", CAM_AUTO_UPDATE:"0", CAM_DATA_DIR:data, CODEX_HOME:home, CAM_HANDOFF_PROBE_LOG:log};
  if (discovery) mcp.env.CAM_HANDOFF_PROBE_DISCOVERY = "1";
  if (envClaims) mcp.env_vars.push("CODEX_THREAD_ID","CODEX_SESSION_ID","CODEX_TURN_ID");
  mcp.command = process.execPath;
  mcp.args = ["--import", new URL("./handoff-codex-observer.ts", import.meta.url).href, "./src/plugin-server.ts"];
  writeFileSync(manifest, JSON.stringify(config));
  for (const args of [["plugin", "marketplace", "add", market], ["plugin", "add", PLUGIN_ID]]) {
    const step = runCodex(cli, args, system);
    if (!step.ok) throw Error("Isolated Codex plugin installation failed");
  }
  const model = "gpt-6.2-sol";
  const summary: Json = { version: runCodex(cli, ["--version"], system).output.split("\n")[0], ws, cases: [] };

  const refs = ["REF-" + "a".repeat(24), "REF-" + "b".repeat(24)];
  const src = join(work, "synthetic.png");
  writeFileSync(src, testImages.blueCircle());
  const exec = (ids: string[], relay: boolean) => [
    'const t = ALL_TOOLS.find(t => t.name.endsWith("cam_view_image"));',
    'if (!t) throw Error("CAM missing");',
    'const r = await tools[t.name]({ids:' + JSON.stringify(ids) + '});',
    'for (const p of r.content) {',
    '  if (p.type === "image") image(p);',
    ...(relay ? ['  if (p.type === "text") text(p.text);'] : []),
    '}',
  ].join("\n");
  const cases = [
    {label:"forward-text", ids:[[refs[1],refs[0]]]},
    {label:"images-only", ids:[[refs[0]]]},
    {label:"parallel", ids:[[refs[0]],[refs[1]]]},
    {label:"next-turn", ids:[]},
    {label:"upload", ids:[]},
  ];
  function records(path: string): Json[] {
    return !existsSync(path) ? [] : readFileSync(path,"utf8").split(/\r?\n/).slice(0,-1).map(line => JSON.parse(line));
  }

  let threadId = "", count = 0, pending: Json = {};
  let failure: unknown;
  // Compare the host's namespace changes with actual Code Mode visibility.
  // A namespace can remain advertised after a process dies. Never infer liveness from it.
  function declarations(items:Json[]):string[] {
    const parts = items.flatMap(i=>i.type==="message" && i.role==="developer" ? i.content : []);
    const result:string[] = [];
    for (const {text} of parts) {
      if (typeof text!=="string") continue;
      for (const block of text.matchAll(/<tools>\n([\s\S]*?)\n<\/tools>/g)) {
        let action = "unknown";
        for (const line of block[1].split("\n")) {
          if (line==="Deferred tool namespaces:") action="initial";
          if (line==="Added deferred tool namespaces:") action="added";
          if (line==="Removed deferred tool namespaces:") action="removed";
          if (line==="- mcp__codex_attachment_manager") result.push(action);
        }
      }
    }
    return result;
  }
  function inspect(req:Json, headers:Json, meta:Json) {
    const events = records(log).slice(pending.start);
    const sessions = join(home,"sessions");
    const file = existsSync(sessions) && readdirSync(sessions,{recursive:true}).map(String).find(s=>s.endsWith(threadId+".jsonl"));
    const history = file ? records(join(sessions,file)) : [];
    const context = history.find(i=>i.type==="turn_context"&&i.payload.turn_id===meta.turn_id);
    const native = history.filter(i=>i.type==="response_item").map(i=>i.payload);
    const note = native.slice().reverse().find(i=>declarations([i]).length);
    const index = note?.content.findIndex((p:Json)=>p.text?.includes("mcp__codex_attachment_manager"));
    const raw = note?.internal_chat_message_metadata_passthrough;
    const info = raw?.content_item_metadata?.[index];
    const tools = [req.tools,req.input.filter((i:Json)=>i.type==="additional_tools").map((i:Json)=>i.tools)];
    return {
      events:events.map(e=>({event:e.event,keys:e.keys,meta:e.meta,thread:e.thread===digest(threadId)||!!e.paramsDigests?.includes(digest(threadId)),
        ...(e.cwd ? {work:e.cwd===digest(work)} : {})})),
      developer:declarations(req.input),nativeDeveloper:declarations(native),
      pluginActive: nativeSession("codex",threadId,home)?.turns.at(-1)?.cam === true,
      metadata:raw && {deferred:raw.content_item_kinds?.[index]==="tools.deferred_namespaces",
        toolSearch:info?.provenance?.type==="tool" && info.provenance.namespace==="tool_search", current:raw.turn_id===meta.turn_id},
      tools:JSON.stringify(tools).includes("cam_view_image"),
      disabledFlag:/disabled_plugin_ids|disabledPluginIds/.test(JSON.stringify([req,headers])),
      rolloutContext:!!context, rolloutDisabled:context?.payload.disabled_plugin_ids?.includes(PLUGIN_ID) ?? null,
    };
  }
  function respond(body: Buffer, headers: Json, emit: (event: Json) => void) {
    const req = JSON.parse(body.toString());
    const rid = "resp_" + ++count;
    const output: Json[] = [];
    emit({type:"response.created", response:{id:rid, model, status:"in_progress", output:[]}});
    if (req.generate !== false) {
      const fields = req.client_metadata ?? headers;
      const meta = JSON.parse(fields["x-codex-turn-metadata"] ?? "{}");
      assert(meta.thread_id===(pending.threadId ?? threadId));
      const requests = pending.requests;
      if (discovery && !requests.length) pending.before=inspect(req,headers,meta);
      requests.push({input:req.input, delta:!!req.previous_response_id, turn:meta.turn_id, bytes:body.length});
      if (requests.length === 1 && pending.scripts.length) {
        if (pending.label==="forward-text") {
          const tools = [req.tools,req.input.filter((i:Json)=>i.type==="additional_tools")];
          assert(JSON.stringify(tools).includes('"name":"exec"'),"Code Mode not advertised");
        }
        for (const input of pending.scripts) {
          const id = count + "_" + output.length;
          output.push({type:"custom_tool_call",namespace:"functions",name:"exec",id:"ctc_"+id,call_id:"call_"+id,input,status:"completed"});
        }
        pending.calls = output;
      } else {
        output.push({type:"message",role:"assistant",content:[{type:"output_text",text:"ACK",annotations:[]}],id:"msg_"+count,status:"completed"});
      }
      for (const [output_index,item] of output.entries()) {
        emit({type:"response.output_item.added",output_index,item:{...item,status:"in_progress",content:[]}});
        emit({type:"response.output_item.done",output_index,item});
      }
    }
    emit({type:"response.completed",response:{id:rid,model,status:"completed",output}});
  }
  const server = createServer(async (req,res) => {
    if (req.method !== "POST" || !req.url?.endsWith("/responses")) return void res.writeHead(404).end();
    try {
      assert(!ws, "unexpected HTTP fallback");
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      let body: Buffer = Buffer.concat(chunks);
      if (req.headers["content-encoding"]==="zstd") body=zstdDecompressSync(body);
      if (req.headers["content-encoding"]==="gzip") body=gunzipSync(body);
      res.writeHead(200,{"Content-Type":"text/event-stream"});
      respond(body,req.headers,e=>res.write("event: "+e.type+"\ndata: "+JSON.stringify(e)+"\n\n"));
      res.end();
    } catch (e) { failure ??= e; res.destroy(); }
  });
  const sockets = new Set<Duplex>();
  server.on("upgrade",(req,socket,head)=>{
    const key = req.headers["sec-websocket-key"];
    if (!ws || !key || !req.url?.endsWith("/responses")) return void socket.destroy();
    sockets.add(socket);
    socket.on("error",()=>socket.destroy());
    socket.once("close",()=>sockets.delete(socket));
    const accept = createHash("sha1").update(key+"258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: "+accept+"\r\n\r\n");
    const decoder = new WsDecoder({masked:true,deflate:false,maxBytes:4*1024*1024});
    const read = (chunk:Buffer) => {
      try {
        for (const {opcode,data} of decoder.push(chunk)) {
          if (opcode===8) return void socket.end(wsFrame(8,data,{masked:false}));
          if (opcode===9) socket.write(wsFrame(10,data,{masked:false}));
          if (opcode===1) respond(data,req.headers,e=>socket.write(wsFrame(1,Buffer.from(JSON.stringify(e)),{masked:false})));
        }
      } catch (e) { failure ??= e; socket.destroy(); }
    };
    socket.on("data",read);
    read(head);
  });
  await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
  const address = server.address();
  assert(address && typeof address !== "string");
  const url = "http://127.0.0.1:" + address.port;
  const args = [
    'model_provider="fixture"', 'model="'+model+'"', 'model_providers.fixture.name="fixture"',
    'model_providers.fixture.wire_api="responses"', 'model_providers.fixture.base_url="'+url+'/v1"',
    'openai_base_url="'+url+'/v1"', 'chatgpt_base_url="'+url+'"', 'model_providers.fixture.requires_openai_auth=false',
    'model_providers.fixture.supports_websockets='+ws, 'check_for_update_on_startup=false', 'analytics.enabled=false',
    'notify=[]', 'features.apps=false',
  ].flatMap(k=>["-c",k]);
  const serverRequests: string[] = [];
  const startApp = ()=>new AppServer(cli,args,env,join(scratch,"app.log"),method=>{serverRequests.push(method);return undefined;});
  let app = startApp();
  let deferred = "";
  try {
    if (discovery) {
      summary.envClaims=envClaims;
      for (const label of ["enabled","turn-disabled","global-disabled","resume-disabled"]) {
        if (label!=="enabled") {
          if (label==="global-disabled") {
            const cfg = join(home,"config.toml");
            const input = readFileSync(cfg,"utf8");
            assert.equal(input.match(/enabled = true/g)?.length,1);
            writeFileSync(cfg,input.replace("enabled = true","enabled = false"));
          }
          app=startApp();
        }
        const initial=records(log).length;
        await app.initialize({experimentalApi:true});
        const resumed=label==="resume-disabled";
        const started=await app.request(resumed?"thread/resume":"thread/start",{model,modelProvider:"fixture",cwd:work,approvalPolicy:"never",sandbox:"read-only",
          ...resumed ? {threadId:deferred} : {ephemeral:false}},15_000);
        threadId=started.thread.id;
        assert.equal(started.modelProvider,"fixture");
        const turns = label==="enabled" ? ["enabled","unchanged","off-after-on","on-again"] :
          label==="turn-disabled" ? ["turn-disabled","on-after-off"] : [label];
        for (const kind of turns) {
          pending = {label:kind,start:kind===label?initial:records(log).length,requests:[],calls:[],scripts:[
            'text(ALL_TOOLS.some(t=>t.name.endsWith("cam_view_image")) ? "enabled" : "disabled");'
          ]};
          const off = kind==="turn-disabled" || kind==="off-after-on";
          const {turn} = await app.request("turn/start",{threadId,disabledPluginIds:off?[PLUGIN_ID]:[],
            input:[text("Check the approved design.")],effort:"low"},15_000);
          const done=await app.waitFor(n=>n.method==="turn/completed"&&n.params.turn?.id===turn.id,25_000);
          if (failure) throw failure;
          assert.equal(done.params.turn.status,"completed");
          const result=pending.requests.at(-1).input.find((i:Json)=>i.type==="custom_tool_call_output" && i.call_id===pending.calls[0].call_id);
          const available = !off && label!=="global-disabled" && !resumed;
          assert.equal(result.output[1]?.text,available ? "enabled" : "disabled");
          const before = pending.before;
          assert.equal(before.pluginActive,available,kind+" current native turn");
          assert(before.rolloutContext && before.rolloutDisabled===off);
          const action = before.nativeDeveloper.at(-1);
          if (action) {
            assert(before.metadata?.deferred && before.metadata?.toolSearch);
            assert.equal(before.metadata?.current,kind!=="unchanged");
          }
          if (!ws || kind!=="unchanged") assert.equal(action,before.developer.at(-1));
          assert.equal(action==="initial" || action==="added",available);
          if (resumed) assert.equal(action,"removed");
          summary.cases.push({label:kind,available,...before});
        }
        if (!resumed) {
          if (label==="enabled") deferred=threadId;
          else await app.request("thread/archive",{threadId},5_000);
          threadId="";
          await app.stop(3000);
        }
      }
      return summary;
    }
    await app.initialize({experimentalApi:true});
    const started = await app.request("thread/start",{model,modelProvider:"fixture",cwd:work,approvalPolicy:"never",sandbox:"read-only",ephemeral:false},15_000);
    threadId = started.thread.id;
    assert.equal(started.modelProvider,"fixture");
    const status = await app.request("mcpServerStatus/list",{threadId});
    assert(status.data.some((s:Json)=>s.name===SERVER_NAME && s.tools?.cam_view_image),"Codex could not start the isolated CAM plugin");
    const key = receiptKey(data);
    const executions: Json[] = [];
    const banner = /^Script completed\nWall time [0-9.]+ seconds\nOutput:\n$/;
    for (const test of cases) {
      const relay = test.label!=="images-only";
      pending = {label:test.label,scripts:test.ids.map(ids=>exec(ids,relay)),requests:[],calls:[]};
      const input = [text("Check the approved design."), ...(test.label === "upload" ? [{type:"localImage",path:src}] : [])];
      const {turn} = await app.request("turn/start",{threadId,disabledPluginIds:[],input,effort:"low"},15_000);
      const done = await app.waitFor(n=>n.method==="turn/completed"&&n.params.turn?.id===turn.id,25_000);
      if (failure) throw failure;
      assert.equal(done.params.turn.status,"completed");
      const requests: Json[] = pending.requests;
      const calls: Json[] = pending.calls;
      const last = requests.at(-1)!;
      const group = last.input.filter((i:Json)=>calls.some(c=>c.call_id===i.call_id));
      const outputs = group.filter((i:Json)=>i.type==="custom_tool_call_output");
      const seen = records(log).filter(r=>r.turn===digest(turn.id));
      assert.equal(requests.length,test.ids.length ? 2 : 1);
      assert(requests.every(r=>r.turn===turn.id));
      assert.equal(seen.length,test.ids.length);
      assert.equal(outputs.length,test.ids.length);
      assert.equal(calls.length,test.ids.length);
      if (calls.length) {
        assert.equal(last.delta,ws);
        assert.deepEqual(group.map((i:Json)=>i.type),[
          ...ws ? [] : calls.map(()=>"custom_tool_call"), ...calls.map(()=>"custom_tool_call_output"),
        ]);
      }
      for (const [index,call] of calls.entries()) {
        const witness = seen.find(s=>s.item===call.id);
        assert(witness?.marker && witness.plugin===PLUGIN_ID);
        assert(witness.consistent && witness.thread===digest(threadId) && !witness.fork);
        if (!ws) assert.equal(group[index].id,call.id);
        const result = outputs[index];
        assert.equal(result.call_id,call.call_id);
        executions.push({call,result,turn:turn.id});
        if (!relay) {
          assert.match(result.output,banner);
          continue;
        }
        assert.deepEqual(result.output.map((p:Json)=>p.type),["input_text","input_text"]);
        assert.match(result.output[0].text,banner);
        const marker = result.output[1].text;
        assert(digest(marker)===witness.marker);
        assert.deepEqual(verifyReceipt(marker,key,"codex",threadId,turn.id,call.id),test.ids[index]);
        assert.equal(verifyReceipt(marker,key,"codex",threadId,turn.id,call.call_id),null);
      }
      if (test.label==="next-turn" && !last.delta) {
        assert(last.input.some((i:Json)=>i.id===executions[0].result.id),"expected retained historical tool output");
      }
      const images = requests.flatMap(r=>r.input.flatMap((i:Json)=>[i.content,i.output].flatMap(
        parts=>Array.isArray(parts) ? parts.filter((p:Json)=>p.type==="input_image") : [])));
      assert.equal(images.length,test.label==="upload" ? 1 : 0);
      const row = {label:test.label,requests:requests.length,delta:last.delta,bytes:requests.map(r=>r.bytes),
        mcp:seen.length,forwarded:relay ? calls.length : 0,images:images.length};
      summary.cases.push(row);
    }
    const sessions = join(home,"sessions");
    const file = readdirSync(sessions,{recursive:true}).map(String).find(s=>s.endsWith(threadId+".jsonl"));
    assert(file);
    const items = records(join(sessions,file)).filter(r=>r.type==="response_item").map(r=>r.payload);
    for (const {call,result,turn} of executions) {
      const stored = items.find(i=>i.id===call.id);
      assert.equal(stored?.call_id,call.call_id);
      assert(stored.internal_chat_message_metadata_passthrough?.turn_id===turn);
      const saved = items.find(i=>i.id===result.id);
      assert.equal(saved?.call_id,call.call_id);
      assert(JSON.stringify(saved.output)===JSON.stringify(result.output));
    }
    assert.equal(items.filter(i=>i.role==="user").flatMap(i=>i.content).filter(p=>p.type==="input_image").length,1);
    for (const label of ["disabled","side-chat"]) {
      const disabled = label==="disabled";
      const target = disabled ? threadId : (await app.request("thread/fork",{
        threadId, modelProvider:"fixture", ephemeral:true, excludeTurns:true, sandbox:"read-only", approvalPolicy:"never",
      },15_000)).thread.id;
      const script = disabled ? 'text(ALL_TOOLS.some(t=>t.name.endsWith("cam_view_image")) ? "enabled" : "disabled");'
        : exec([refs[0]],true);
      pending = {label,threadId:target,scripts:[script],requests:[],calls:[]};
      const {turn} = await app.request("turn/start",{threadId:target,disabledPluginIds:disabled ? [PLUGIN_ID] : [],
        input:[text("Review this design.")],effort:"low"},15_000);
      const done = await app.waitFor(n=>n.method==="turn/completed"&&n.params.turn?.id===turn.id,25_000);
      assert.equal(done.params.turn.status,"completed");
      const result = pending.requests.at(-1).input.find((i:Json)=>i.type==="custom_tool_call_output" && i.call_id===pending.calls[0].call_id);
      assert(result && !JSON.stringify(result).includes("CAM_REF_V1"));
      const seen = records(log).filter(r=>r.turn===digest(turn.id));
      if (disabled) {
        assert.equal(seen.length,0);
        assert(result.output[1]?.text==="disabled");
      } else {
        assert.equal(seen.length,1);
        assert(seen[0].fork && !seen[0].marker);
      }
      summary.cases.push({label,requests:pending.requests.length,mcp:seen.length,forwarded:0});
    }
    assert.deepEqual(serverRequests,[]);
    return summary;
  } catch (e) { throw failure ?? e; }
  finally {
    if (threadId) await app.request("thread/archive",{threadId},5_000).catch(()=>{summary.archiveFailed=true});
    await app.stop(3000);
    for (const socket of sockets) socket.destroy();
    server.closeAllConnections();
    server.close();
    assert(!summary.archiveFailed,"Could not archive the synthetic thread");
  }
}

if (isEntryPoint(import.meta.url)) console.log(JSON.stringify(await runCodexProbe(process.argv.includes("--ws"),
  process.argv.includes("--discovery"),process.argv.includes("--env-claims"))));
