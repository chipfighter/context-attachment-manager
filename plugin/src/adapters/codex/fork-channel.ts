// One request at a time per managed socket. Only accepted input, never a
// socket, provider credentials, response stream or project grant, crosses
// this boundary. Keep page identities and their WeakRefs in the worker.
import { Worker } from "node:worker_threads";
import { checkForkWitness, type ForkWitness, type ForkWork } from "./thread-index.ts";
import type { rewriteWsPayload, WsContext, WsPrefix } from "./ws-input.ts";

type Json = Record<string, any>;
export type WorkerFork = {
  threadId:string; parent:string; sessionsDir:string; dir:string; header:Json; multiTurn:boolean;
  baseInstructionDigest?:string;
};
type Rewrite = ReturnType<typeof rewriteWsPayload>;
export type ForkCommand =
  | { op:"open"; target:WorkerFork }
  | { op:"warm"; meta:Json; turn:Json }
  | { op:"prepare"; json:Json; turn:Json; previous?:WsPrefix; turnId:string;
      calls?:readonly string[]; forkOutput?:WsContext["forkOutput"]; openingBase?:boolean }
  | { op:"check" }
  | { op:"reset" };

const idle = new Map<string, {worker:Worker; timer:NodeJS.Timeout}>();
const live = new Set<Worker>();
const stopping = new WeakSet<Worker>();

function stop(worker:Worker) {
  for (const [key,value] of idle) if (value.worker === worker) {
    clearTimeout(value.timer);
    idle.delete(key);
  }
  if (live.has(worker) && !stopping.has(worker)) {
    stopping.add(worker);
    void worker.terminate();
  }
}

async function take(key:string) {
  const previous = idle.get(key);
  if (previous) {
    clearTimeout(previous.timer);
    idle.delete(key);
    return previous.worker;
  }
  if (live.size >= 2 && idle.size) {
    const victim=idle.values().next().value!.worker;
    const exit=new Promise<void>(resolve=>victim.once("exit",()=>resolve()));
    stop(victim);
    await exit;
  }
  if (live.size >= 2) throw Error("fork worker busy");
  const env:NodeJS.ProcessEnv = {};
  for (const key of ["HOME","USERPROFILE","XDG_DATA_HOME","CAM_DATA_DIR","CAM_LANG","CODEX_HOME","LANG","LC_ALL","LC_MESSAGES"])
    if (process.env[key] !== undefined) env[key]=process.env[key];
  const worker = new Worker(new URL("./fork-worker.ts",import.meta.url), {
    env,
    resourceLimits:{maxOldGenerationSizeMb:384,stackSizeMb:4},
    ...(process.execArgv.some(arg=>arg.startsWith("--input-type")) ? {execArgv:[]} : {}),
  });
  live.add(worker);
  worker.on("error",()=>stop(worker));
  worker.once("exit",()=>{ live.delete(worker); stop(worker); });
  worker.unref();
  return worker;
}

export class ForkChannel {
  private worker?: Worker;
  private key: string;
  private closed = false;
  private pending?: () => void;
  private target: WorkerFork;
  private work?: ForkWork;
  private opening?: Promise<void>;

  get multiTurn() { return this.target.multiTurn; }
  get parent() { return this.target.parent; }
  get firstTurn() { return this.target.header.request_kind==="turn" ? this.target.header.turn_id : undefined; }
  takeWork() {
    const work=this.work;
    this.work=undefined;
    return work;
  }

  constructor(target:WorkerFork) {
    this.target = target;
    this.key = JSON.stringify([target.sessionsDir,target.dir,target.parent,target.threadId]);
  }
  private run<T>(command:ForkCommand):Promise<T> {
    const worker = this.worker;
    if (!worker || this.closed || this.pending || !live.has(worker) || stopping.has(worker)) return Promise.reject(Error("fork unavailable"));
    return new Promise((resolve,reject)=>{
      const timer = setTimeout(()=>fail(),90_000);
      const end=()=>{
        clearTimeout(timer);
        worker.off("message",receive);
        worker.off("exit",fail);
        worker.off("messageerror",fail);
        this.pending=undefined;
        worker.unref();
      };
      const fail=()=>{
        end();
        stop(worker);
        reject(Error("unverified fork worker"));
      };
      const receive=(message:{ok:boolean;value:T;work:ForkWork})=>{
        if (message?.ok !== true) return fail();
        if (this.work) {
          for (const key of Object.keys(message.work) as (keyof ForkWork)[]) this.work[key]+=message.work[key];
        } else this.work=message.work;
        end();
        resolve(message.value);
      };
      this.pending=fail;
      worker.ref();
      worker.once("message",receive);
      worker.once("messageerror",fail);
      worker.once("exit",fail);
      try { worker.postMessage(command); } catch { fail(); }
    });
  }

  open() {
    if (this.closed) return Promise.reject(Error("fork closed"));
    return this.opening ??= this.start();
  }

  private async start() {
    const worker=await take(this.key);
    if (this.closed) { stop(worker); throw Error("fork closed"); }
    this.worker=worker;
    const proof=await this.run<ForkWitness>({op:"open",target:this.target});
    this.confirm(proof);
  }

  private confirm(proof:ForkWitness) {
    if (this.closed) throw Error("fork closed");
    const {sessionsDir,threadId,parent}=this.target;
    checkForkWitness(sessionsDir,threadId,parent,proof);
  }

  warm(meta:Json,turn:Json) {
    return this.run<void>({op:"warm",meta,turn});
  }

  prepare(json:Json,turn:Json,ctx:WsContext,previous?:WsPrefix) {
    return this.run<Rewrite>({op:"prepare",json,turn,turnId:ctx.turnId,calls:ctx.calls,
      forkOutput:ctx.forkOutput,previous,openingBase:ctx.openingBase});
  }

  async check() { this.confirm(await this.run<ForkWitness>({op:"check"})); }

  close() {
    if (this.closed) return;
    this.closed=true;
    const worker=this.worker;
    if (!worker) return;
    if (this.pending) return this.pending();
    if (!live.has(worker) || stopping.has(worker) || idle.has(this.key)) return stop(worker);
    // Reset is ordered before a subsequent open. Never reuse a connection
    // proof, previous response ID, or pending request across owners.
    try { worker.postMessage({op:"reset"}); } catch { return stop(worker); }
    const timer=setTimeout(()=>stop(worker),15_000).unref();
    idle.set(this.key,{worker,timer});
  }
}
