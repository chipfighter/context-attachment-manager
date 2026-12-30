// Purpose: how `cam connect --apply` reads a NAME=value line in a user's .env file and how `cam disconnect` puts the
// line back (plugin/src/core/config-edit.ts). connect.test.ts covers the commands and the JSON settings.
// Input: temporary .env files. Output: test results.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { applyEdits, envAt, undoEdits } from "../../plugin/src/core/config-edit.ts";

const url = "http://127.0.0.1:17892/__cam/routes/" + "a".repeat(32);
const relay = "https://relay.example/v1";

function fixture(t: TestContext, text: string) {
  const dir = mkdtempSync(join(tmpdir(), "cam-env-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, ".env");
  writeFileSync(file, text);
  return { file, data: join(dir, "data"), edits: [{ file, env: "BASE", value: url }] };
}

test("an env value is read without its quotes and trailing comment", (t) => {
  for (const [line, value] of [
    [`BASE=${relay}`, relay],
    [`export BASE = "${relay}"`, relay],
    [`BASE=${relay} # my relay`, relay],
    [`BASE="${relay}" # my relay`, relay],
    [`BASE='${relay}#part'`, `${relay}#part`],
    [`BASE="${relay}" # was "https://old.example"`, relay],
    ["BASE= # none yet", ""],
    ["BASE=", ""],
  ]) {
    assert.equal(envAt(fixture(t, `KEY=secret\n${line}\n`).file, "BASE"), value, line);
  }
});

test("disconnect puts an env line back as it was written", (t) => {
  for (const line of [`export BASE=${relay}`, `BASE="${relay}"`, `  BASE = '${relay}'`, `BASE=${relay} # my relay`]) {
    const { file, data, edits } = fixture(t, `KEY=secret\r\n${line}\r\nLAST=1\r\n`);
    applyEdits("gemini-cli", edits, data);
    assert.equal(readFileSync(file, "utf8"), `KEY=secret\r\nBASE=${url}\r\nLAST=1\r\n`);
    applyEdits("gemini-cli", edits, data); // a second connect must not record CAM's own line
    assert.deepEqual(undoEdits("gemini-cli", data).kept, []);
    assert.equal(readFileSync(file, "utf8"), `KEY=secret\r\n${line}\r\nLAST=1\r\n`);
  }
});

test("a connection recorded before the line was kept is still undone", (t) => {
  const { file, data, edits } = fixture(t, `export BASE="${relay}"\n`);
  applyEdits("gemini-cli", edits, data);
  const record = join(data, "platforms", "gemini-cli", "connected.json");
  const saved = JSON.parse(readFileSync(record, "utf8"));
  for (const edit of saved.edits) delete edit.line;
  writeFileSync(record, JSON.stringify(saved));
  applyEdits("gemini-cli", edits, data);
  undoEdits("gemini-cli", data);
  assert.equal(readFileSync(file, "utf8"), `BASE=${relay}\n`);
});

test("only the changed line of an env file is recorded", (t) => {
  const { data, edits } = fixture(t, `KEY=secret\nBASE=${relay}\n`);
  applyEdits("gemini-cli", edits, data);
  const dir = join(data, "platforms", "gemini-cli");
  for (const name of readdirSync(dir)) assert.doesNotMatch(readFileSync(join(dir, name), "utf8"), /secret/);
});

test("a later comment survives reconnect and disconnect without retaining CAM's URL", (t) => {
  for (const original of ["", `export BASE="${relay}" # original\r\n`]) {
    const { file, data, edits } = fixture(t, `OTHER=1\r\n${original}`);
    applyEdits("gemini-cli", edits, data);
    writeFileSync(file, `OTHER=1\r\nBASE=${url} # keep this note\r\n`);
    applyEdits("gemini-cli", edits, data);
    const moved = url.replace(":17892/", ":18892/");
    applyEdits("gemini-cli", [{ ...edits[0], value: moved }], data);
    assert.equal(readFileSync(file, "utf8"), `OTHER=1\r\nBASE=${moved} # keep this note\r\n`);
    assert.deepEqual(undoEdits("gemini-cli", data).kept, []);
    assert.equal(readFileSync(file, "utf8"), `OTHER=1\r\n# keep this note\r\n${original}`);
  }
});

test("disconnect leaves a replacement assignment and its comment intact", (t) => {
  const { file, data, edits } = fixture(t, `BASE=${relay}\n`);
  applyEdits("qwen-code", edits, data);
  const changed = `export BASE="${relay}/other" # keep this route\n`;
  writeFileSync(file, changed);
  assert.deepEqual(undoEdits("qwen-code", data).kept, [`${file}: BASE`]);
  assert.equal(readFileSync(file, "utf8"), changed);
});
