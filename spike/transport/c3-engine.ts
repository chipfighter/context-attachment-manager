// An isolated child instance of the installed proxy. Route its final HTTP
// writer through the meter. By default refuse WS, optionally check the
// actual 101 -> media refusal -> 426 path with a no-data safety guard.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { buildOf } from "../../plugin/src/engine.ts";

const dir=process.env.CAM_C3_RUN, src=process.env.CAM_C3_SRC;
assert(process.send&&src&&dir&&/^[a-z0-9-]+$/.test(process.env.CAM_C3_BATCH??""));
assert(/^run-[A-Za-z0-9]{6}$/.test(relative(join(import.meta.dirname,"../../local/c3"),dir)));
const auto=process.argv.includes("--check-fallback");
const paired=process.argv.includes("--paired-c4");
assert(process.argv.includes("--stay")&&auto!==process.argv.includes("--force-http")&&process.env.CAM_DATA_DIR===join(dir,"data"));
const proxy=pathToFileURL(join(src,"proxy.ts")).href;
const expected=paired&&process.env.CAM_C4_BASELINE==="1"?"923c6d7352af":buildOf();
assert(expected&&buildOf(src)===expected);
let hooked=false, guarded=false;
registerHooks({resolve(specifier,context,next){
  if(auto&&context.parentURL===proxy&&specifier==="./core/engine/transport.ts"){
    guarded=true;
    return {shortCircuit:true,url:new URL("./c3-ws-guard.ts",import.meta.url).href};
  }
  if(context.parentURL===proxy&&specifier==="./core/engine/upstream.ts"){
    hooked=true;
    return {shortCircuit:true,url:new URL(paired?"./c4-meter.ts":"./c3-meter.ts",import.meta.url).href};
  }
  return next(specifier,context);
}});
const {runProxy}=await import(proxy);
assert(hooked&&(!auto||guarded));
await runProxy();
process.send({ready:true});
process.once("disconnect",()=>process.exit());
