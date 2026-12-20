// Counterfactual candidate budgets for a full request that the client
// already sent. Nothing here runs in the proxy. No lookahead or extra WS
// request is permitted. All local prices use the same credential-free input.
import { boundedExit } from "./eval-v20-exit-risk.ts";
import { relative } from "./eval-v20-upload.ts";

export type Trial = "space" | "batch" | "limited";
export type Quote = {warm:number;total:number;hit:number;groups:number;decoded:number;visible:number};
export function quote(total:number,hit:number,decoded:number,lengths:number[]):Quote {
  const rates=relative.base;
  return {warm:total*rates.plain-hit*(rates.plain-rates.cached),total,hit,decoded,
    groups:lengths.length,visible:lengths.reduce((n,v)=>n+v,0)};
}

// Keep the current and immediately previous groups. Leave space for one
// more group of the current size, or amortize the same mandatory change
// across all older groups. Labels are then priced by the actual renderer.
export function propose(mode:Trial,current:Quote,lengths:number[],limit:number,broken:boolean) {
  if(lengths.length<=2 || (!broken&&mode!=="limited"))return;
  let next=current.decoded;
  for(const n of lengths.slice(0,-2)) {
    next-=Math.max(0,n-768);
    if(mode==="space"&&next+lengths.at(-1)!<=limit)break;
  }
  if(mode==="space"&&current.decoded+lengths.at(-1)!<=limit)return;
  if(next>0&&next<current.decoded)return next;
}

export function take(mode:Trial,current:Quote,alt:Quote,spent:number,deferred:number) {
  if(alt.groups<2||alt.groups>=current.groups||alt.total>=current.total||alt.decoded>=current.decoded)return false;
  if(alt.hit>=current.hit&&alt.warm<=current.warm)return true;
  return mode==="limited"&&boundedExit({spent,now:current.warm,warm:alt.warm,cold:alt.total*relative.base.plain,deferred});
}
