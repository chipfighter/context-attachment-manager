// Exercise the installed engine's health identity across a real stop and
// restart. No model traffic is routed to the stock engine in this fixture.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { engineHealth } from "../../plugin/src/engine.ts";
import { systemEnv } from "./v20-replay-host.ts";
import type { prepare } from "./c1-client.ts";

export async function restartFixture(c:ReturnType<typeof prepare>) {
  assert(c.home===join(c.dir,"home"));
  const reservation=createServer().listen(0,"127.0.0.1");
  await once(reservation,"listening");
  const address=reservation.address();
  assert(address&&typeof address==="object");
  const port=address.port;
  await new Promise<void>(done=>reservation.close(()=>done()));
  let child:ChildProcess|undefined;
  async function stop(){
    if(child?.pid&&child.exitCode===null&&child.signalCode===null){
      const done=once(child,"exit");
      child.kill();
      await done;
    }
  }
  async function start(){
    await stop();
    child=spawn(process.execPath,[join(c.server,"..","proxy.ts"),"--port",String(port),"--stay"],{
      cwd:c.dir,windowsHide:true,stdio:"ignore",timeout:90000,
      env:{...systemEnv(),CODEX_HOME:c.home,USERPROFILE:c.home,HOME:c.home,TEMP:c.home,TMP:c.home,
        LOCALAPPDATA:c.home,APPDATA:c.home,CAM_DATA_DIR:c.data,CAM_AUTO_UPDATE:"0",
        HTTP_PROXY:"http://127.0.0.1:1",HTTPS_PROXY:"http://127.0.0.1:1",NO_PROXY:"localhost,127.0.0.1"}});
    for(let i=0;i<80&&child.exitCode===null;i++){
      const health=await engineHealth(port,250,undefined,c.data);
      if(health?.pid&&health.pid===child.pid)return {port,pid:health.pid,startedAt:health.startedAt,build:health.build};
      await sleep(50);
    }
    throw Error("Isolated proxy did not start");
  }
  return { start, stop, [Symbol.asyncDispose]:stop };
}
