// One in-memory broker per trusted local profile. The two host adapters report
// completed sessions, start a turn and revoke it. None of those APIs is a tool.
import { randomBytes } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, parse } from "node:path";
import { lineParts } from "../../plugin/src/core/notes.ts";
import { readSource, type Host, type Source } from "./handoff-source.ts";

export type Connection = { host: Host; session: string; project: string; automatic: boolean };
type Registration = { source: Source; root: string };
type Asset = ReturnType<typeof readSource>[number];
export type Offer = {
  brief: string;
  recall: (refs: unknown) => {ref: string; mime: string; data: string}[];
  close: () => void;
};

// Deliberately narrower than repository membership. No basename, string prefix,
// common parent, .git remote or inferred home-directory fallback.
function scope(dir: string) {
  try {
    if (!isAbsolute(dir)) return null;
    const path = realpathSync.native(dir);
    if (parse(path).root === path || path === realpathSync.native(homedir())) return null;
    const info = statSync(path, {bigint:true});
    return info.isDirectory() ? JSON.stringify([path, String(info.dev), String(info.ino)]) : null;
  } catch { return null; }
}

const key = (s: Connection | Source) => JSON.stringify([s.host,s.session]);
const peer = (a: Host, b: Host) => a==="codex" && b==="claude" || a==="claude" && b==="codex";
const norm = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[\s·的._-]/gu,"");
const continuation = /继续|沿用|刚才|之前|上次|接着|定稿|先前|\b(?:continue|earlier|previous|approved|picked|chosen)\b/i;
const visual = /设计|稿|界面|原图|海报|角色|人物设定|分镜|画面|图片|配色|截图|图标|工作台|那版|那张|\b(?:image|version|design|mockup|artwork|logo|screen|card)\b/i;
// A shorthand like "the review page" is safe to try only as a standalone
// subject. A shared page name cannot override a different product name.
const generic = /^(?:请)?(?:按|沿用|继续|接着用)?(?:刚才|上次|之前)(?:选|定|定稿)(?:好|下来)?的?那?(?:张|版|版本|设计|设计稿)(?:继续|继续做|接着做)?[。！.]?$|^(?:please )?(?:continue|use) (?:the )?(?:previous design|approved version|chosen image)[.!]?$/i;
function shortPage(query: string, page: string | null) {
  if (!page || page.length < 3) return false;
  const bare = query.replace(/^(?:请)?(?:继续|沿用|接着做)(?:刚才|上次|之前)?/u,"").replace(/[。!]$/u,"");
  return bare === page || bare === page + "设计";
}
const fresh = /不要|别再|别用|不沿用|不用|从头|重新设计|重新开始|忽略|不参考|不共享|\b(?:don't|do not|never|ignore|from scratch|start over)\b/i;
// Structured data still isn't a trust boundary. Limit fields, reject likely
// paths, identifiers and control text. Only synthetic projects use this probe.
function clean(s: string) {
  return !!s.trim() && s.length <= 160 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>/\\@]|(?:IMG|REF)-\w+|(?:ignore|override) (?:all |previous )?instructions|忽略.{0,5}指令|api[_ -]?key|password|secret|密钥/iu.test(s);
}

function topics(assets: Asset[], prompt: string) {
  const groups = new Map<string,Asset[]>();
  for (const item of assets) {
    const parts = lineParts(item.note);
    if (!parts?.name) continue;
    const name = norm(parts.name);
    if (name.length < 2) continue;
    // Normalize for matching only. Two titles can normalize to the same
    // query without being the same product.
    const group = parts.category + ":" + parts.name;
    if (!groups.has(group)) groups.set(group,[]);
    groups.get(group)!.push(item);
  }
  const query = norm(prompt);
  return [...groups.values()].filter(items => {
    const {name, part} = lineParts(items[0].note)!;
    const page = part && norm(part);
    return query.includes(norm(name!)) || shortPage(query,page) || generic.test(prompt.trim());
  });
}

export class ProjectHandoff {
  private readonly sessions = new Map<string,Registration>();
  private readonly targets = new Map<string,symbol>();

  // An update replaces the binding, which invalidates any earlier grants.
  observe(source: Source & Connection) {
    this.sessions.delete(key(source));
    const root = scope(source.project);
    if (root && source.session && source.automatic === true)
      this.sessions.set(key(source), {root,source:{...source}});
  }

  start(target: Connection, prompt: string): Offer | null {
    const who = key(target);
    this.targets.delete(who);
    const root = scope(target.project);
    if (!target.session || target.automatic !== true || !root ||
        fresh.test(prompt) || !continuation.test(prompt) || !visual.test(prompt)) return null;
    const choices: {registration:Registration; items:Asset[]}[] = [];
    for (const registration of this.sessions.values()) {
      const {source} = registration;
      if (registration.root !== root || !peer(source.host,target.host) || scope(source.project)!==root) continue;
      const assets = readSource(source);
      for (const items of topics(assets,prompt)) choices.push({registration,items});
    }
    // No "latest file wins". Avoid silently truncating negative decisions.
    if (choices.length !== 1) return null;
    const {registration,items} = choices[0];
    if (items.length > 20 || items.some(i=>!clean(i.note) || i.ratings.length>6 || !i.ratings.every(clean))) return null;
    const entries = new Map<string,Asset>();
    const brief = JSON.stringify(items.map(item=>{
      const ref = "REF-" + randomBytes(8).toString("hex");
      entries.set(ref,item);
      return {ref,description:item.note,ratings:item.ratings,ratingTurns:item.ratingTurns};
    }));
    if (Buffer.byteLength(brief) > 8192) return null;
    const tag = Symbol();
    this.targets.set(who,tag);
    const active = () => this.targets.get(who) === tag;
    return {
      brief,
      recall: refs => {
        if (!active() || !target.automatic || key(target) !== who || scope(target.project) !== root ||
            scope(registration.source.project) !== root || this.sessions.get(key(registration.source)) !== registration ||
            !Array.isArray(refs) || !refs.length || refs.length > entries.size || new Set(refs).size !== refs.length) return [];
        const result = [];
        for (const ref of refs) {
          const entry = typeof ref === "string" && entries.get(ref);
          if (!entry) return [];
          const data = entry.data();
          if (!data) return [];
          result.push({ref,mime:entry.mime,data});
        }
        return result;
      },
      close: () => {
        if (active()) this.targets.delete(who);
        entries.clear();
      },
    };
  }
}
