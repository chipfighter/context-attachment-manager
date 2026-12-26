// For an optional authenticated automatic-fallback check. The ordinary proxy
// must refuse a listening turn BEFORE a data frame goes to the provider.
// Fail the trial if the guard itself ever has to block a frame. The HTTP
// authorizer checks the stop file as well. No WS generation can evade metering.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { connectUpstream as connect } from "../../plugin/src/core/engine/transport.ts";
export * from "../../plugin/src/core/engine/transport.ts";

export const connectUpstream: typeof connect = async (...args) => {
  const dir=process.env.CAM_C3_RUN;
  assert(dir&&process.send&&args[1]==="chatgpt.com"&&(args[3]??443)===443&&args[4]!==false);
  const socket=await connect(...args);
  const write=socket.write.bind(socket);
  let opened=false;
  socket.write=function(chunk:any,...rest:any[]){
    if(!opened&&typeof chunk==="string"&&chunk.startsWith("GET /backend-api/codex/responses HTTP/1.1\r\n")&&
       chunk.indexOf("\r\n\r\n")===chunk.length-4){
      opened=true;
      return write(chunk,...rest);
    }
    if(opened&&Buffer.isBuffer(chunk)&&chunk.length>=6&&chunk.length<=131&&
        [0x88,0x89,0x8a].includes(chunk[0])&&chunk[1]===128+chunk.length-6)return write(chunk,...rest);
    writeFileSync(join(dir,"ws-blocked"),"blocked");
    socket.destroy();
    return false;
  };
  return socket;
};
