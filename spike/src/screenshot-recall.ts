// Experiment only. Reproduce a Codex compaction from synthetic PNGs. The code
// that chooses hints receives neither the task nor the fixture's answer key.
import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { loadRequestIndex } from "../../plugin/src/adapters/codex/request-index.ts";
import { verifiedImages, type ThreadIndex, type IndexedImage } from "../../plugin/src/adapters/codex/thread-index.ts";
import { groupedManifest } from "./screenshot-groups.ts";
import { visualHints, type Hints } from "./screenshot-signals.ts";
import { screenshotSequences } from "./screenshot-fixtures.ts";
import { line, startThread, THREAD, turn } from "./testfixtures.ts";

// Only inspect already omitted originals from the same request snapshot.
// Account for the whole list before decoding. A gap never creates a new pair.
export function recallManifest(index: ThreadIndex, listed: IndexedImage[], pinned: ReadonlySet<string>) {
  const en = groupedManifest(index, listed, "en", pinned);
  const zh = groupedManifest(index, listed, "zh", pinned);
  const hints: Hints = {changes: [], hues: []};
  const originals = verifiedImages(index);
  let pixelsLeft = 40_000_000, bytesLeft = 32 * 1024**2;
  for (const group of en.groups) {
    if (group.length < 6 || group.length > 100 || !zh.groups.some(other =>
        other.length === group.length && other.every((im, i) => im === group[i]))) continue;
    const pixels = group.reduce((n, im) => n + (im.width ?? 0) * (im.height ?? 0), 0);
    const bytes = group.reduce((n, im) => n + im.bytes, 0);
    if (pixels > pixelsLeft || bytes > bytesLeft) continue;
    pixelsLeft -= pixels;
    bytesLeft -= bytes;
    const partial = visualHints(group.map(im => {
      const data = originals.data(im);
      return {id: im.id, bytes: data ? Buffer.from(data, "base64") : null};
    }));
    hints.changes.push(...partial.changes);
    hints.hues.push(...partial.hues);
  }
  const names: Record<string,string> = {red:"红",orange:"橙",yellow:"黄",green:"绿",cyan:"青",blue:"蓝",purple:"紫",pink:"粉"};
  const manifest = (lang: "en"|"zh") => {
    const {original,grouped} = lang === "en" ? en : zh;
    const colors = hints.hues.map(h => (lang==="en"?h.color:names[h.color])+" "+h.ids.join(" "));
    const note = lang==="en" ? "Uncommon colors by region. Check originals, as changes can be missed." :
      "以下颜色只在少数截图的局部出现。可能漏掉变化，请核对原图。";
    const candidate = [grouped, note, ...colors].join("\n");
    return {original,grouped,candidate:colors.length && candidate.length < original.length ? candidate : grouped};
  };
  return {hints, en:manifest("en"), zh:manifest("zh")};
}

export function replayScreens(pages: Buffer[], pinned: ReadonlySet<string> = new Set()) {
  using root = mkdtempDisposableSync(join(tmpdir(), "cam-screen-"));
  const meta = { type: "compaction", id: "checkpoint", encrypted_content: "fixture" };
  const next = { type: "message", role: "user", content: [{type:"input_text", text:"Recall"}] };
  const history = pages.map((bytes, i) => {
    const call_id = "image-" + i;
    const output = [{type:"input_image", image_url:"data:image/png;base64," + bytes.toString("base64")}];
    return line("response_item", {type:"function_call", name:"capture_screen", arguments:"{}", call_id}) +
      line("response_item", {type:"function_call_output", call_id, output});
  }).join("");
  startThread(root.path, THREAD, {}, 0, turn("browse") + history +
    line("compacted", {replacement_history:[meta]}) + turn("ask") + line("response_item",next));
  const index = loadRequestIndex(root.path,THREAD,[meta,next],"ask");
  assert(!index.requestAmbiguous && index.requestTurn);
  const listed = index.images.filter(image=>image.compacted);
  assert.equal(listed.length,pages.length);
  const reader = verifiedImages(index);
  const frames = listed.map((image,i) => {
    const data = reader.data(image);
    assert.ok(data);
    const bytes = Buffer.from(data,"base64");
    assert.ok(bytes.equals(pages[i]));
    return {id:image.id,bytes};
  });
  const omitted = listed.filter(image=>!pinned.has(image.id));
  return { frames, ...recallManifest(index,omitted,pinned) };
}

// Compare a question about the first red mark with an untargeted change
// detector. Both use the same rule for also considering the previous page.
export function measure(seed: number) {
  const rows = [];
  for (const {kind,pages,warnings} of screenshotSequences(seed)) {
    const {frames,hints,en,zh} = replayScreens(pages);
    const count = (s: string) => Array.from(s).length;
    const measureList = (m: typeof en) => [count(m.original), count(m.grouped), count(m.candidate)];
    const positions = (ids: string[]) => ids.map(id=>frames.findIndex(f=>f.id===id)+1);
    const check = (ids: string[]) => {
      const positionsFound = positions(ids);
      const all = new Set(positionsFound.flatMap(pos=>pos===1?[1]:[pos-1,pos]));
      const hit = warnings.length ? all.has(warnings[0]) && all.has(warnings[0]-1) : null;
      return {hit, count:all.size, first:positionsFound[0]??null};
    };
    rows.push({seed,kind, target:warnings[0]??null, en:measureList(en),zh:measureList(zh),
      change:check(hints.changes), hue:check(hints.hues.find(h=>h.color==="red")?.ids??[])});
  }
  return rows;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const runs=Number(process.argv[2]??1);
  assert(Number.isInteger(runs) && runs>=1 && runs<=100);
  const rows=Array.from({length:runs},(_,i)=>measure(i+1)).flat();
  console.log(JSON.stringify(rows));
}
