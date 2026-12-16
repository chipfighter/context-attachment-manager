// The opt-out is entirely local, independent of the normal sharing path.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import test from "node:test";
import { workspace } from "./visual-fixtures.ts";

test("CLI project opt-out survives restart, honors global off and rejects unknown flags", t => {
  const {root,project,homes} = workspace(t);
  const path = resolve(import.meta.dirname, "../../plugin/src/cam.ts");
  const run = (args:string[], lang="en", status=0) => {
    const result=spawnSync(process.execPath,[path,"handoff",...args],{
      cwd:project,windowsHide:true,encoding:"utf8",env:{...process.env,CAM_DATA_DIR:root,
        CODEX_HOME:homes.codex,CLAUDE_CONFIG_DIR:homes.claude,CAM_LANG:lang,CAM_NO_ENGINE:"1",CAM_AUTO_UPDATE:"0"}});
    assert.equal(result.status,status,result.stderr);
    return status ? result.stderr : JSON.parse(result.stdout);
  };
  assert.equal(run([]).enabled,true);
  assert.equal(run(["off","--project"]).scope,"project");
  assert.equal(run(["status","--project"]).enabled,false);
  assert.equal(run(["status"]).enabled,true);
  assert.match(run(["off"],"zh").message,/停用/);
  assert.equal(run(["on","--project"]).enabled,false);
  assert.match(run(["on"]).message,/provider/);
  assert.equal(run(["status","--project"]).enabled,true);
  assert.match(run(["off","--unknown"],"en",1),/handoff/);
  assert.equal(run(["status"]).enabled,true);
});
