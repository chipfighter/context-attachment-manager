// Shared isolated CLI settings helper for local transport tests.
import { join, resolve } from "node:path";
import { existsSync, mkdirSync, readFileSync } from "node:fs";

export const root = resolve(import.meta.dirname, "../..");
export const model = "gpt-6.2-sol", effort = "medium";
export const baseInstructions = "你是界面验收员。只处理本轮问题，简短准确，不猜测。仅使用给定的采集服务和会话已有资料。按顺序采集，每次单独获取一份原始结果，不合并或改写。采集不可重复。不要使用文件、网络、其他代理。";
export const key = "codex_attachment_manager";
export const server = join(root, "plugin", "src", "plugin-server.ts");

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
      mcp+"args="+JSON.stringify(["--import",new URL("./host-mcp-audit.ts",import.meta.url).href,server]),
      mcp+"env={"+Object.entries(env).map(([k,v])=>k+"="+JSON.stringify(v)).join(",")+"}",
      mcp+'default_tools_approval_mode="approve"',mcp+'enabled_tools=["cam_view_image","cam_read_log"]',
    ]:[]),
  ];
  const start={model,modelProvider:"openai",cwd:work,approvalPolicy:"never",sandbox:"read-only",ephemeral:false,baseInstructions};
  return {env,work,data,start,options};
}
