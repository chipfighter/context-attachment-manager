import assert from "node:assert/strict";
import { mkdirSync, mkdtempDisposableSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { openMedia } from "../../plugin/src/core/media/database.ts";
import { MediaRequestError } from "../../plugin/src/core/media/feedback.ts";
import { MediaStore } from "../../plugin/src/core/media/store.ts";
import type { AudioCall, MediaProject } from "../../plugin/src/core/media/types.ts";
import { sample } from "../transport/audio-clips.ts";

const skip = !["win32","linux"].includes(process.platform);
const file = "mix/同名.wav";
const a = Buffer.from(sample().data,"base64"), b = Buffer.from(a);
b[24000] ^= 127;
function fixture(t: TestContext, limits = {}) {
  const dir = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-versions-"));
  let opened: MediaStore | undefined;
  t.after(() => { opened?.close(); dir.remove(); });
  const root = join(dir.path, "data");
  const p: MediaProject = {host:"codex",actor:"owner",project:join(dir.path,"project")};
  mkdirSync(join(p.project,"mix"),{recursive:true});
  const path = join(p.project,file);
  writeFileSync(path,a);
  const store = opened = new MediaStore(root,limits);
  assert.equal(store.access(p),null);
  const epoch = store.grant(p);
  const call = (cutoff: number, extra: Partial<AudioCall> = {}): AudioCall => ({
    ...p,epoch,thread:"t",turn:"one",window:"branch",cutoff,route:"official",engine:"boot",model:"synthetic",
    item:"item"+cutoff,call:"call"+cutoff,...extra,
  });
  return {root,p,store,path,call};
}

test("one grant covers future captures but history stays inside its account, project, thread, window and cutoff", {skip}, t=>{
  const {root,store,p,path,call}=fixture(t);
  const first=store.prepare(call(2),[{file,start:2,end:3}]);
  const version=first.views[0].version;
  writeFileSync(path,b);
  const next=store.prepare(call(3),[{file}]);
  assert.equal(store.grant(p),call(2).epoch);
  assert.equal(next.views[0].revision,2);
  using other = new MediaStore(root);
  assert.equal(other.access(p),call(4).epoch);
  assert.equal(other.access({...p,actor:"another"}),null);
  assert.deepEqual(other.list(call(1)),[]);
  assert.deepEqual(other.list(call(2)).map(v=>v.revision),[1]);
  assert.deepEqual(other.list(call(4,{window:"fork"})),[]);
  assert.deepEqual(other.list(call(4,{thread:"next"})),[]);
  assert.throws(()=>other.prepare(call(4,{thread:"next"}),[{version}]));
  for(const change of ["thread","actor","turn","item","call","epoch","window","engine","route","model"]){
    assert.throws(()=>other.restore(call(2,{[change]:"alien"}),first.receipt));
  }
  assert.throws(()=>other.restore(call(2,{cutoff:3}),first.receipt));
  // Retrying after overwrite reuses the first view, including its range.
  assert.deepEqual(other.prepare(call(2),[{file,start:2,end:3}]),first);
  assert.throws(()=>other.prepare(call(2),[{file}]));
  assert.throws(()=>other.prepare(call(4,{item:call(2).item}),[{file}]));
  unlinkSync(path);
  const last=call(5,{turn:"later",engine:"restarted"});
  const pair=other.prepare(last,[{file,revision:2},{version}]);
  const [right,left]=other.restore(last,pair.receipt);
  assert.deepEqual(right.data,b);
  assert.deepEqual(left.data,a);
  assert.throws(()=>other.prepare(call(6),[{file,revision:3}]));
  assert.throws(()=>other.prepare(call(6),[{file}]));
  other.revoke(p);
  assert.throws(()=>store.restore(last,pair.receipt));
  assert.throws(()=>store.list(last));
  const epoch=store.grant(p);
  assert.notEqual(last.epoch,epoch);
  assert.deepEqual(store.list({...last,epoch}),[]);
  assert.throws(()=>store.prepare({...last,epoch},[{version}]));
  assert.equal(store.status(p).versions,2);
  store.clear(p);
  assert.deepEqual(other.status(p),{active:false,bytes:0,versions:0});
});

test("A to B to A keeps three revisions and independent occurrences, stores two bodies and never silently evicts", {skip}, t=>{
  const {store,p,path,call}=fixture(t,{threadBytes:2*a.length});
  const first=store.prepare(call(1),[{file},{file:"./mix\\同名.wav",end:2}]);
  assert.equal(first.views[0].version,first.views[1].version);
  assert.notEqual(first.views[0].occurrence,first.views[1].occurrence);
  assert.equal(store.prepare(call(2),[{file}]).views[0].revision,1);
  writeFileSync(path,b);
  store.prepare(call(3),[{file}]);
  writeFileSync(path,a);
  const again=store.prepare(call(4),[{file}]);
  assert.notEqual(first.views[0].version,again.views[0].version);
  assert.deepEqual(store.list(call(5)).map(v=>v.revision),[3,2,1]);
  assert.equal(store.status(p).bytes,2*a.length);
  const c=Buffer.from(a); c[30000]^=1;
  writeFileSync(path,c);
  assert.throws(()=>store.prepare(call(5),[{file}]),/quota/);
  assert.equal(store.status(p).versions,3);
  assert.deepEqual(store.restore(call(1),first.receipt)[0].data,a);
});

test("a suppressed resolved selection leaves no action, receipt or new revision", {skip}, t=>{
  const {store,p,call}=fixture(t);
  const first=store.prepare(call(1),[{file}]);
  assert.throws(()=>store.prepare(call(2),[{file}],undefined,views=>{
    assert.equal(views[0].version,first.views[0].version);
    throw new MediaRequestError("duplicate");
  }), (err: unknown)=>err instanceof MediaRequestError && err.feedback==="duplicate");
  assert.equal(store.status(p).versions,1);
  // A persisted action would bind this identity to the full recording.
  const changed=store.prepare(call(2),[{file,start:1}]);
  assert.ok(changed.views[0].first>0);
  assert.deepEqual(store.restore(call(1),first.receipt)[0].data,a);
});

test("rollback the entire comparison on missing or unauthorized members, over-budget audio, or a future revision", {skip},t=>{
  const {store,path,p,call}=fixture(t,{groupBytes:a.length,totalBytes:a.length});
  for(const group of [
    [{file},{file,revision:1}], [{file},{file,start:2}], [{file,start:5}],
    [{file,version:"AUD-"+"a".repeat(32)}], [{file,actor:"impersonated"}],
    [{file:"../file.wav"}], [{file,revision:0}],
  ]) {
    assert.throws(()=>store.prepare(call(1),group));
    assert.deepEqual(store.status(p),{active:true,versions:0,bytes:0});
  }
  const ok=store.prepare(call(1),[{file}]);
  writeFileSync(path,b);
  assert.throws(()=>store.prepare(call(2,{thread:"another"}),[{file}]),/quota/);
  assert.deepEqual(store.restore(call(1),ok.receipt)[0].data,a);
});

test("expired receipt never retargets an overwritten file, and a damaged copy blocks the entire comparison", {skip},t=>{
  const {root,store,path,call}=fixture(t);
  const first=store.prepare(call(1),[{file}]);
  const version=first.views[0].version;
  writeFileSync(path,b);
  using db=openMedia(root);
  db.exec("UPDATE actions SET expires=0");
  assert.throws(()=>store.prepare(call(1),[{file}]));
  assert.throws(()=>store.restore(call(1),first.receipt));
  const pair=store.prepare(call(2),[{file},{version}]);
  assert.deepEqual(store.restore(call(2),pair.receipt)[1].data,a);
  db.prepare("UPDATE blobs SET body=? WHERE hash=(SELECT hash FROM versions WHERE revision=1)").run(b);
  assert.throws(()=>store.restore(call(2),pair.receipt),/integrity/);
  assert.throws(()=>store.prepare(call(3),[{version}]),/integrity/);
});

test("a cancelled preparation rolls back and valid rows cannot be swapped between replies", {skip}, t=>{
  const {root,p,store,path,call}=fixture(t);
  assert.throws(()=>store.prepare(call(1),[{file}],()=>{throw Error("turn cancelled");}),/cancelled/);
  assert.deepEqual(store.status(p),{active:true,versions:0,bytes:0});
  const first=store.prepare(call(1),[{file}]);
  writeFileSync(path,b);
  const second=store.prepare(call(2),[{file}]);
  using db=openMedia(root);
  db.exec("UPDATE actions SET views=(SELECT views FROM actions WHERE cutoff=1) WHERE cutoff=2");
  assert.throws(()=>store.restore(call(2),second.receipt));
  assert.throws(()=>store.prepare(call(2),[{file}]));
  assert.deepEqual(store.restore(call(1),first.receipt)[0].data,a);
  db.exec("UPDATE versions SET hash=(SELECT hash FROM versions WHERE revision=1) WHERE revision=2");
  assert.throws(()=>store.prepare(call(3),[{file,revision:2}]),/index changed/);
});

test("replacing the project blocks both new reads and old receipts, even before re-grant", {skip},t=>{
  const {p,store,call}=fixture(t);
  const group=store.prepare(call(1),[{file}]);
  renameSync(p.project,p.project+".moved");
  mkdirSync(p.project);
  assert.equal(store.access(p),null);
  assert.throws(()=>store.restore(call(1),group.receipt));
  const epoch=store.grant(p);
  assert.notEqual(epoch,call(1).epoch);
  assert.deepEqual(store.list(call(2,{epoch})),[]);
  store.clear("all");
  assert.equal(store.status(p).bytes,0);
});

test("unknown schema is never upgraded or overwritten by an earlier plugin",()=>{
  using d=mkdtempDisposableSync(join(realpathSync.native(tmpdir()),"cam-future-"));
  const db=openMedia(d.path);
  db.exec("PRAGMA user_version=999");
  db.close();
  assert.throws(()=>new MediaStore(d.path),/Unsupported/);
});
