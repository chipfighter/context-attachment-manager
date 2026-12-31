import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { rewriteCodexStream } from "../../plugin/src/adapters/codex/http-stream.ts";
import { codexRequestReader } from "../../plugin/src/adapters/codex/request-reader.ts";
import { BodyTooLarge } from "../../plugin/src/core/engine/request-body.ts";
import { capacityFixture } from "./codex-capacity-fixture.ts";

test("verified history still has to fit after the streamed rewrite adds placeholders", () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "cam-stream-limit-"));
  const { ctx, input, append } = capacityFixture(root.path);
  for (let i = 0; i < 27; i++) append();
  const source = Buffer.from(JSON.stringify({ input }));
  function render(limit: number) {
    // Start lookup immediately to exercise real history verification on small images.
    const reader = codexRequestReader(ctx.sessionsDir, ctx.threadId, null, true, true);
    reader.write(source);
    const parsed = reader.finish();
    const check = reader.check(parsed.json.input, source.length - limit);
    return rewriteCodexStream({
      parsed, check, limit, thread: ctx.threadId, turn: ctx.turnId, fork: null,
      sessions: ctx.sessionsDir, dir: ctx.dir, native: true, resumeGroups: false,
    }).raw;
  }
  const selected = render(source.length - 1);
  assert.ok(selected.length < source.length);
  assert.ok(render(selected.length).equals(selected));
  // The image credit alone covers this input. The final bytes exceed the limit by one.
  assert.throws(() => render(selected.length - 1),
    error => error instanceof BodyTooLarge && error.limit === selected.length - 1);
});
