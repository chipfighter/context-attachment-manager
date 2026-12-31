# Multi-Version Telemetry Across Two Real Long Codex Sessions

**English** · [简体中文](codex-history-telemetry_CN.md) · [Evaluation index](README.md) · [Paired live comparison](codex-long-sessions.md)

This report summarizes read-only telemetry from two real, heavy multimodal creative sessions (anonymized as **Project A** and **Project B**) that ran continuously across multiple CAM releases (`v0.21.3`, `v0.22.4`, `v0.23.0`, through the `v0.24.0` optimization baseline).

Cutoff: 2026-12-30 (product audit cutoff 12:17 UTC+9; cache and latency audit cutoff 13:04 UTC+9). Both sessions spanned multiple CAM builds and segmented rollout histories **without a parallel stock Codex control from turn 1**. These numbers characterize real-world long-session delivery stability, cache structure, payload reduction, oversized-request survival and local latency—they do not represent net billing savings versus stock from turn 1. For direct paired runs against stock Codex on `v0.24.0`, see the [paired live comparison](codex-long-sessions.md).

## 1. Cross-version delivery reliability and cache hit rates

Segmented by active engine build, counting unique `(session, turn, image ID)` targets (including unmetered/failed attempts; cache hit rates cover all metered responses in each segment):

| Build window | Cache hit rate | Delivered on first call | Delivered by end of turn | Full batch complete |
|---|---:|---:|---:|---:|
| Dec 27 early (frequent dev build switches) | 97.96% | 13 / 65 | 13 / 65 | 1 / 12 |
| `v0.21.3` stable build | 97.66% | 80 / 93 | 90 / 93 | 21 / 25 |
| `v0.22.4` | 97.73% | 208 / 227 | 226 / 227 | 69 / 80 |
| `v0.23.0` | 97.73% | 44 / 63 | 60 / 63 | 19 / 28 |

- Early rapid build switching accounted for 72 closed-connection attempts (including retries). Once stabilized on `v0.21.3`–`v0.23.0`, end-of-turn image delivery held at **96.8%–99.6%** (`v0.23.0` was 60 / 61 excluding one unpaired two-image call; the remaining miss was a protected mixed audio-video group).
- Across all 145 identifiable fetch groups (527 requested slots): 72 hit early connection closes, 8 transport errors, 21 hit the 16 MiB single-batch limit requiring splits, 2 mixed groups, 2 missing results, and 28 were truncated by the host after returning labels. **All 394 actually delivered image results matched their original IDs byte-for-byte (100%).**
- Across both sessions (**991 indexed image IDs**—243 in A, 748 in B—and **27 history compaction records**: 8 new summaries + 19 audio-budget trims), **97 of 394 deliveries** (66 unique old IDs: 33 tool outputs, 26 generated images, 7 local views) came from pre-compaction history; **64 of those 66 IDs** no longer had matching image bytes in active post-compaction history prior to retrieval.

## 2. Cache hit curve and dip diagnosis across 815M input tokens

Through 2026-12-30 13:04 UTC+9, the two main sessions recorded **3,620 metered responses** totaling **815,565,120 input tokens** (**797,160,426 cached**, **18,404,694 uncached**).

| Slice | Project A | Project B | Combined |
|---|---:|---:|---:|
| All metered responses | 97.98% (1,938) | 97.49% (1,682) | **97.74%** (3,620) |
| Excluding post-upgrade first reqs & ≥10-min pauses | 98.28% (1,926) | 97.83% (1,663) | **98.07%** (3,589) |
| Also excluding prior aborts, errors & new conns (keeping compactions) | 98.38% (1,915) | 98.11% (1,639) | **98.25%** (3,554) |
| **Continuous-use sample** (also excluding first req post-compaction) | **99.15%** (1,891) | **98.14%** (1,636) | **98.67%** (3,527) |
| Continuous sample · first request per user message | 92.45% (35) | 82.50% (51) | **86.57%** (86) |
| Continuous sample · subsequent in-turn requests | 99.28% (1,856) | 98.59% (1,585) | **98.95%** (3,441) |

- **Concentrated cache dips:** Only **41 of 3,620 requests (1.13%)** fell below 10% cache hit (all hitting 9,600 tokens), yet they generated **54.78%** of total uncached input (10,081,267 tokens). First-matched preceding events:
  - Immediately after host audio-budget trims: 13 requests (all during an intensive voiceover turn in Project A; 19 trims accounted for 36.77% of Project A's uncached input);
  - Prior abort, failure or new connection: 6 requests;
  - First request after a CAM version switch: 5 requests;
  - Pause ≥ 10 minutes: 5 requests (all 8 pauses > 2 hours dropped below 10%);
  - Remaining dips in the continuous sample: 12 requests (mostly coinciding with cross-turn image-set changes or audio-list state changes).
- Excluding the 13 audio-trim dips, **27 of the other 28 dips bounced back above 95% on the very next request**.
- The 8 true summary compactions shrank pre-compaction context (~420k tokens) to ~25k–60k tokens, contributing only 238,274 uncached tokens in total.

## 3. HTTP body reduction and over-256-MiB request survival

Across **971 matched successful zstd-encoded HTTP requests** retained with full transfer fields:

| Session | Matched HTTP requests | Host compressed body → Sent upstream | Reduction | Median rewrite | Median local prep | Median TTFB | Median request total |
|---|---:|---:|---:|---:|---:|---:|---:|
| Project A | 268 | 30.26 GB → 4.81 GB | **−84.1%** | 2.38 s | 6.72 s | 23.66 s | 32.03 s |
| Project B | 703 | 73.62 GB → 7.37 GB | **−90.0%** | 2.35 s | 6.25 s | 16.91 s | 27.84 s |
| **Combined** | **971** | **103.88 GB → 12.17 GB** | **−88.3%** | — | — | — | — |

- **Oversized request survival:** **257 matched requests** entered CAM above 256 MiB and completed with metered model usage after CAM verified history and omitted eligible older images. The largest matched bodies shrank from **362.89 MB → 92.27 MB** (Project A) and **457.93 MB → 23.88 MB** (Project B).
- A 269.0 MB mixed audio-video history rejected in offline replays of `v0.22.4` and `v0.22.5` passed in `v0.23.0` after shrinking to **94.7 MB**. Earlier builds also logged 17 local HTTP 413 rejections at CAM's own 256 MiB ingress limit (including retries).
- These columns compare inbound and outbound bytes of the same HTTP requests; they cannot be treated as 91.7 GB saved relative to uninstalling CAM (stock may use incremental sockets, compact earlier or fail earlier).

## 4. Historical pre-optimization latency (`v0.23.0`) vs. `v0.24.0`

**Key takeaway:** In `v0.24.0`, post-startup live local preparation dropped to **0.34–0.81 s** per request (see [paired live comparison](codex-long-sessions.md#5-project-b--surviving-auto-compaction-on-a-huge-fork)). The table below records the **earlier `v0.23.0` pre-optimization baseline** (1,074 successful HTTP 200 requests through 2026-12-30 13:04 UTC+9) that motivated the `v0.24.0` hot-field and worker-reuse work:

| Historical pre-`v0.24.0` scope | Requests | Local prep P50 / P95 | Post-read rewrite P50 / P95 | Total proxy P50 / P95 | Local prep share of proxy |
|---|---:|---:|---:|---:|---:|
| Combined history (`v0.21.3`–`v0.23.0`) | 1,074 | 6.40 s / 23.39 s | 2.42 s / 4.52 s | 29.56 s / 75.84 s | 22.48% |
| `v0.23.0` window (pre-optimization) | 368 | 6.51 s / 27.28 s | 2.15 s / 5.18 s | 28.04 s / 72.42 s | 25.10% |
| `v0.23.0` · Project A | 253 | 6.26 s / 27.30 s | 2.65 s / 5.92 s | 35.66 s / 76.40 s | 22.06% |
| `v0.23.0` · Project B | 115 | 6.60 s / 27.28 s | 0.26 s / 0.81 s | 19.14 s / 54.12 s | 35.30% |

- **MCP tool latency:** Across 144 historical image fetches, median tool time was **0.36 s** (P95 **6.90 s**; 127 calls returning images: median **0.41 s**). Across 149 native audio replays, median was **1.18 s** (P95 **3.59 s**).
- **From `v0.23.0` to `v0.24.0`:** With median inbound bodies around 243 MB in `v0.23.0`, most local time went to streaming ingestion and repeated history scans rather than the rewrite logic itself. Hot-field reuse, worker keep-alive fixes and huge-fork incremental verification in `v0.24.0` cut 22 replayed slow requests by **18.1%** (93.19 s → 76.30 s), cut cold post-compaction prep on 1.41 GB history from 10.12 s → **7.22 s** (warm worker **1.18 s**, follow-ups **0.55–0.59 s**), and held post-startup live local prep to **0.34–0.81 s** (see [paired live comparison](codex-long-sessions.md#7-engineering-improvements-validated-on-real-traces)).

---

All figures come from anonymized read-only audits of real local sessions. No raw conversations, project titles, assets, accounts, session identifiers or local paths are included.
