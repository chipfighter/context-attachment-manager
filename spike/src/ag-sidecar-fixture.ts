// One-shot test driver launched by Antigravity App in the synthetic project.
// Only the App can create its real sessions and submit user turns here.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
const [dir, executable, project]=process.argv.slice(2);
if (!project || process.env.ANTIGRAVITY_PROJECT_ID !== project || !process.env.ANTIGRAVITY_LS_ADDRESS ||
    dir !== process.env.USERPROFILE || process.env.GEMINI_HOME !== join(dir,".gemini")) throw Error("isolated App required");

function publish(file:string, value:unknown) {
  writeFileSync(join(dir,file+".tmp"),JSON.stringify(value));
  renameSync(join(dir,file+".tmp"),join(dir,file));
}
function run(...args:string[]) {
  const result=spawnSync(executable,["agentapi",...args],{encoding:"utf8",windowsHide:true,timeout:35_000});
  if (result.status!==0) throw Error("App command failed");
  const data=JSON.parse(result.stdout);
  if (!data.response || data.error) throw Error("App rejected the turn");
  return data.response;
}

let session="";
publish("ready",true);
for (let i=1;i<=10;i++) {
  const path=join(dir,"ask-"+i);
  let remaining=2400;
  while(!existsSync(path)) {
    if (existsSync(join(dir,"stop")) || !remaining--) process.exit(0);
    await sleep(200);
  }
  try {
    const {prompt,fresh}=JSON.parse(readFileSync(path,"utf8"));
    if (!session || fresh) {
      session=run("new-conversation","--model=flash","--title=CAM synthetic visual handoff",prompt).newConversation.conversationId;
    } else run("send-message","--as-user","--model=flash",session,prompt);
    if (!/^[a-f0-9-]{36}$/.test(session)) throw Error("unknown session");
    const log=join(dir,".gemini","antigravity","brain",session,".system_generated","logs","transcript_full.jsonl");
    for (let n=0;n<600;n++) {
      await sleep(300);
      if (existsSync(join(dir,"stop")))process.exit(0);
      let rows;
      try {rows=readFileSync(log,"utf8").trim().split(/\r?\n/).map(s=>JSON.parse(s));}catch{continue;}
      let at=rows.length-1;
      while (at>=0 && rows[at].type!=="USER_INPUT") at--;
      if (at<0 || rows[at].source!=="USER_EXPLICIT" ||
          !rows[at].content?.replaceAll("\r\n","\n").startsWith("<USER_REQUEST>\n"+prompt+"\n</USER_REQUEST>")) continue;
      const final=rows.at(-1);
      if (final?.type!=="PLANNER_RESPONSE" || final.status!=="DONE" || !final.content?.trim() || final.tool_calls?.length) continue;
      const calls=rows.slice(at+1).flatMap(row=>row.tool_calls??[]).map(c=>c.name);
      publish("answer-"+i,{session,model:final.model,reply:final.content,calls});
      break;
    }
    if (!existsSync(join(dir,"answer-"+i))) throw Error("App timeout");
  } catch {
    publish("answer-"+i,{error:true});
    process.exit(1);
  }
}
