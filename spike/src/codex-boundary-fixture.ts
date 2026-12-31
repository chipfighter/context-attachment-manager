// Offline assessment of an immutable prefix. An admission is made only on
// first eligibility, never because we let the rewrite cost grow ourselves.
type RetentionGroup = {
  id: number;
  start: number;
  savedTokens: number;
  savedBytes: number;
  recall: { probability: number; calls: number; input: number; output: number };
};
type Prices = { fresh: number; cached: number; output: number };
type RetentionFrame = {
  input: number; reusable: number; bytes: number; output: number;
  horizon: number;
  prices: Prices;
  wholeTier?: { above: number; prices: Prices };
  maxInput?: number; maxBytes?: number;
  groups: readonly RetentionGroup[];
};

export type BoundaryMode="reserve"|"anchor"|"boundary"|"window";
export type Admissions={anchor?:number;through:number};
export function boundaryMode(policy:string):policy is BoundaryMode {
  return policy==="reserve" || policy==="anchor" || policy==="boundary" || policy==="window";
}

type Capacity={tokens:number;bytes:number};
export const SUMMARY_TOKENS=512;
export function protectPrefix(mode:BoundaryMode, frame:RetentionFrame, previous:Admissions,
  transient:readonly number[], headroom:Capacity, compactAt?:number, growth=0) {
  const {groups,input,bytes,reusable,prices}=frame;
  // IDs are ordered immutable positions in the current history generation.
  // On replacement of that history the caller must start a new generation.
  const through=Math.max(previous.through,groups.at(-1)?.id??-1);
  const result=(reason:string,omit:number[],anchor?:number)=>{
    const dropped=new Set(omit);
    const estimate={input,bytes};
    for(const g of groups)if(dropped.has(g.id)){
      estimate.input-=g.savedTokens;
      estimate.bytes-=g.savedBytes;
    }
    return {reason,omit,estimate,next:{through,anchor}};
  };
  const release=(reason:string)=>result(reason,groups.map(g=>g.id));
  const fits=(x:Capacity)=>x.tokens+headroom.tokens<=(frame.maxInput??Infinity) &&
    x.bytes+headroom.bytes<=(frame.maxBytes??Infinity);
  // Protect at most one old upload. Omitting a group before it already
  // invalidates its prefix. No benefit in preserving an isolated island.
  const first=groups[0];
  let anchor:number|undefined;
  if(first && mode!=="reserve" && first.start+first.savedTokens<reusable){
    if(previous.anchor===first.id)anchor=first.id;
    else if(first.id>previous.through){
      const miss=Math.max(0,reusable-first.start-first.savedTokens);
      const exposure=miss*(prices.fresh-prices.cached);
      const rent=first.savedTokens*prices.cached;
      // The anchor-only arm also measures what happens without a known
      // compaction policy. Never assume a reconnect is a durable rewrite.
      const steps=compactAt && growth>0 ? Math.max(1,Math.ceil((compactAt-input+first.savedTokens)/growth)) : Infinity;
      // Charge a whole extra summary and its first replay before placing
      // a bet on the host boundary. The scorer bills actual events instead.
      const risk=SUMMARY_TOKENS*(prices.output+prices.fresh);
      const worth=mode==="anchor"?exposure>=32*rent:exposure>risk+steps*rent;
      if(rent>0 && worth)anchor=first.id;
    }
  }
  const plan=result(anchor!==undefined?"anchor":"transient",
    (mode==="anchor"?groups.map(g=>g.id):transient).filter(id=>id!==anchor),anchor);
  if(!fits({tokens:plan.estimate.input,bytes:plan.estimate.bytes}))return release("pressure");
  return plan;
}
