// Only synthetic local profiles. The login files are inert placeholders, never usable credentials.
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempDisposableSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureAutoDefault } from "../../plugin/src/core/selection.ts";
import { claudeSelectionDirOf, selectionDirOf } from "../../plugin/src/core/paths.ts";
import { pngA, pngB, pngC, image, text } from "./claude-fixtures.ts";

type Json = Record<string, any>;
export const tool = "mcp__plugin_codex-attachment-manager_codex_attachment_manager__cam_view_image";
export const images = [pngA, pngB, pngC];
export const choose = "第一张暂时不用。第二张最合适，就用这版。第三张不合适。";
export const inspect = "沿用上次审核页的定稿，核对右下角的四位码。";
export const question = "审核页上次定了哪版？";
export const notes = ["红色", "蓝色", "白色"].map((c,i) =>
  "[//]: # (cam IMG-00"+(i+1)+" 界面:极光工作台·审核页｜"+c+"按钮)").join("\n");

export function workspace(t: { after: (cleanup: () => void) => void }) {
  // Profile and media readers reject aliased paths. The runner's temp directory can itself be an alias.
  const temp = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-visual-run-"));
  t.after(() => temp.remove());
  const root = join(temp.path, "data"), project = join(temp.path, "project");
  const homes = { codex: join(temp.path, "codex"), claude: join(temp.path, "claude") };
  const account = { codex: randomUUID(), claude: randomUUID() };
  for (const dir of [project, homes.codex, homes.claude]) mkdirSync(dir);
  writeFileSync(join(homes.codex, "auth.json"), "{}");
  writeFileSync(join(homes.claude, ".credentials.json"), "{}");
  for (const dir of [selectionDirOf(root), claudeSelectionDirOf(root)]) ensureAutoDefault(dir, new Date(0));

  function client(host: "codex" | "claude", cwd = project) {
    const isCodex = host === "codex";
    const session = randomUUID(), user = host === "claude" ? account.claude : "user-test";
    const dir = isCodex ? join(homes.codex, "sessions", "2026", "12", "16") : join(homes.claude, "projects", "test");
    mkdirSync(dir, {recursive:true});
    const file = join(dir, (isCodex ? "rollout-2026-12-16T00-00-00-" : "") + session + ".jsonl");
    const row = (data: Json) => appendFileSync(file, JSON.stringify({timestamp:new Date().toISOString(), ...data}) + "\n");
    const event = (payload: Json) => row({type:"event_msg", payload});
    const item = (payload: Json) => row({type:"response_item", payload});
    const list: Json[] = [];
    let parent: string | null = null, turn = "";
    function add(message: Json) {
      list.push(message);
      if (isCodex) item(message);
      else {
        const uuid = randomUUID();
        row({type:message.role,sessionId:session,cwd,uuid,parentUuid:parent,promptId:turn,message});
        parent = uuid;
      }
    }
    if (isCodex) row({type:"session_meta",payload:{id:session,source:"cli",cwd,creator_user_id:user,creator_account_id:account.codex}});
    else row({type:"session-owner",sessionId:session,accountUuid:user,organizationUuid:"org-a"});
    return {
      host,session,file,list,add,get turn(){ return turn; },
      get peer(){ return {host,session,...(isCodex ? {turn,account:account.codex} : {})}; },
      get json(): Json {
        return structuredClone(isCodex ? {input:list,tools:[{name:"exec"}]} :
          {messages:list,metadata:{user_id:JSON.stringify({session_id:session,account_uuid:account.claude})},tools:[{name:tool}]});
      },
      ask(prompt:string, files:string[] = []) {
        turn = randomUUID();
        if (isCodex) {
          event({type:"task_started",turn_id:turn});
          if (!list.length) add({type:"message",role:"developer",internal_chat_message_metadata_passthrough:{turn_id:turn,
            content_item_kinds:["tools.deferred_namespaces"],content_item_metadata:[{provenance:{type:"tool",namespace:"tool_search"}}]},
            content:[{type:"input_text",text:"<tools>\nDeferred tool namespaces:\n- mcp__codex_attachment_manager\n</tools>"}]});
          row({type:"turn_context",payload:{turn_id:turn,cwd,disabled_plugin_ids:[]}});
          add({type:"message",role:"user",content:[{type:"input_text",text:prompt},...files.map(data=>({type:"input_image",image_url:"data:image/png;base64,"+data}))]});
          event({type:"user_message",message:prompt});
        } else add({role:"user",content:[text(prompt),...files.map(data=>image(data))]});
      },
      finish(reply="OK") {
        if (isCodex) {
          add({type:"message",role:"assistant",content:[{type:"output_text",text:reply}]});
          event({type:"task_complete",turn_id:turn});
        } else add({role:"assistant",content:[text(reply)],stop_reason:"end_turn"});
      },
    };
  }
  return {root,homes,project,client,account};
}
export type Client = ReturnType<ReturnType<typeof workspace>["client"]>;
