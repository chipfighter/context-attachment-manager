import assert from "node:assert/strict";
import { appendFileSync, closeSync, fstatSync, mkdtempDisposableSync, openSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readLines } from "../../plugin/src/core/jsonl.ts";

test("the JSONL window keeps byte offsets through long lines, a short read and a split last row", t => {
  const dir = mkdtempDisposableSync(join(tmpdir(), "cam-jsonl-"));
  t.after(() => dir.remove());
  const file = join(dir.path, "history");
  const block = 256 * 1024;
  const prefix = "first\n";
  const rows = ["A".repeat(block - 1), "", "汉".repeat(block), "short", "B".repeat(5 * block), "尾"];
  const complete = prefix + rows.join("\n") + "\n";
  writeFileSync(file, complete + "begun");
  let expected = Buffer.byteLength(prefix);
  const fd = openSync(file, "r");
  try {
    const cut = fstatSync(fd).size;
    let index = 0;
    const end = readLines(fd, expected, cut + block, (bytes, offset) => {
      assert.equal(offset, expected);
      assert.equal(bytes.toString(), rows[index++]);
      expected += bytes.length + 1;
    });
    assert.equal(index, rows.length);
    assert.equal(end, Buffer.byteLength(complete));
    appendFileSync(file, " and finished\nnext\n");
    assert.equal(readLines(fd, end, cut, () => assert.fail("past the observed cut")), end);
    const lines: string[] = [];
    assert.equal(readLines(file, end, fstatSync(fd).size, row => lines.push(row.toString())), fstatSync(fd).size);
    assert.deepEqual(lines, ["begun and finished", "next"]);
  } finally { closeSync(fd); }
});
