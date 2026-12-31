// Real app-only stdio responses, temporary project and listener. The model
// trial always stays off here. No model, browser or service is needed.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { mkdirSync, mkdtempDisposableSync, realpathSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { startThread } from "./testfixtures.ts";
import { videoEdges } from "../transport/media-video-fixture.ts";
import { VideoStore } from "../../plugin/src/core/media/video-store.ts";
import { MediaStore } from "../../plugin/src/core/media/store.ts";
import { previewVideo } from "../../plugin/src/core/media/video-decode.ts";
import { codexProject } from "../../plugin/src/adapters/codex/media-scope.ts";
import { panelVideoAsync } from "../../plugin/src/adapters/codex/video-panel.ts";
import { bindThread } from "../../plugin/src/adapters/codex/binding.ts";
import { bindingsDirOf } from "../../plugin/src/core/paths.ts";

const skip=process.env.CAM_TEST_VIDEO!=="1"||!["win32","linux"].includes(process.platform);
type Json=Record<string,any>;
test("a model, a switched panel or an unbound caller cannot supply a video owner",async()=>{
  const threadId=randomUUID();
  for(const meta of [undefined,{}, {threadId,sessionId:randomUUID()},{threadId,"x-codex-turn-metadata":{}},
    {threadId,itemId:"call"},{threadId,parent_thread_id:threadId},{threadId,agent_path:"/root/child"},
    {threadId,history_base:{thread_id:threadId}},{threadId,turn_trigger:"composer_predictions"}]) {
    const reply=await panelVideoAsync("unused","unused",{action:"list"},meta);
    assert(reply.isError && reply._meta.video.reason==="denied");
  }
  assert((await panelVideoAsync("unused","unused",{action:"list",threadId},{threadId})).isError);
  using dir=mkdtempDisposableSync(join(tmpdir(),"cam-video-bind-"));
  bindThread(threadId,randomUUID(),bindingsDirOf(dir.path));
  assert.equal((await panelVideoAsync(dir.path,dir.path,{action:"list"},{threadId}))._meta.video.reason,"denied");
});

test("an authorized local panel saves, compares and replays old MP4s without exposing them to model content",
  {skip,timeout:90000},async()=>{
    using temp=mkdtempDisposableSync(join(realpathSync.native(tmpdir()),"cam-v-panel-"));
    const root=join(temp.path,"state"),home=join(temp.path,"home"),cwd=join(temp.path,"project");
    mkdirSync(cwd);
    const first=randomUUID(),second=randomUUID(),account=randomUUID(),user=randomUUID();
    for(const id of [first,second])startThread(join(home,"sessions"),id,{session_id:id,source:"cli",cwd,
      account_scoped:true,creator_account_id:account,creator_user_id:user});
    const project=codexProject(home,first);
    using audio=new MediaStore(root);
    audio.grant(project);
    const child=spawn(process.execPath,[join(import.meta.dirname,"../../plugin/src/plugin-server.ts")],{
      windowsHide:true,env:{...process.env,CAM_DATA_DIR:root,CODEX_HOME:home,CAM_HOST:"codex",CAM_NO_ENGINE:"1",
        CAM_AUTO_UPDATE:"0",CAM_VIDEO_TRIAL:"0",CAM_AUDIO_WS:"0"},
    });
    const exit=once(child,"exit");
    try{
      const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
      let seq=0;
      async function rpc(method:string,params:Json={}){
        child.stdin.write(JSON.stringify({jsonrpc:"2.0",id:++seq,method,params})+"\n");
        const item=await lines.next();
        assert(!item.done);
        const reply=JSON.parse(item.value);
        assert.equal(reply.id,seq);
        assert(!reply.error);
        return reply.result as Json;
      }
      const call=async(args:Json,id=first,meta:Json={})=>{
        const r=await rpc("tools/call",{name:"cam_video_panel",arguments:{lang:"zh",...args},_meta:{threadId:id,...meta}});
        assert.deepEqual(r.content,[]);
        assert(!r.structuredContent);
        return r._meta.video as Json;
      };
      const tools=async()=> (await rpc("tools/list")).tools as Json[];
      await rpc("initialize");
      assert(!(await tools()).some(t=>t.name==="cam_video_panel"||t.name==="cam_view_clip"));
      using store=new VideoStore(root);
      store.grant(project);
      const list=await tools();
      assert.deepEqual(list.find(t=>t.name==="cam_video_panel")?._meta.ui.visibility,["app"]);
      assert(!list.some(t=>t.name==="cam_view_clip"));
      const panel=await rpc("tools/call",{name:"cam_panel",arguments:{lang:"zh"},_meta:{threadId:first}});
      assert.equal(panel.structuredContent.videoPanel,true);
      const file="timeline.mp4", path=join(cwd,file), {vfr,multi}=videoEdges();
      writeFileSync(path,vfr);
      assert.equal((await call({action:"capture",file},first,{"x-codex-turn-metadata":{thread_id:first}})).reason,"denied");
      assert.equal(store.status(project).versions,0);
      const saved=await call({action:"capture",file});
      assert(saved.active && saved.versions.length===1);
      const old=saved.versions[0];
      assert.equal(old.frames,16);
      writeFileSync(path,multi);
      const current=await call({action:"capture",file});
      assert.equal(current.versions.length,2);
      assert.equal(current.versions[0].tracks.length,2);
      assert.equal((await call({action:"capture",file})).versions.length,2);
      const preview=await call({action:"preview",id:old.id,time:0.35});
      const ref=previewVideo(vfr,0.35);
      assert.equal(preview.time,ref.time);
      assert.equal(preview.url,"data:image/png;base64,"+ref.data.toString("base64"));
      assert.equal((await call({action:"play",id:old.id})).url,"data:video/mp4;base64,"+vfr.toString("base64"));
      assert.deepEqual((await call({action:"list"},second)).versions,[]);
      assert.equal((await call({action:"play",id:old.id},second)).reason,"changed");
      assert.equal((await call({action:"list",threadId:first},second)).reason,"denied");
      store.revoke(project);
      assert.equal((await call({action:"play",id:old.id})).reason,"denied");
      assert(audio.access(project));
      assert(readFileSync(path).equals(multi));
    }finally{
      child.stdin.end();
      await exit;
    }
  });
