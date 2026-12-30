import { parentPort } from "node:worker_threads";
import { setTimeout as sleep } from "node:timers/promises";
import { pixelCacheDirOf } from "../../core/paths.ts";
import { setPixelCache } from "../../core/pixels.ts";
import type { ForkCommand, WorkerFork } from "./fork-channel.ts";
import { verifyFork, forkSelection, type VerifiedFork } from "./ws-fork.ts";
import { rewriteWsPayload, stillSelected, type WsPrefix } from "./ws-input.ts";
import { effectiveSelection } from "./selection.ts";
import { ForkPageGrew, withHistoryCache, type ForkObservation } from "./thread-index.ts";
import { ActiveRollout } from "./active-rollout.ts";

setPixelCache(pixelCacheDirOf());
const active = new ActiveRollout("worker");
let session: { target:WorkerFork; fork:VerifiedFork; prefix?:WsPrefix; checked:boolean } | undefined;

function processCommand(cmd:ForkCommand) {
  if (cmd.op === "reset") { session=undefined; return; }
  if (cmd.op === "open") {
    if (session) throw Error();
    const target=cmd.target;
    const {threadId,parent,sessionsDir,dir,header}=target;
    const fork=verifyFork(sessionsDir,threadId,parent,header,"worker",header.request_kind==="turn");
    if (!fork || !fork.compactedThrough || fork.multiTurn !== target.multiTurn ||
        !forkSelection(effectiveSelection(threadId,sessionsDir,dir),threadId)) throw Error();
    session={target,fork:{...fork,baseInstructionDigest:target.baseInstructionDigest},checked:false};
    return;
  }
  if (!session) throw Error();
  const {target,fork,prefix}=session;
  if (cmd.op === "warm") {
    if (prefix || !fork.frame(cmd.meta,cmd.turn)) throw Error();
    return;
  }
  const {threadId,sessionsDir,dir}=target;
  const ctx={threadId,sessionsDir,dir,verifiedFork:fork};
  if (cmd.op === "check") {
    if (!prefix || session.checked || !stillSelected(ctx,prefix)) throw Error();
    session.checked=true;
    return;
  }
  const {json,turn,previous,turnId,calls,forkOutput}=cmd;
  if (!fork.frame(json.client_metadata,turn,json.input[0]?.type==="compaction_trigger") || !!previous !== !!prefix ||
      (prefix && (!session.checked || previous?.through !== prefix.through ||
        previous.turnId !== prefix.turnId || previous.selection !== prefix.selection))) throw Error();
  const prior=prefix && previous ? {...previous,pages:prefix.pages} : undefined;
  const result=rewriteWsPayload(json,{...ctx,turnId,calls,forkOutput,native:false,openingBase:cmd.openingBase},prior);
  if (!result.ok) return result;
  session.prefix=result.prefix;
  session.checked=false;
  return {...result,prefix:{...result.prefix,pages:[]}};
}

parentPort!.on("message",async (cmd:ForkCommand)=>{
  try {
    const start=performance.now();
    const work={scanned:0,rechecked:0,scanMs:0,verifyMs:0,openMs:0,workerMs:0};
    const observation:ForkObservation={work};
    const run=()=>withHistoryCache(()=>processCommand(cmd),active,observation);
    let result:ReturnType<typeof run>;
    try { result=run(); }
    catch (error) {
      // The first task can reach disk during a cold parent scan. Recheck
      // the entire chain once, including the previous bytes of any page
      // that grew. Never retry changed ownership or a failed digest.
      if (cmd.op!=="open" || !(error instanceof ForkPageGrew)) throw error;
      result=run();
    }
    // The socket owns a single outstanding command. A delayed append
    // should never require copying a large frame across isolates again.
    while (result && !result.ok && result.reason==="rollout pending" && performance.now()-start<400) {
      await sleep(40);
      result=run();
    }
    if (cmd.op === "reset") return;
    const value=cmd.op==="check" || cmd.op==="open" ? observation.witness : result;
    work.workerMs=performance.now()-start;
    parentPort!.postMessage({ok:true,value,work});
  } catch {
    session=undefined;
    parentPort!.postMessage({ok:false});
  }
});
