// Only a streamed, over-budget full input may reach this worker path.
// No replay hints, original restoration, project access or WS state.
import { createHash } from "node:crypto";
import { BodyTooLarge } from "../../core/engine/request-body.ts";
import { parseResponseObject } from "../../core/engine/response-usage.ts";
import { rewriteIndexedInput, disabledTurn } from "./engine.ts";
import type { Work, Prepared } from "./http-work.ts";
import { requestIndex } from "./request-index.ts";
import { streamedImage, type CheckOmissions } from "./request-reader.ts";
import { effectiveSelection } from "./selection.ts";
import { buildIndex, checkForkWitness, indexedImageUrls, withHistoryCache, type ForkObservation, type Parsed } from "./thread-index.ts";
import { forkInput, forkSelection, verifyFork } from "./ws-fork.ts";
import type { ActiveRollout } from "./active-rollout.ts";

type Json = Record<string,any>;
const fingerprint = (saved:object) => createHash("sha256").update(JSON.stringify(saved)).digest("hex");

function completedHistory(rows:Parsed[], turn:string) {
  let active:string|undefined, owner:string|undefined;
  const started=new Set<string>();
  for (const {type,payload} of rows) {
    if (type==="session_meta") {
      if (active && owner!==payload.id) return false;
      owner=payload.id;
    }
    if (type!=="event_msg") continue;
    const id=payload.turn_id;
    if (payload.type==="task_started") {
      if (active || !id || typeof id!=="string" || started.has(id)) return false;
      active=id;
      started.add(id);
    } else if (payload.type==="task_complete") {
      if (!active || id!==active || payload.error) return false;
      active=undefined;
    } else if (payload.type==="turn_aborted") return false;
  }
  return active===turn;
}

// On a likely large upload, don't build a second permissive index before
// the strict one. This only supplies lazy fields. Never carry a permission
// decision, a particular cut or an omission across the rest of the upload.
export function initialForkUrls(work:Work) {
  const {forkHeader,thread,fork:parent,sessions,turn}=work;
  if (!forkHeader || !turn || !parent || !work.historyLimit) return;
  try {
    const header=parseResponseObject(forkHeader);
    if (header.turn_id!==turn) return;
    const fork=verifyFork(sessions,thread,parent,header,"worker");
    if (!fork || fork.compactedThrough) return;
    const rows=fork.read();
    if (fork.history(rows,turn,rows.length))
      return indexedImageUrls(buildIndex(thread,rows,{strict:true}));
  } catch { /* Ordinary limits and verified-on-read lazy fields still apply. */ }
}

export function checkForkPost(proof: NonNullable<Prepared["forkProof"]>, sessions:string, dir:string,
    thread:string, parent:string) {
  checkForkWitness(sessions,thread,parent,proof.witness);
  const saved=effectiveSelection(thread,sessions,dir);
  if (!forkSelection(saved,thread) || fingerprint(saved)!==proof.selection) throw new BodyTooLarge();
}

export function largeForkPost(work: Work, json: Json, check:{ verify:CheckOmissions; assertApproved():void }, active?:ActiveRollout) {
  const {thread,turn,fork:parent,sessions,dir,limit,forkHeader}=work;
  if (!turn || !parent || !forkHeader || !work.historyLimit || work.native || work.replayLimit || work.resumeGroups ||
      json.previous_response_id!=null || json.client_metadata!=null || !Array.isArray(json.input)) throw new BodyTooLarge(limit);
  const scope:ForkObservation={};
  return withHistoryCache(()=>{
    const meta=parseResponseObject(forkHeader);
    if (meta.turn_id!==turn || (meta.request_kind!=null && meta.request_kind!=="turn")) throw new BodyTooLarge(limit);
    const saved=effectiveSelection(thread,sessions,dir);
    if (!forkSelection(saved,thread) || (saved.inheritedFrom!=null && saved.inheritedFrom!==parent)) throw new BodyTooLarge(limit);
    const fork=verifyFork(sessions,thread,parent,meta,"worker");
    if (!fork || fork.compactedThrough) throw new BodyTooLarge(limit);
    const rows=fork.read();
    if (!fork.history(rows,turn,rows.length) || !completedHistory(rows,turn) || !scope.witness ||
        !forkInput(json.input,rows.filter(r=>r.type==="response_item").map(r=>r.payload),streamedImage))
      throw new BodyTooLarge(limit);
    const index=requestIndex(thread,rows,json.input,turn);
    const start=index.requestTurn?.start;
    if (start==null || index.conflictingImageTurn || !index.inheritedHistory || index.requestAmbiguous || index.readerDisabled || disabledTurn(index) ||
        index.turnNumbers.get(turn)!==index.turns || index.copies.size || index.nativeVideoKeys?.size ||
        index.interrupted?.size || index.readerToolsChanged || !index.images.length ||
        !index.images.every(i=>i.item<start && i.kind==="upload" && i.source==="upload" && i.replaceable && i.turn && i.turn<index.turns))
      throw new BodyTooLarge(limit);
    const {report}=rewriteIndexedInput(json,index,saved,sessions,turn,null,{checkOmissions:check.verify});
    check.assertApproved();
    if (!report.auto || report.skipped || report.unknown || report.locked?.length || report.revisionConflict ||
        report.replaced?.length!==index.images.length || report.images!==index.images.length || report.sentImageHashes?.length)
      throw new BodyTooLarge(limit);
    const raw=Buffer.from(JSON.stringify(json));
    if (raw.length>limit) throw new BodyTooLarge(limit);
    const forkProof={witness:scope.witness,selection:fingerprint(saved)};
    checkForkPost(forkProof,sessions,dir,thread,parent);
    return {raw,report,forkProof};
  },active,scope);
}
