# Why did uncached input rise by 84.9% with fewer images?

[简体中文](cache_CN.md) · [Paired measurements](cache.json) · [Workload and scoring](README.md)

In the original 50-page test, stock Codex used 41,475 uncached input tokens and Codex with CAM used 76,677. The difference was 35,202, or 84.9%. Billing also depends on output and the applicable cache and input prices.

## Accounting for the 35,202 extra tokens

| Stage | Additional uncached input | Share of difference |
| --- | ---: | ---: |
| First ten uploads | 5,410 | 15.4% |
| Four subsequent batches of ten | 19,180 | 54.5% |
| First model request in each of seven follow-ups | 3,329 | 9.5% |
| Subsequent requests on turns with image retrieval | 7,283 | 20.7% |

The first request had 1,698 additional input tokens. Stock Codex also reused 3,712 tokens while CAM had zero hits. Those figures sum to 5,410. Later uploads accounted for the largest share. Stock Codex could often reuse almost its entire previous input. CAM replaces the previous originals with text, moving the first difference earlier and ending reuse of that original prefix. The last row includes work such as tool discovery. It does not measure image encoding alone.

## What we could observe

- When a verified Codex main conversation in auto mode starts its images with at least four uploads in one message, a shorter combined instruction covers recording and retrieval from the start. The older version inserted another instruction on the second batch. In the matched HTTP runs, the first changed item on batch two moved from a developer instruction to the previous upload message.
- IDs, descriptions and retrieval instructions stay in the placeholders. CAM can omit a second copy of four or more consecutive hidden metadata lines from the outgoing assistant message only if the placeholders contain the exact descriptions and there is a separate visible reply. It retains text where clipping, ratings or annotations would make this unsafe. Original local records and images remain intact.
- We asked the model to include distinguishing fields such as reference, region, status and SKU. For the deliberately underspecified lookup, older runs fetched six candidates. The revised runs could identify multiple matches from the descriptions. The model still decides when to request originals.
- The harness compares adjacent full requests locally and records the number of identical input items, the first changed role and whether tools, instructions and the cache key match. On batch five of one revised default run the first 14 items, tools, instructions and key all matched. Reported cache hits were zero. The client cannot establish internal routing, eviction or any single provider-side cause.

## Live measurements

Windows, signed-in Codex, `gpt-6.2-sol`, low effort. Each arm used a new chat. We verified identical PNG content across all runs of 50 browser-rendered synthetic orders. Values read stock Codex → Codex with CAM.

| Run | Total input | Uncached input | Uncached change | Images requested |
| --- | ---: | ---: | ---: | ---: |
| Original, default, CAM first | 471,014 → 337,521 | 41,475 → 76,677 | +84.9% | 10 |
| Original, both HTTP, stock first | 474,898 → 338,522 | 45,559 → 97,692 | +114.4% | 10 |
| Intermediate, both HTTP, CAM first | 471,707 → 297,536 | 41,532 → 83,475 | +101.0% | 4 |
| Revised, both HTTP, stock first | 469,733 → 272,602 | 45,058 → 57,293 | +27.2% | 4 |
| Revised, default, CAM first | 470,773 → 273,743 | 45,147 → 69,614 | +54.2% | 4 |
| Revised, default, stock first | 471,012 → 280,911 | 41,463 → 80,447 | +94.0% | 4 |

Both arms passed all 12 turn checks in each revised run. CAM fetched page 6 for a single order, pages 14 and 13 together in question order, and page 3 by position. Other follow-ups requested no images. All 12 outgoing labels across the three runs matched their PNG content. We found no dispatch PINs in the upload replies.

**Consistent observations** · Total input fell 40.4% to 42.0% versus stock. Across the seven follow-ups, the three revised runs used 4,818, 4,905 and 5,719 uncached tokens. The two earlier runs used 10,880 and 9,592. Stock Codex needed just 256 to 268. The ambiguity question that previously took six images needed none in all three revised runs. Model requests went from 17 to 16, compared with 12 for stock.

**Remaining variability** · On the final run with stock first, batches three and four shared the first 10 and 12 input items with their respective predecessors. Both reported zero cache hits. Those batches accounted for 40,413 uncached tokens. The full run exceeded the original 84.9% result. The two revised default runs took 128.7 and 58.2 seconds for stock and 294.5 and 92.9 seconds with CAM. Output was 71 tokens in both stock runs and 1,991 and 2,017 with CAM. Some runs overlapped other tests on the host. These single observations cannot establish a speedup, billing savings or a general advantage for HTTP.

## Three versions of the same order

In a separate 24-page fixture, uploads 2, 11 and 21 showed the same order with only the dispatch PIN changing. Previously, asking for the PIN elicited all three codes. In two revised runs, with and without forced compaction, Codex first asked which of the three batches to use. It fetched no image and gave no PIN. When asked about batch two, it fetched page 11 only. When asked for the newest and earliest codes, it fetched pages 21 and 2 in one call. All four follow-up answers were correct, and outgoing bytes matched the requested order.

The clarification uses the verified Codex question, available uploads, image digests and a record ID in the descriptions. It does not copy field values into developer instructions. It covers common English and Chinese single-value questions, including time, batch and status qualifiers. Illegible references, missing descriptions, unusual wording and queries about several records remain limitations. The model acts on the instruction. Hosts should verify the intended version before taking an action that requires a unique match.

## Regression checks and reproduction

We tested `gpt-6-sol`, `gpt-6-luna` and `gpt-6-astra` in English and Chinese at low effort. Fifteen of 24 groups passed every check, with 343 of 366 checks passing overall. Placeholders scored 47/48, missing images 24/30, automatic selection 112/120 and feature lines 160/168. All eight automatic selection failures were Luna answer checks after retrieving the intended IDs. The general feature tests exercised ordinary instructions. The orders above exercised the new batch instructions. We have not established whether this change introduced the failed checks.

Use the [original test environment](README.md#reproduce). Online commands consume signed-in plan usage. Substitute one or more completed paired directories in the last command. The [accounting script](../../spike/src/eval-order-cost.ts) reads turn data and excludes the compaction operation. Default transport allows fallback. Both HTTP arms retained the local proxy, with CAM tools and rewriting disabled for stock. The original runtime was `a970708`. The intermediate run documents a development step.

```sh
node spike/src/eval-order-acceptance.ts --online --large --seed=94129
node spike/src/eval-order-acceptance.ts --online --large --seed=94129 --stock-first
node spike/src/eval-order-acceptance.ts --online --large --seed=94129 --stock-first --force-http
node spike/src/eval-order-acceptance.ts --online --cam-only --revisions --seed=11813
node spike/src/eval-order-acceptance.ts --online --cam-only --revisions --compact --seed=11813
node spike/src/eval-order-cost.ts local/order-acceptance/run-XXXXXX
```
