// Only the two isolated pilot tool names and call order are recorded.
// Never persist MCP payloads, arguments, authorization headers or user data.
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { join } from "node:path";

if(process.env.CAM_NO_ENGINE==="1"&&process.env.CAM_DATA_DIR){
  const log=join(process.env.CAM_DATA_DIR,"pilot-tools.jsonl");
  createInterface({input:process.stdin,crlfDelay:Infinity}).on("line",line=>{
    try {
      const {method,params}=JSON.parse(line);
      if(method==="tools/call"&&["cam_view_image","cam_read_log"].includes(params?.name))
        appendFileSync(log,JSON.stringify({name:params.name})+"\n");
    }catch { /* The actual MCP server owns the request and response. */ }
  });
  process.stdin.pause();
}
