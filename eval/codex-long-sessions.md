# CAM Real-World Long Multimodal Session Review

**English** · [简体中文](codex-long-sessions_CN.md) · [Evaluation index](README.md) · [Multi-version session telemetry](codex-history-telemetry.md)

**In the same video review task, why did stock Codex take 21 model requests while CAM took 5?**

Both arms answered both user questions. When stock Codex re-read the video, the high-definition upload failed after nearly five minutes and the model fell back to a lighter file. With CAM, the model retrieved four relevant stills from conversation history and answered directly. Across both questions, total wait time dropped from **8 min 13 s** to **1 min 45 s**. On the second question alone, CAM was about 13 s slower.

**The decisive capability was recovering the right previously seen versions.** When earlier frames are enough to answer the question, the model can skip re-uploading and re-inspecting a large video.

| Two real projects | Stock Codex | Codex + CAM | Verified outcome in this run |
|---|---|---|---|
| A · Compare revised video frames and design the next segment | Both questions completed in 492.58 s | Both questions completed in 104.80 s | 6 min 28 s less wait; total input −75.6% |
| B · Recover a selected poster from a huge forked session | After connecting, auto-compaction dropped 5 times and stopped around 401 s | Compaction finished at ~100 s; answer completed at ~126 s | CAM retrieved the exact original plus two previews; stock produced no final answer |

Each condition ran once. **Do not generalize one run's timing ratio into a universal speedup, and do not treat weighted token estimates as a fixed subscription bill reduction.** Waiting time, metered usage, cost sensitivity and local replays are reported separately below.

## 1. Test setup

Both arms used the same Codex CLI (`0.180.0-alpha.5.1`), GPT-6.3 Astra at `max` reasoning effort, and the official service. Stock ran without CAM; the candidate ran frozen CAM build `64de151` (`v0.24.0` baseline). Each pair started from the same history cutoff with identical assets and natural-language prompts—no target image IDs or file paths were supplied. Run order alternated between Project A and Project B.

- **Project A** resumed before user message 44 after five summary compactions. Question 1 asked for visual differences between a revised clip and the earlier version; Question 2 asked to design the next segment using the previously approved visual style.
- **Project B** resumed before user message 71 across three parent compactions plus forked history, with 141 image slots (including duplicates) at the starting point. It asked to judge composition, lighting and pose on a previously chosen poster.

These tests measure continuing real long projects whose earlier history already contained CAM annotations and tool outputs visible to both arms. They do not measure where a session started without CAM from turn 1 would first fail. Default WebSocket, auto-compaction, reconnect, retry and HTTP fallback logic remained enabled on both sides.

**Timing scope.** Measured from prompt submission to the complete final answer, including thinking, tools and waits. Opening history is tracked separately; no artificial user think time was inserted between questions. Tools can run in parallel, so individual tool durations cannot be added onto total wait time. Values are rounded from raw milliseconds.

## 2. Project A · Two identical questions, two different paths

### What each arm inspected

**Stock Codex** found the right files. Its video tool first read metadata for the revised clip (39.35 s). Reading the older HD file timed out after 298.15 s of uploading, so the model switched to a lighter version (64.66 s). Verification matched two local images byte-for-byte plus seven video frames matching the source timestamps (downscaled frames were verified visually rather than by raw file hash).

**Codex + CAM** requested four relevant stills from history. The first call returned three and the model fetched the fourth in a follow-up call. All four matched the originals byte-for-byte and appeared with matching digests in the next upstream request, without re-uploading the video. Both arms saw the same key frame, caught the same motion-direction and hand-pose issues, and preserved the approved art direction in Question 2.

Visual stills were sufficient for this question. Judging edit pacing, lip-sync or audio-visual timing still requires continuous video or audio.

### Where the 21 vs. 5 requests went

Each row counts metered model responses grouped by the action issued in that step (one `exec` response can bundle multiple tool actions).

| User task | Model step action | Stock | CAM |
|---|---|---:|---:|
| Q1 · Compare visuals | Tool execution (`exec`) | 9 | 3 |
| Q1 · Compare visuals | Poll running tool job (`wait`) | 10 | 0 |
| Q1 · Compare visuals | Final answer | 1 | 1 |
| Q2 · Design next segment | Final answer | 1 | 1 |
| **Total** | **Both questions** | **21** | **5** |

**All 16 extra requests occurred in Question 1** (6 more `exec` steps and 10 `wait` polls). The 10 polls do not mean 10 upload failures; both arms chose their own tools autonomously.

| User wait | Stock | CAM | Difference |
|---|---:|---:|---:|
| Q1 · First concrete judgement | 129.87 s | 76.87 s | CAM ~53 s earlier |
| Q1 · Complete answer | 477.43 s | 76.87 s | CAM 400.56 s faster |
| Q2 · Complete answer | 15.14 s | 27.93 s | CAM 12.79 s slower |
| **Total complete wait** | **492.58 s** | **104.80 s** | **CAM 387.78 s less wait** |

In Q2, CAM's local preparation took ~0.47 s while the model produced 598 more output tokens, so the 12.79 s gap cannot be attributed solely to local proxy overhead.

## 3. Why did fewer requests produce a lower cache hit rate?

Cache hit rate is **total cached input tokens ÷ total input tokens**. It measures prefix reuse, not whether each request was necessary.

| Project A | Stock | CAM |
|---|---:|---:|
| Total input | 1,731,701 | 422,737 |
| Cached input | 1,651,697 | 340,282 |
| Uncached input | 80,004 | 82,455 |
| Output (incl. reasoning) | 2,583 | 2,017 |
| **Combined hit rate** | **95.38%** | **80.49%** |
| First resumed request hit rate | 12.91% | 11.80% |
| First request share of total input | 4.29% | 19.24% |
| Hit rate excluding first request | 99.08% | 96.86% |
| Q2 only | 97.78% | 96.36% |

Breaking down first request, waits and follow-ups explains the paradox:

1. **Both arms hit exactly 9,600 tokens on the first request** (74,363 input for stock vs. 81,328 for CAM). Because CAM ran far fewer subsequent requests, that cold first request made up nearly one-fifth of CAM's denominator.
2. **Stock's 10 `wait` polls accounted for 837,656 input tokens** (48.37% of its total input) at a 99.20% cache hit rate—inflating its headline hit rate while inflating total token consumption.
3. **A smaller real gap remained afterward.** Excluding the first request, CAM was still 2.22 percentage points lower: 1,311,415 fewer cached tokens read, and 2,451 (+3.06%) more uncached input tokens.

## 4. Weighted cost estimate and sensitivity

Using the repository's historical relative weights (**20** uncached input : **1** cached read : **100** output incl. reasoning—an analytical assumption, not official subscription billing):

| Project A (both questions) | Stock weighted units | CAM weighted units | Delta |
|---|---:|---:|---:|
| Uncached input × 20 | 1,600,080 | 1,649,100 | +49,020 |
| Cached reads × 1 | 1,651,697 | 340,282 | −1,311,415 |
| Output × 100 | 258,300 | 201,700 | −56,600 |
| **Total** | **3,510,077** | **2,191,082** | **−1,318,995** |
| **Normalized (Stock = 100)** | **100.00** | **62.42** | **−37.58%** |

Split by question, CAM was **−41.93%** on Question 1 and **+41.78%** on Question 2:

| Per question | Uncached input | Cached reads | Output (incl. reasoning) | Weighted units |
|---|---:|---:|---:|---:|
| Q1 · Stock | 78,022 | 1,564,524 | 2,027 | 3,327,664 |
| Q1 · CAM | 79,374 | 258,685 | 863 | 1,932,465 |
| Q2 · Stock | 1,982 | 87,173 | 556 | 182,413 |
| Q2 · CAM | 3,081 | 81,597 | 1,154 | 258,617 |

Because most savings came from avoiding 1.31M redundant cached reads, the weighted drop is sensitive to how cached reads are priced:

| Assumed cache-read weight | Weighted reduction (both questions) |
|---:|---:|
| 1 | 37.58% |
| 0.5 | 24.71% |
| 0.1 | 6.86% |
| 0 | 0.41% |

Only metered model usage is included; external video-tool overhead and unmetered failed attempts are excluded, and actual subscription deductions are unknown. **75.6% is total input reduction and 37.58% is a weighted estimate—neither equals a guaranteed bill discount.**

## 5. Project B · Surviving auto-compaction on a huge fork

Both arms naturally triggered auto-compaction before answering. The user referred to the poster only by prior selection order, without filenames.

**Stock Codex** established a WebSocket connection, then hit five stream drops at roughly 77, 158, 241, 322 and 401 s (four reconnects). It reached the test's retry guard without a compaction result, usage receipt or final answer.

**Codex + CAM** finished auto-compaction at 99.66 s and delivered the complete answer at 126.41 s. The model retrieved the selected original artwork plus two aspect-ratio previews—all three verified byte-for-byte against the originals.

Because stock produced no answer or metered usage, **no speedup ratio or cost delta is claimed for Project B.**

| Project B · CAM metered usage | Requests | Input | Cached | Uncached | Output (incl. reasoning) | Hit rate |
|---|---:|---:|---:|---:|---:|---:|
| Auto-compaction | 1 | 278,225 | 9,600 | 268,625 | 3,275 | 3.45% |
| Post-compaction fetch & answer | 3 | 152,943 | 99,965 | 52,978 | 501 | 65.36% |
| **Total** | **4** | **431,168** | **109,565** | **321,603** | **3,776** | **25.41%** |

Compaction alone represented **83.5%** of Project B's uncached input (recovered from the separate compaction receipt because the client resets counters after compaction).

### Transport path on the live runs

Both CAM runs fell back from WebSocket to HTTP on their own (media handling in A; history rewrite on resume in B).

| Live CAM record | HTTP requests | Body received from host | Body sent upstream | First local prep | Subsequent local prep |
|---|---:|---:|---:|---:|---:|
| A | 5 | 86.70 MB | 13.05 MB | 14.22 s | 0.47–0.81 s |
| B | 4 | 253.40 MB | 5.26 MB | 18.80 s | ≤ 0.34 s |

In Project B, the first request body shrank from **192.92 MB to 1.93 MB**, though initial local ingestion and history checks still took 18.80 s. Stock direct upload byte totals are unknown, so the two byte columns are not subtracted as net savings versus stock.

### Accounting across both projects

Four independent runs issued 6 prompts and produced 5 final answers across **30 metered responses** (21 + 5 + 4), plus 5 stock compaction interruptions and 1 local CAM fallback (36 attempts conservatively). Total metered tokens: 2,585,606 input (2,101,544 cached, 484,062 uncached) and 8,376 output.

## 6. Why both 97.71% long-term and 80.49% in this pair are true

Long-term usage across both full sessions amortizes cold starts, compactions and reconnects over thousands of follow-up requests. See [multi-version session telemetry](codex-history-telemetry.md) for the full cross-version breakdown, cache dip audit and latency percentiles.

| Long-term real usage | User messages | Metered responses | Weighted hit rate | Median per user message | Median per response |
|---|---:|---:|---:|---:|---:|
| Project A | 63 | 2,091 | 97.90% | 99.00% | 99.61% |
| Project B | 78 | 1,682 | 97.49% | 98.45% | 99.44% |
| **Combined** | **141** | **3,773** | **97.71%** | **98.78%** | **99.54%** |

These histories spanned multiple CAM builds without a parallel stock control from turn 1, so they do not guarantee 99% hits or higher long-term hit rates than stock.

- **Historical byte verification:** Across 148 historical image-fetch calls covering 433 numbered slots (143 in A, 290 in B), every delivered image matched its original byte-for-byte; 162 were additionally matched in order in the immediately following upstream request.
- **Live selection verification:** Without target IDs, CAM retrieved the 4 relevant frames in A and the 1 original + 2 previews in B—all 7 matched originals byte-for-byte and appeared in the next upstream request.

## 7. Engineering improvements validated on real traces

### Locating where time was spent

A 41-request stretch in Project B had a **99.78%** input cache hit rate while carrying 144 historical image slots into CAM on every request. The host handed CAM **8.04 GB** of compressed bodies; CAM sent **88.18 MB** upstream, spending **264.59 s** in local preparation. Out of 866 historical HTTP requests matched with worker timings and usage, 233 spent ≥ 10 s in local prep.

### Replaying 22 real requests (`v0.23.0` vs. `v0.24.0` dev build)

| Cumulative local prep | v0.23.0 | Candidate build | Faster requests | Time reduction |
|---|---:|---:|---:|---:|
| Project A (15 requests) | 67.32 s | 58.63 s | 11 / 15 | 12.9% |
| Project B (7 requests) | 25.87 s | 17.67 s | 7 / 7 | 31.7% |
| **Total (22 requests)** | **93.19 s** | **76.30 s** | **18 / 22** | **18.1%** |

All 161 outbound image slots matched historical order and content digests.

### Speeding up the first request after compaction

For a Project A request (~6 MB decoded, ~1.41 GB visible history), avoiding unnecessary large media buffer copies and deferring worker idle expiry until response completion cut preparation latency (`f9145ed` vs. `64de151`):

| Same reconstructed input | Before | After |
|---|---:|---:|
| Cold worker, first request after compaction | 10.118 s | 7.220 s |
| Warm reused worker, first request after compaction | 1.648 s | 1.179 s |
| Warm reused worker, next two requests | 1.039 s, 1.372 s | 0.587 s, 0.549 s |

### Replaying huge forks as WebSocket deltas

Rebuilding the 41-request Project B sequence (~1.40 GB history) across three simulated local WebSocket connections produced 3 rebuilt initial frames and **38 byte-identical incremental frames**:

| Same 3 simulated connections | Host body handed in | Body sent to mock upstream | Local connect & processing |
|---|---:|---:|---:|
| Direct passthrough reference | 794.46 MB | 794.46 MB | 1.96 s |
| CAM, cold image fingerprints (2 runs) | 794.46 MB | 11.69 MB | 34.09 s, 34.12 s |
| CAM, warm image fingerprints | 794.46 MB | 11.69 MB | 19.16 s |

Mock upstream received ~783 MB less payload at a local compute cost of ~17–32 s; net end-to-end gain depends on client transport choice, uplink speed and model tool choices.

## 8. Scope across Claude Code and Antigravity

Codex, Claude Code and Gemini in Antigravity App share the core image indexing, omission and retrieval logic, and each has live-model image retrieval records. **The speed, cache and cost comparisons above cover Codex CLI only**; Codex's WebSocket and fork optimizations do not automatically transfer to the other two clients.

## 9. Standalone summary

> In a paired continuation of a real video review project, both stock Codex and Codex + CAM completed both prompts. Stock hit a nearly 5-minute HD upload failure before falling back; CAM recovered four previously seen stills from history. Total metered requests dropped from 21 to 5, wait time fell from 8 min 13 s to 1 min 45 s, and total input fell 75.6% (Q2 alone was ~13 s slower with CAM). Single-run observation; actual billing impact is unknown.
>
> In a second huge forked session, CAM completed auto-compaction and retrieved the selected poster original plus two previews in ~126 s, while stock hit five compaction stream drops over ~401 s without reaching a final answer.

This report contains only anonymized summaries and aggregate counts—no raw conversations, assets, accounts, session identifiers or local paths.
