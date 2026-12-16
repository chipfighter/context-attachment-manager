# Can an agent find the right screenshot among 50 look-alikes?

**English** · [简体中文](README_CN.md) · [Run data](orders.json) · [SDK](../../sdk/README.md)

**Follow-up** · [Why uncached input rose 84.9% and how the revised build handles multiple versions](cache.md). The original comparison follows.

This controlled Windows test used live Codex and Gemini clients with synthetic orders. Both arms of the 50-page comparison answered correctly. With CAM, Codex fetched just the pages it needed for precise questions. The chat took longer and used more uncached input.

## What counts as a mistake?

1. **Selection**. Map the IDs requested by the model back to the uploaded pages. A correct answer can hide an exhaustive search.
2. **Delivery**. On the CAM side, compare each outgoing image label and SHA-256 digest to the original upload. This checks whether the agent got the image it requested.
3. **Reading**. Check the unique four-digit dispatch PIN from the image. Comparisons must also preserve the order in the question.

The [fixture](../../spike/src/acceptance-pages.ts) renders 920 × 568 order pages in a headless browser. Each pair shares a layout, items, prices, city and status. Only the last digit of the order number and a separately generated dispatch PIN change. We asked the model to acknowledge uploads with “Ready” and keep PINs out of text and notes. No follow-up included an image ID or instructions to call a tool.

## The 50-page run

We uploaded five batches of ten. Page numbers below start at one. A copy edit and an unrelated request used no images.

| Follow-up | Original pages requested with CAM | Answer |
| --- | --- | --- |
| Look up an order by number | Only 6 | Correct PIN |
| Compare look-alikes in reverse order | 14 and 13 in one call | Both PINs in order |
| Supply only city, SKU and status | Six candidates | Ambiguous, as requested |
| Revisit the third page of the first batch | Only 3 | Correct PIN |
| Ask for a nonexistent order | None | Missing, as requested |

All 50 descriptions included the matching order number. We found no dispatch PINs in the upload replies. All ten outgoing image labels across the seven follow-ups matched their originals. We explicitly asked the model to stop on ambiguity.

## When even the order number matches

In a separate 24-page run, pages 2, 11 and 21 showed the same order in three batches. Only the PIN changed. Pages 11 and 21 had identical descriptions. We asked for the order's PIN without mentioning different versions.

- With CAM, Codex fetched all three matches together and read every PIN correctly. It gave the latest first, listed both older codes and recommended checking before dispatch.
- Stock Codex gave the latest PIN and warned that two earlier screenshots differed. Neither asked which version to use. Both failed the strict check for withholding all codes.
- Both answered correctly when asked about batch two and then for the newest and earliest codes in that order. Earlier answers had already revealed some or all codes. CAM made no further image calls, so these follow-ups do not count as independent visual retrievals.

Correct delivery of several originals does not guarantee clarification. A host that needs a unique record should verify the current version before taking action.

**Why the descriptions changed** · In an earlier 24-page run, one shared description covered every page. Codex fetched all 24 in three batches to answer the question about page 6. We asked the model to distinguish records on the same screen with a short visible reference and omit secrets, payment and contact details. It then fetched page 6 alone. Across seven follow-ups, requested images fell from 97 to 10. Compared with the previous CAM run, total input fell 39.1% and uncached input fell 55.6%. Run order changed and model behavior varies. Counts refer to tool arguments. Later requests in a turn can carry the same images again.

## Tokens and time

One run per setting. Values read **stock Codex → Codex with CAM**. They include uploads, follow-ups and tool calls. Elapsed time sums turn durations and is sensitive to background load, retries and service conditions.

| Scenario | Input tokens | Uncached input | Output tokens | Requests | Time |
| --- | ---: | ---: | ---: | ---: | ---: |
| 24 pages, previous | 254,304 → 404,504 | 27,245 → 104,112 | 61 → 785 | 10 → 18 | 28.7 → 106.7 s |
| 24 pages, revised | 254,505 → 246,443 | 23,520 → 46,276 | 61 → 904 | 10 → 15 | 52.9 → 56.0 s |
| 50 pages, revised | 471,014 → 337,521 | 41,475 → 76,677 | 83 → 1,910 | 12 → 17 | 134.4 → 225.0 s |
| 24 pages, compacted | 255,288 → 252,173 | 50,727 → 54,624 | 61 → 908 | 10 → 15 | 56.2 → 65.6 s |
| 24 pages, repeated order, different questions | 200,145 → 164,853 | 20,951 → 40,842 | 83 → 884 | 8 → 10 | 35.8 → 63.0 s |

At 50 pages the total fell by 133,493 input tokens (−28.3%) while uncached input rose by 35,202 (+84.9%). Across the seven follow-ups alone, stock Codex reused 315,088 of 315,356 input tokens, leaving just 268 uncached. CAM used 10,880 uncached. Descriptions, changing an image into an ID and additional tool calls can all affect usage. The test does not isolate their individual contributions or establish savings on a bill.

The [runner](../../spike/src/eval-order-acceptance.ts) sums `thread/tokenUsage/updated.last` for completed model requests and subtracts cached input to get uncached input. The revised 24-page stock run had two retries. The compaction operation itself reported zero input and output. We excluded that operation's usage and duration from the table and JSON. Its cost is unknown. Across just the six follow-ups after compaction, uncached input fell from 23,663 to 18,972 (−19.8%). It still rose 7.7% across all measured turns in that run.

## Handoff and usability

- **Live clients**. We chose page 7 from 12 similar drafts in Codex. A fresh Gemini session recalled that decision with zero images, requested only page 7 for a detail, then requested 7 and 8 together for comparison. After switching to page 1, a fresh Codex session fetched just page 1. The final seven steps passed, including all three visual questions. Selection relied on the stated preference and upload order. Earlier trials saw ambiguous wording about four digits, source retries, one missing handoff and a qualified answer. We clarified the field and decision wording, checked source replays and allowed more time for local records to appear.
- **Isolation**. The [offline test](../../spike/src/eval-production-isolation.ts) used synthetic client records and predetermined IDs. It verified 224 ordered originals in 29 allowed cases and zero images in 59 cases that should abstain. Previously a newer set above the 20-image limit could cause a fallback to older drafts in the same project. Four of 16 boundary cases returned eight stale images in total. After the fix, all 88 cases passed. The cross-client limit remains 20 images per set. The 50-page test stayed within one Codex conversation.
- **Custom harness**. An [isolated host](../../spike/src/eval-sdk-host.ts) installed the tarball offline with the desktop plugin disabled. A simulated shop supplied 12 screenshots and order metadata. Another tenant could not fetch them. Live Codex retrieved page 8 in one call and read its PIN. Early attempts repeated calls because the host did not display image strings correctly in Code Mode. The final bridge forwards the image URLs. Hosts supply authorization, descriptions and original history.
- **Model regressions**. Three GPT-6 models ran in English and Chinese at low effort. Twelve of 18 groups passed every check. Totals were 45/48 for placeholders, 27/30 for requesting missing images and 158/168 for feature lines, or 230/246 overall. Failures included missed images, omitted feedback, incorrect position and reports that a reselected image was still missing. All six post-compaction close-up selections passed. These failures have not been attributed to this change.
- **User effort**. No manual image picking, importing or pairing was needed. Desktop handoff requires matching local profiles, a common project directory and the same CAM engine. Data can reach another provider. See [limits and opt-out](../../INSTALL.md#visual-handoff). We exercised the App’s built-in conversation API. Desktop drag-and-drop, human usability, a live Claude model and other operating systems remain untested in this experiment.

## Reproduce

We used Windows, Node.js 24.14, Codex 0.178.0-alpha.5 (`gpt-6.2-sol`, low) and Antigravity App 2.41.1 (`gemini-4-hydrogen-tiered-high`). Use Chrome or Edge and set `CAM_BROWSER` if necessary. Commands with `--online` consume signed-in model plan usage. Read the [App prerequisites](../handoff/antigravity.md#reproduce) and [build the SDK archive](../../sdk/README.md) first.

```sh
node spike/src/eval-production-isolation.ts
node spike/src/eval-order-acceptance.ts --online --stock-first --seed=73021
node spike/src/eval-order-acceptance.ts --online --large --seed=94129
node spike/src/eval-order-acceptance.ts --online --compact --stock-first --seed=35223
node spike/src/eval-order-acceptance.ts --online --revisions --seed=11813
node spike/src/eval-antigravity-handoff.ts --online --similar
node spike/src/eval-sdk-host.ts --offline sdk/context-attachment-manager-sdk-0.1.0.tgz
node spike/src/eval-sdk-host.ts --online sdk/context-attachment-manager-sdk-0.1.0.tgz
node spike/src/eval-order-results.ts local/order-acceptance/run-XXXXXX
```

Replace the last argument with an actual run directory. The summarizer accepts several directories in order. The JSON follows table order. The first group used the earlier feature prompt with CAM first. Raw sessions and screenshots stay outside the repository. [Earlier evaluations](../README.md)
