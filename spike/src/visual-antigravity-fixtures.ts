// Simulates just the local evidence produced by the desktop App, without
// starting it, reading any account files or connecting to a model.
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { CORE_FETCH_REF_MARKER } from "../../plugin/src/core/request-index.ts";
import { agFetchName } from "../../plugin/src/adapters/protocols/gemini/handoff.ts";
import { images, workspace } from "./visual-fixtures.ts";

export const googleHeaders = {authorization:"Bearer synthetic"};
export const googleRoute = {host:"daily-cloudcode-pa.googleapis.com",port:443,protocol:"https:",platform:"antigravity",
  url:"/v1internal:streamGenerateContent?alt=sse"};
export const cloud = "synthetic-project";
export const profile = (project=cloud)=>Buffer.from(JSON.stringify({cloudaicompanionProject:project,gcpManaged:false,isWorkspaceUser:false}));
export const agChoice = "These are three designs for the Aurora review page. Use the third version.";
type Json = Record<string,any>;

export function agFixture(w: ReturnType<typeof workspace>, project = w.project) {
  const home=join(w.root,"../.gemini"), app=join(home,"antigravity");
  const session=randomUUID(), projectId=randomUUID(), trajectory=randomUUID();
  const logs=join(app,"brain",session,".system_generated","logs"), file=join(logs,"transcript_full.jsonl");
  const config=join(home,"config"), uri=pathToFileURL(project).href;
  for(const dir of [join(logs,"media"),join(config,"projects")]) mkdirSync(dir,{recursive:true});
  writeFileSync(join(config,"projects",projectId+".json"),JSON.stringify({id:projectId,projectResources:{resources:[{folderUri:uri}]}}));
  const once = (path: string, data: string) => {
    try {writeFileSync(path,data,{flag:"wx"});} catch (e:any) { if(e.code!=="EEXIST")throw e; }
  };
  once(join(config,"mcp_config.json"), JSON.stringify({mcpServers:{"context-attachment-manager":{
    command:process.execPath,args:["plugin-server.ts"],tools:{cam_view_image:{eager:true}},env:{CAM_HOST:"antigravity",CAM_DATA_DIR:w.root}}}}));
  once(join(app,"installation_id"),randomUUID());
  const db=new DatabaseSync(join(app,"conversation_summaries.db"));
  try {
    db.exec("CREATE TABLE IF NOT EXISTS conversation_parents(conversation_id TEXT,parent_id TEXT);"+
      "CREATE TABLE IF NOT EXISTS conversation_summaries(conversation_id TEXT, project_id TEXT, workspace_uris TEXT, source TEXT,"+
      "parent_conversation_id TEXT, nesting_depth INTEGER, killed INTEGER, battle_id TEXT, winning_conversation_id TEXT, group_id TEXT)");
    db.prepare("INSERT INTO conversation_summaries VALUES(?,?,?,'','',0,0,'','','')").run(session,projectId,JSON.stringify([uri]));
  } finally {db.close();}
  const contents:Json[]=[];
  let step=0;
  function row(record:Json) {
    appendFileSync(file,JSON.stringify({step_index:step++,source:"MODEL",status:"DONE",created_at:new Date().toISOString(),...record})+"\n");
  }
  const paths=images.map((_,i)=>join(project,"draft"+(i+1)+".png"));
  function media(index:number,data:string) {
    const path=join(logs,"media","step_"+step+"_media_"+index+".png");
    writeFileSync(path,Buffer.from(data,"base64"));
    return {uri:pathToFileURL(path).href,mime_type:"image/png"};
  }
  function ask(text:string, uploads:string[] = []) {
    const content="<USER_REQUEST>\n"+text+"\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\ntime "+step+"\n</ADDITIONAL_METADATA>";
    row({type:"USER_INPUT",source:"USER_EXPLICIT",content,...(uploads.length?{media:uploads.map((d,i)=>media(i,d))}:{})});
    contents.push({role:"user",parts:[{text:content},...uploads.map(data=>({inlineData:{mimeType:"image/png",data}}))]});
  }
  function askFiles(text:string, files:readonly string[] = paths) {
    // Keep machine-specific words like macOS's /private out of the user's sharing instructions.
    // The read_file tool still reports the absolute paths, which must match the requested files.
    ask([text, ...files.map(file => relative(project,file))].join("\n"));
  }
  function call(name:string,args:Json,text:string,data?:string) {
    const id=randomUUID();
    row({type:"PLANNER_RESPONSE",tool_calls:[{name,args}]});
    contents.push({role:"model",parts:[{functionCall:{name,id,args},thoughtSignature:"signed"}]});
    row({type:"GENERIC",content:"Created At: now\nCompleted At: now\n"+text,...(data?{media:[media(0,data)]}:{})});
    contents.push({role:"model",parts:[{functionResponse:{name,id,response:{output:text},...(data?{parts:[{inlineData:{mimeType:"image/png",data}}]}:{})}}]});
    return id;
  }
  return {
    home,session,file,logs,contents,project,paths,ask,askFiles,call,
    open:(i:number)=>call("read_file",{Path:paths[i]},"Showing binary file of type image/png",images[i]),
    finish(content="READY"){row({type:"PLANNER_RESPONSE",content});contents.push({role:"model",parts:[{text:content}]});},
    get json():Json {return structuredClone({project:cloud,userAgent:"antigravity",requestType:"agent",model:"gemini-4-flash",
      requestId:"agent/"+session+"/1797390414448/"+trajectory+"/"+step,
      request:{contents, tools:[{functionDeclarations:[{name:agFetchName,description:CORE_FETCH_REF_MARKER}]}],
        labels:{cascade_id:session,root_cascade_id:session,trajectory_id:trajectory,last_step_index:String(step-1),trajectory_source:"CORTEX_TRAJECTORY_SOURCE_AGENT_API"}}});}
  };
}
