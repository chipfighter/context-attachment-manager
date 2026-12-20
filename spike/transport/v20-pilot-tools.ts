// Shared by the isolated CLI check and the opt-in paired screen review.
// The model sees only the current question, tool schemas and requested result.
import { join,resolve } from "node:path";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { pilot } from "../src/eval-v20-pilot.ts";

type Json=Record<string,any>;
export const root=resolve(import.meta.dirname,"../..");
export const model="gpt-6.2-sol", effort="medium";
export const baseInstructions="你是界面验收员。只处理本轮问题，简短准确，不猜测。仅使用给定的采集服务和会话已有资料。按顺序采集，每次单独获取一份原始结果，不合并或改写。采集不可重复。不要使用文件、网络、其他代理。";
export const key="codex_attachment_manager";
export const server=join(root,"plugin","src","plugin-server.ts");

export function fixture(seed:string) {
  const job=pilot(seed);
  const pages=[...job.steps,...job.followups.flatMap(f=>f.work?.steps??[])];
  const inputs=pages.map(s=>JSON.parse(s.call.arguments).page as string);
  const tools=["screenshot","inspect_layout"].map((name,i)=>({
    type:"function",name,description:i?"采集旧版退件页的卡片布局测量表，每张卡片一行。一次性采集。":"采集指定页面原图，每个页面仅能采集一次。",
    inputSchema:{type:"object",properties:{page:{type:"string",enum:i?[inputs[2]]:[...new Set(inputs)]}},
      required:["page"],additionalProperties:false},
  }));
  const used:number[]=[];
  const denied:string[]=[];
  let current=0;
  function perform(method:string,p:Json) {
    if(method!=="item/tool/call")return;
    const i=pages.findIndex((s,j)=>s.call.name===p.tool&&inputs[j]===p.arguments?.page);
    if(i<0||used.includes(i)||(i<3?current!==1:current!==4)){
      denied.push("unexpected or repeated acquisition");
      return {success:false,contentItems:[{type:"inputText",text:"该次采集不可用。"}]};
    }
    used.push(i);
    const raw=pages[i].result.output;
    return {success:true,contentItems:[typeof raw==="string"?{type:"inputText",text:raw}:
      {type:"inputImage",imageUrl:raw[0].image_url}]};
  }
  return {job,pages,inputs,tools,used,denied,perform,setTurn(n:number){current=n;}};
}

export function settings(folder:string,home:string,url:string,managed:boolean){
  const work=join(folder,"project"),data=join(folder,"engine");
  for(const dir of [work,join(data,"selection")])mkdirSync(dir,{recursive:true});
  const env={CAM_DATA_DIR:data,CODEX_HOME:home,CAM_NO_ENGINE:"1",CAM_AUTO_UPDATE:"0",CAM_LANG:"zh",
    GEMINI_HOME:join(folder,"absent"),CLAUDE_CONFIG_DIR:join(folder,"absent")};
  const mcp="mcp_servers."+key+".";
  const config=join(home,"config.toml");
  const disabled=new Set(["plugins.codex-attachment-manager@codex-attachment-manager"]);
  const settings=existsSync(config)?readFileSync(config,"utf8"):"";
  for(const [,kind,name] of settings.matchAll(/^\s*\[(mcp_servers|plugins)\.["']?([\w@-]+)["']?\]/gm))
    if(name!==key)disabled.add(kind+"."+name);
  const options=[
    "openai_base_url="+JSON.stringify(url),'service_tier="default"','model_provider="openai"',
    'model="'+model+'"','model_reasoning_effort="'+effort+'"','project_doc_max_bytes=0',
    'check_for_update_on_startup=false','analytics.enabled=false','notify=[]','web_search="disabled"',
    'features.respect_system_proxy=true',
    ...["hooks","shell_tool","apps","multi_agent","image_generation","code_mode_only","plugins","memories"].map(n=>"features."+n+"=false"),
    'features.code_mode={enabled=false,direct_only_tool_namespaces=["functions","screenshot","inspect_layout"]}',
    ...Array.from(disabled,k=>k+".enabled=false"),
    ...(managed?[
      mcp+"command="+JSON.stringify(process.execPath),mcp+"cwd="+JSON.stringify(work),
      mcp+"args="+JSON.stringify(["--import",new URL("./v20-pilot-audit.ts",import.meta.url).href,server]),
      mcp+"env={"+Object.entries(env).map(([k,v])=>k+"="+JSON.stringify(v)).join(",")+"}",
      mcp+'default_tools_approval_mode="approve"',mcp+'enabled_tools=["cam_view_image","cam_read_log"]',
    ]:[]),
  ];
  const start={model,modelProvider:"openai",cwd:work,approvalPolicy:"never",sandbox:"read-only",ephemeral:false,baseInstructions};
  return {env,work,data,start,options};
}
