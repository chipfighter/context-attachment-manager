// The opt-out is entirely local, independent of the normal sharing path.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { applySelection, imageFor, loadPanelState } from "../../plugin/src/adapters/codex/panel.ts";
import { handoffStore } from "../../plugin/src/core/handoff/store.ts";
import { choose, images, notes, workspace } from "./visual-fixtures.ts";

function handoffCli({root,project,homes}: ReturnType<typeof workspace>, cwd = project) {
  const path = resolve(import.meta.dirname, "../../plugin/src/cam.ts");
  return (args:string[], lang="en", status=0) => {
    const result=spawnSync(process.execPath,[path,"handoff",...args],{
      cwd,windowsHide:true,encoding:"utf8",env:{...process.env,CAM_DATA_DIR:root,
        CODEX_HOME:homes.codex,CLAUDE_CONFIG_DIR:homes.claude,CAM_LANG:lang,CAM_NO_ENGINE:"1",CAM_AUTO_UPDATE:"0"}});
    assert.equal(result.status,status,result.stderr);
    return status ? result.stderr : JSON.parse(result.stdout);
  };
}

test("CLI project opt-out survives restart, honors global off and rejects unknown flags", t => {
  const run = handoffCli(workspace(t));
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

test("CLI opt-out affects only the exact working directory and preserves local Codex pins and originals", t => {
  const w = workspace(t);
  const nested = resolve(w.project, "other", "project");
  mkdirSync(nested, { recursive: true });
  const run = handoffCli(w);
  const source = w.client("codex");
  source.ask(choose, images);
  source.finish(notes);
  const panel = { sessionsDir: resolve(w.homes.codex, "sessions"), dataRoot: w.root };
  applySelection(source.session, { mode: "auto", check: ["IMG-002"] }, panel);

  run(["off", "--project"]);
  assert.equal(run(["status"]).enabled, true);
  assert.equal(run(["status", "--project"]).enabled, false);
  assert.equal(handoffCli(w, nested)(["status", "--project"]).enabled, true);
  for (const pair of ["claude", "antigravity"] as const) {
    assert.equal(handoffStore(w.root, w.project, pair), null);
    assert.ok(handoffStore(w.root, nested, pair));
  }

  const state = loadPanelState(source.session, panel);
  assert.equal(state.auto, true);
  assert.deepEqual(state.images.filter(image => image.checked).map(image => image.id), ["IMG-002"]);
  assert.equal(imageFor(source.session, "IMG-002", 160, panel).dataUrl, "data:image/png;base64," + images[1]);
});
