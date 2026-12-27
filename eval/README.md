# CAM evaluations

**English** · [简体中文](README_CN.md)

The reports below verify specific tasks on the builds tested. No result here establishes a general improvement in retrieval accuracy, cost or speed across agents. For a new comparison, start with the [benchmark protocol and test budget](benchmarks/README.md).

## What we verified

The audio, video and version retrieval reports below are in Chinese. Native playback uses audio from the conversation. The project tests used separately authorized local files.

| Test | Evidence and limits |
| --- | --- |
| [Codex native chat audio](validation/retrieval/native-audio_CN.md) | The final live Astra run took seven requests. Playback matched the original bytes both within the turn and after manual compaction. The compaction request carried no audio. |
| [Codex project WAV recovery · C2](validation/retrieval/codex-c2_CN.md) | In an offline test, all 64 comparisons passed after 64 overwrites under one grant. After deleting the synthetic source and starting a new process, the test recovered 65 versions and 130 requested clips. |
| [Codex autonomous mixing · C3](validation/retrieval/codex-c3_CN.md) | Astra used CAM to audition 20 exports before overwriting them in four synthetic projects. All four requested comparisons with older versions were correct. Eight edits in one turn still caused 56 extra audio transmissions. |
| [Codex HTTP replay across 24 edits · C4](validation/retrieval/codex-c4_CN.md) | The live trial kept the two most recent groups after ten, plus active comparisons. Compressed uploads fell 23.9% versus C3 and uncached input rose by 5,388 tokens. All six immediate comparisons were correct. The final summary withdrew six ratings in error. Only offline tests covered the revised delivery notice. |
| [Codex video versions and sync · C6](validation/retrieval/codex-c6_CN.md) | The panel plays saved MP4s locally. In an offline replay of 24 edits, all six comparisons matched the decoded originals in frames, audio and timing. No live model took part. |
| [Antigravity App images, MP3 and MP4](validation/retrieval/antigravity-a1_CN.md) | In two offline 24-edit replays, all media stayed intact during editing. The next prompt omitted 48 audio and video results for separate files and none for overwritten files. Both runs recovered 24 images. Live model behavior and cache hits remain untested on the current App. |

## Experiments and prototypes

[Early Codex routing · C0/C1](validation/retrieval/codex-c1_CN.md) established 12 baseline cases. All four guided trials chose the experimental tool. Three delivered audio, and one incorrectly rejected a combined result. One unguided trial used the native route.

[Incremental WebSocket audio · C5](validation/retrieval/codex-c5_CN.md) and [model-facing video delivery in C6](validation/retrieval/codex-c6_CN.md) are off by default. Across 24 audio edits, continuous WebSocket delivery sent no extra clips. Switching to HTTP and back caused 13 retransmissions. The video trial uploaded 87.4% fewer bytes over continuous WebSocket than HTTP replay with a 32 MiB target. Both tests ran offline. Live cache behavior and model judgments remain untested.

The earlier Astra prototypes tested [short references and local compaction](validation/retrieval/astra-audio_CN.md), [autonomous editing and playback](validation/retrieval/astra-edit_CN.md) and [retention across 24 edits](validation/retrieval/astra-cycle_CN.md). They used experimental tools. Their results apply only to those prototypes.

## Screenshots, log retrieval and handoff

These results apply to the builds in each report. Codex no longer uses the v0.20 cache predictor to keep screenshots across turns. Cost and cache figures from those runs do not carry over to v0.21.

| Test | Evidence and limits |
| --- | --- |
| [Codex CLI log retrieval](benchmarks/v20-log-host_CN.md) (Chinese) | After a forced disconnect under a simulated 1 MiB limit, stock replay returned 413. With a real CLI and MCP loopback, CAM retrieved lines 175–177 from the second batch with the original line breaks. |
| [Live Codex, pickup locker review](validation/retrieval/v20-pilot.md) | Both delivered all ten answers. CAM recovered one log line and the right original image without hints. A response guard required a resume for the final turn. Total input fell 2.69% and the credit equivalent rose 19.69%. |
| [Codex, short chats and long tasks](benchmarks/v20-general_CN.md) (Chinese) | Offline replay with a simulated 3 MiB request limit. CAM completed 84 screenshots and 21 log steps. Without CAM, the request carrying screenshot 11 was rejected. Both finished at 64 MiB. Estimated costs varied with cache reuse and retrieval. |
| [Codex, 14-turn order review](validation/retrieval/v20-review_CN.md) (Chinese) · [data](validation/retrieval/v20-review.json) | Both arms answered all 14 turns correctly in one paired trial. The candidate used 14.5% less input. The cache hit rate fell by 5.03 percentage points and metered credit equivalents rose by 33.4%. One 429 had no usage report. |
| [Codex, similar orders](validation/retrieval/README.md) · [data](validation/retrieval/cache.json) | Three pairs reused the same 50 screenshots. With CAM, total input fell 40.4–42.0% while uncached input rose 27.2–94.0%. The revised runs also used more output. One pair forced HTTP. These counts do not establish savings. |
| [Codex, version selection](validation/retrieval/README.md#three-versions-of-the-same-order) | In a separate 24-page fixture, Codex asked which batch we meant, then retrieved only page 11. We checked this with and without forced compaction. |
| [Codex, transport](validation/transport/README_CN.md) · [index after compaction](validation/transport/stable-index_CN.md) (Chinese) | The transport comparison used CAM on both sides. The index check used one pair of sessions. Upload bytes, cache reads and answer quality are separate outcomes. |
| [Codex and Gemini in Antigravity App](validation/handoff/antigravity.md) | Two live models exchanged a design choice and checked originals on Windows using the App's conversation API. |
| [Same-machine projects · source preview](validation/handoff/projects.md) | Four client types, 12 directions, version choices and concurrent updates. Separate coverage for live Codex, live Gemini, simulated Claude replies and a Node.js agent. |
| [Codex and Claude Code](validation/handoff/integration.md) | Live Codex, real Claude Code client, simulated Claude responses. This verifies tool calls and delivery. Claude's independent selection remains untested in this case. |

The [SDK example](../sdk/examples/orders.mjs) uses simulated providers. A [separate host check](https://github.com/chipfighter/context-attachment-manager/blob/v0.19.0/eval/production/README.md#handoff-and-usability) used host-supplied order labels and a live Codex model. It did not measure automatic feature writing.

[Historical experiments](archive/README.md) cover v0.20 screenshot retention, retrieval and reconnects, plus earlier keyframe, Claude and media trials.
