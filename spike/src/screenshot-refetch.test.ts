// #33. Replay full Codex inputs after compaction. Only the tool provenance
// changes between cases, the same twenty synthetic PNGs return in two groups.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { line, startThread, THREAD, turn } from "./testfixtures.ts";
import { png } from "./testkit.ts";

type Item = Record<string, any>;
const ids = Array.from({ length: 50 }, (_, i) => "IMG-" + String(i + 1).padStart(3, "0"));
const originals = ids.slice(0, 30).map((_, i) => png(8, 8, (x, y) => [i, x, y]).toString("base64"));
const image = (data: string) => ({ type: "input_image", image_url: "data:image/png;base64," + data });
const user = (text: string) => ({ type: "message", role: "user", content: [{ type: "input_text", text }] });
const done = { type: "message", role: "assistant", content: [{ type: "output_text", text: "Done." }] };
const call = (call_id: string, input: string) => ({ type: "custom_tool_call", namespace: "functions", name: "exec", call_id, input });
const result = (call_id: string, output: Item[]) => ({ type: "custom_tool_call_output", call_id, output });
const records = (...items: Item[]) => items.map(item => line("response_item", item)).join("");
const marker = { type: "compaction", id: "cmp", encrypted_content: "synthetic" };
const ask = user("Compare the first twenty screens.");
const prior = turn("screens") + records(user("Inspect these screens.")) +
  originals.map((data, i) => records(call("screen" + i, "image(await tools.screenshot({}))"), result("screen" + i, [image(data)]))).join("") +
  records(done) + line("compacted", { replacement_history: [marker] }) + turn("recall") + records(ask);

test("two batches of ten after compaction distinguish CAM copies from fresh screenshots", async t => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-refetch-"));
  for (const [key, value] of Object.entries({ CAM_DATA_DIR: tmp.path, CODEX_HOME: join(tmp.path, "codex"), CAM_LANG: "en" })) {
    const saved = process.env[key];
    process.env[key] = value;
    t.after(() => { if (saved === undefined) delete process.env[key]; else process.env[key] = saved; });
  }
  const { callTool } = await import("../../plugin/src/mcp-codex.ts");
  const { rewriteCodexInput } = await import("../../plugin/src/adapters/codex/engine.ts");
  const { imageData, loadVerifiedThreadIndex, verifiedImages } = await import("../../plugin/src/adapters/codex/thread-index.ts");
  const { findImages } = await import("../../plugin/src/adapters/protocols/openai-responses/images.ts");
  const { writeSelection } = await import("../../plugin/src/core/selection.ts");
  const dir = join(tmp.path, "selection");
  writeSelection({ threadId: THREAD, unchecked: {}, auto: true, autoSince: "2026-09-24T10:00:00Z" }, dir);

  for (const mode of ["labelled CAM", "image-only CAM", "ordinary screenshot"]) await t.test(mode, () => {
    const cam = mode !== "ordinary screenshot";
    const sessions = join(tmp.path, mode, "sessions");
    const file = startThread(sessions, THREAD, {}, 0, prior);
    const input: Item[] = [marker, ask];
    let manifest: string | undefined;
    const replay = (turnId: string, expected: string[]) => {
      const json = { input: structuredClone(input) };
      const { report } = rewriteCodexInput({ json, text: JSON.stringify(json) }, THREAD, sessions, dir, turnId, null);
      assert.deepEqual(report.compacted, { at: 0, listed: 30, resent: [] });
      const list = json.input[1].content[0].text;
      assert.ok(list.includes(ids.slice(0, 30).join(" ") + " | - | tool | turn 1"));
      assert.doesNotMatch(list, /one line each/);
      assert.match(list, /separate screenshots/i);
      assert.equal(list, manifest ??= list);
      assert.deepEqual(findImages(json.input).map(ref => imageData(json.input, ref)), expected);
      return report;
    };
    replay("recall", []);
    for (const start of [0, 10]) {
      const batch = ids.slice(start, start + 10);
      const source = cam ? `const r=await tools.mcp__codex_attachment_manager__cam_view_image({ids:${JSON.stringify(batch)}});` +
        (mode === "image-only CAM" ? 'for(const p of r.content)if(p.type==="image")image(p);' :
          'for(const p of r.content)if(p.type==="image")image(p);else text(p.text);') :
        `for(const p of await tools.screenshot({start:${start},count:10}))image(p);`;
      const request = call("batch" + start, source);
      appendFileSync(file, records(request));
      const bytes = originals.slice(start, start + 10);
      let parts: Item[] = bytes.map(image);
      if (cam) {
        const response = callTool("cam_view_image", { ids: batch }, {
          threadId: THREAD, "x-codex-turn-metadata": { thread_id: THREAD, turn_id: "recall" },
        }, sessions);
        assert.equal(response.isError, false);
        assert.deepEqual(response.content.filter((p: Item) => p.type === "image").map((p: Item) => p.data), bytes);
        parts = response.content.filter((p: Item) => mode === "labelled CAM" || p.type === "image")
          .map((p: Item) => p.type === "text" ? { type: "input_text", text: p.text } :
            { type: "input_image", image_url: `data:${p.mimeType};base64,${p.data}` });
      }
      const output = result(request.call_id, [{ type: "input_text", text: "Script completed\n" }, ...parts]);
      appendFileSync(file, records(output));
      input.push(request, output);
      const report = replay("recall", cam ? originals.slice(0, start + 10) : bytes);
      assert.deepEqual(report.replaced.map((r: Item) => r.id), !cam && start === 10 ? ids.slice(30, 40) : []);
    }

    const follow = user("Reply with one word.");
    appendFileSync(file, records(done) + turn("text") + records(follow));
    input.push(done, follow);
    const report = replay("text", []);
    assert.deepEqual(report.copies ?? [], cam ? ids.slice(0, 20) : []);
    const index = loadVerifiedThreadIndex(sessions, THREAD);
    const reader = verifiedImages(index);
    assert.deepEqual(index.images.map(i => i.id), cam ? ids.slice(0, 30) : ids);
    assert.deepEqual(index.images.slice(0, 30).map(i => reader.data(i)), originals);
    assert.deepEqual([...index.copies.values()].map(c => c.of), cam ? ids.slice(0, 20) : []);
    assert.deepEqual([...(index.aliases?.keys() ?? [])], mode === "image-only CAM" ? ids.slice(30) : []);
    const history = readFileSync(file, "utf8");
    assert.equal(history.slice(history.indexOf("\n") + 1), prior + records(...input.slice(2, -1)) + turn("text") + records(follow));
  });
});
