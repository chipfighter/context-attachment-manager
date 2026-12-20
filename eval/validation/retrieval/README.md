# Retrieving similar order screenshots in Codex

[简体中文](README_CN.md) · [Evaluation index](../../README.md) · [Turn counts and checks](cache.json)

This case study was recorded on December 16, 2026 in `db2d96e`. The three pairs on the revised build reused **one set of 50 synthetic screenshots**. With CAM, total input fell 40.4–42.0%, uncached input rose 27.2–94.0% and output increased. These counts cannot establish lower cost or latency.

## Retrieval and scoring

The [fixture](../../../spike/src/acceptance-pages.ts) renders 920 × 568 order pages in a browser. Only the last digit of the order number and a four-digit dispatch PIN differ within each pair. We uploaded five batches of ten and asked for “Ready” with no PINs in replies or notes. The seven follow-ups gave no image IDs or tool instructions.

The [runner](../../../spike/src/eval-order-acceptance.ts) scores the visible reply and records requested IDs, outgoing labels and PNG digests for independent verification. Both arms passed all 12 answer checks in each pair. In every revised run, CAM fetched page 6 by order number, pages 14 and 13 together in that order, then page 3 by position. Editing text, an ambiguous query, an absent order and an unrelated question triggered no fetches. All 12 delivered images matched across the three revised runs. The ambiguity question explicitly asked the model to stop on multiple matches.

## Usage

Windows, Node.js 24.14, signed-in Codex CLI 0.178.0-alpha.5, `gpt-6.2-sol` at low effort. Each arm started a new chat. Values read stock Codex → Codex with CAM. The last column counts images requested in CAM tool arguments. Rows 1–3 document development runs. Rows 4–6 use the same revised build.

| Build, transport, run order | Total input | Uncached input | Cache hit rate | Output | Seconds | Images requested |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| original default CAM first | 471,014 → 337,521 | 41,475 → 76,677 | 91.2% → 77.3% | 83 → 1,910 | 134.4 → 225.0 | 10 |
| original HTTP stock first | 474,898 → 338,522 | 45,559 → 97,692 | 90.4% → 71.1% | 71 → 1,936 | 49.1 → 86.6 | 10 |
| pilot HTTP CAM first | 471,707 → 297,536 | 41,532 → 83,475 | 91.2% → 71.9% | 71 → 2,043 | 51.7 → 87.6 | 4 |
| revised HTTP stock first | 469,733 → 272,602 | 45,058 → 57,293 | 90.4% → 79.0% | 71 → 1,987 | 245.4 → 198.4 | 4 |
| revised default CAM first | 470,773 → 273,743 | 45,147 → 69,614 | 90.4% → 74.6% | 71 → 1,991 | 128.7 → 294.5 | 4 |
| revised default stock first | 471,012 → 280,911 | 41,463 → 80,447 | 91.2% → 71.4% | 71 → 2,017 | 58.2 → 92.9 | 4 |

- The hit rate divides cumulative cache reads by cumulative input. Each completed model request counts once. Each revised run took 16 model requests with CAM and 12 with stock. The original build fetched six extra candidates to resolve ambiguity. The revised build identified multiple matches from notes in all three runs. The [original breakdown](https://github.com/chipfighter/context-attachment-manager/blob/v0.19.0/eval/production/cache.md) records the earlier analysis and caveats.
- Default transport allows fallback. Forced HTTP kept the local proxy on both sides and disabled rewriting and tools for stock. In the final run, batches three and four shared the first 10 and 12 input items with their respective predecessors. Both reported zero cache hits. Local records cannot establish the server-side cause. Some runs overlapped other tests on the host, affecting timings.
- These are repeats of one workload with differences in order and transport. Separate English and Chinese regression tests passed 343 of 366 checks, with 15 of 24 groups fully passing. See `generalChecks` in `cache.json` for failures. We have not established whether the change introduced them.

## Three versions of the same order

A separate 24-page fixture showed the same order on pages 2, 11 and 21 with only the PIN changing. The question gave no hint of multiple versions. The original build revealed all three codes and failed the clarification check. The revised build ran once with and once without forced compaction. Both times Codex asked which batch we meant without retrieving an image or giving a PIN. It fetched only page 11 for the second batch. Asked for the latest and earliest, it retrieved 21 and 2 in order and read both correctly. The test relies on readable identifiers and verifiable batch history.

## Reproduce

Run `node --test spike/src/eval-order-cost.test.ts` from the repository root to check the accounting logic offline. The [summarizer](../../../spike/src/eval-order-cost.ts) accepts completed paired run directories and excludes the compaction operation itself. The 50-page task did not compact. The 24-page compaction case reports behavior only.

Each command below is independent and **uses signed-in plan quota**. Select only the case needed. Install Chrome or Edge and set `CAM_BROWSER` if necessary. Use `db2d96e` to inspect the recorded version. Running today's code repeats the scenario with today's behavior.

```sh
node spike/src/eval-order-acceptance.ts --online --large --seed=94129
node spike/src/eval-order-acceptance.ts --online --large --seed=94129 --stock-first
node spike/src/eval-order-acceptance.ts --online --large --seed=94129 --stock-first --force-http
node spike/src/eval-order-acceptance.ts --online --cam-only --revisions --seed=11813
node spike/src/eval-order-acceptance.ts --online --cam-only --revisions --compact --seed=11813
```
