import assert from "node:assert/strict";
import test from "node:test";
import { windowLoad } from "./astra-window-load.ts";

test("audio windows evict whole batches and append explicit comparisons without editing old receipts", async () => {
  // Keep the full schedule with very short clips in the ordinary offline suite.
  const run = await windowLoad(48);
  const pcm = 48 * 2 * 3;
  assert.equal(run.uniquePcm, 60 * pcm);
  assert.equal(run.cachedTokens, null);
  assert.deepEqual(run.results.map(({ summary: s }) => [s.name, s.rebuilds, s.recalls]), [
    ["all", 0, 0], ["latest", 59, 5], ["slide4", 56, 5], ["6to2", 14, 5], ["10to2", 7, 5],
  ]);
  for (const { rows, summary } of run.results) {
    assert.equal(rows.length, 126); // one initial request, 60 generations, 60 text tools and 5 comparisons
    assert.equal(summary.appends + summary.rebuilds, 125);
    assert.equal(rows[0].mode, "initial");
    assert.deepEqual(rows.filter(r => r.action === "compare").map(r => [r.batch, r.target]),
      [[12, 1], [24, 13], [36, 25], [48, 37], [60, 49]]);
    for (const [i, row] of rows.entries()) {
      if (i) assert(row.active.includes(row.batch) && row.active.includes(row.target));
      assert.equal(row.http.pcm, pcm * row.active.length);
      assert.equal(row.http.wav, (pcm + 3 * 44) * row.active.length);
      assert(row.http.jsonBytes > row.http.wav * 4 / 3);
      assert(row.http.zstd > 0 && row.incremental.zstd > 0);
      if (row.mode === "append") {
        assert.equal(row.common, 1 + 2 * (i - 1));
        assert.equal(row.incremental.pcm, row.attach ? pcm : 0);
      } else {
        assert.deepEqual(row.incremental, row.http);
      }
      if (row.action === "text") {
        assert.deepEqual(row.active, rows[i - 1].active);
        assert.equal(row.incremental.pcm, 0);
      }
      if (row.action === "compare") {
        assert.equal(row.mode, "append");
        const prior = rows[i - 1].active;
        assert.deepEqual(row.active, summary.name === "all" ? prior : [...prior, row.target]);
      }
    }
  }
  const [all, latest, slide, six, ten] = run.results;
  assert.equal(all.summary.incremental.pcm.total, run.uniquePcm);
  assert.equal(latest.summary.incremental.pcm.total, 65 * pcm);
  assert.equal(slide.summary.incremental.pcm.total, (65 + 56 * 3) * pcm);
  assert.equal(six.summary.incremental.pcm.total, (65 + 14 * 2) * pcm);
  assert.equal(ten.summary.incremental.pcm.total, (65 + 7 * 2) * pcm);
  for (const [result, limit] of [[six, 6], [ten, 10]] as const) {
    const generations = result.rows.filter(r => r.action === "generate");
    assert.equal(generations[limit - 1].active.length, limit);
    assert.deepEqual(generations[limit].active, [limit - 1, limit, limit + 1]);
    assert.equal(generations[limit].mode, "rebuild");
  }
});
