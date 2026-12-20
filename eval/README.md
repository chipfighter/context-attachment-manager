# CAM evaluations

**English** · [简体中文](README_CN.md)

The reports below verify specific tasks on the builds tested. No result here establishes a general improvement in retrieval accuracy, cost or speed across agents. For a new comparison, start with the [benchmark protocol and test budget](benchmarks/README.md).

## What we verified

| Test | Evidence and limits |
| --- | --- |
| [Live Codex, pickup locker review](validation/retrieval/v20-pilot.md) | Both delivered all ten answers. CAM recovered one log line and the right original image without hints. A response guard required a resume for the final turn. Total input fell 2.69% and the credit equivalent rose 19.69%. |
| [Codex, short chats and long tasks](benchmarks/v20-general_CN.md) (Chinese) | Offline replay with a simulated 3 MiB request limit. CAM completed 84 screenshots and 21 log steps. Without CAM, the request carrying screenshot 11 was rejected. Both finished at 64 MiB. Estimated costs varied with cache reuse and retrieval. |
| [Codex, 14-turn order review](validation/retrieval/v20-review_CN.md) (Chinese) · [data](validation/retrieval/v20-review.json) | Both arms answered all 14 turns correctly in one paired trial. The candidate used 14.5% less input. The cache hit rate fell by 5.03 percentage points and metered credit equivalents rose by 33.4%. One 429 had no usage report. |
| [Codex, similar orders](validation/retrieval/README.md) · [data](validation/retrieval/cache.json) | Three pairs reused the same 50 screenshots. With CAM, total input fell 40.4–42.0% while uncached input rose 27.2–94.0%. The revised runs also used more output. One pair forced HTTP. These counts do not establish savings. |
| [Codex, version selection](validation/retrieval/README.md#three-versions-of-the-same-order) | In a separate 24-page fixture, Codex asked which batch we meant, then retrieved only page 11. We checked this with and without forced compaction. |
| [Codex, transport](validation/transport/README_CN.md) · [index after compaction](validation/transport/stable-index_CN.md) (Chinese) | The transport comparison used CAM on both sides. The index check used one pair of sessions. Upload bytes, cache reads and answer quality are separate outcomes. |
| [Codex and Gemini in Antigravity App](validation/handoff/antigravity.md) | Two live models exchanged a design choice and checked originals on Windows using the App's conversation API. |
| [Codex and Claude Code](validation/handoff/integration.md) | Live Codex, real Claude Code client, simulated Claude responses. This verifies tool calls and delivery. Claude's independent selection remains untested in this case. |

The [SDK example](../sdk/examples/orders.mjs) uses simulated providers. A [separate host check](https://github.com/chipfighter/context-attachment-manager/blob/v0.19.0/eval/production/README.md#handoff-and-usability) used host-supplied order labels and a live Codex model. It did not measure automatic feature writing.

[Historical experiments](archive/README.md) include the older keyframe and Claude comparisons, media policies and intermediate transport trials. Consult them when investigating those versions.
