# CAM evaluations

**English** · [简体中文](README_CN.md)

This directory keeps **real-world, long-running multimodal session** comparisons and longitudinal telemetry. Earlier synthetic benchmarks and scripted fixture reports (`v0.20`–`v0.24.0`, including small synthetic images, scripted audio/video clips and caching heuristics removed in `v0.21`) were retired from the working tree and remain preserved in Git tag [`v0.24.0`](https://github.com/chipfighter/context-attachment-manager/tree/v0.24.0/eval). For new comparison guidelines, see the [benchmark protocol](benchmarks/README.md).

## Real-world paired comparison (`v0.24.0`)

On 2026-12-30, stock Codex and Codex + CAM were compared head-to-head on two real heavy creative projects from the same history cutoffs using Codex CLI `0.180.0-alpha.5.1`, GPT-6.3 Astra (`max`), and the official service. Full report: [Real-world long multimodal session review](codex-long-sessions.md).

| Real project | Stock Codex | Codex + CAM | Key observations |
| --- | --- | --- | --- |
| **Project A** (Turn 44, after 5 compactions: compare revised video visuals & design next segment) | **21 requests** (10 `wait` polls), **8 min 13 s** wait (492.58 s), 1,731,701 total input | **5 requests** (0 `wait`), **1 min 45 s** wait (104.80 s), 422,737 total input | **6 min 28 s faster (−78.7%)**; total input **−75.6%**; 20:1:100 weighted units **−37.58%** (Q2 alone ~13 s slower) |
| **Project B** (Turn 71, huge fork with 141 image slots: review chosen poster) | **5 auto-compaction stream drops** over ~401 s; stopped without an answer | Compaction finished in ~100 s; complete answer in **126.41 s** with original + 2 previews | First body **192.92 MB → 1.93 MB**; all 3 retrieved images byte-identical to originals; stock did not finish |

> Each arm ran once on real long histories. Do not generalize these figures to short chats or treat weighted token estimates as fixed subscription bill discounts.

## Multi-version telemetry across both real sessions (`v0.21.3` → `v0.24.0`)

Longitudinal read-only telemetry across 3,620–3,773 metered main-thread responses on the same two real projects. Full report: [Multi-version telemetry across two real long Codex sessions](codex-history-telemetry.md).

| Dimension | Measured summary | Scope & caveats |
| --- | --- | --- |
| **Long-term cache hit rate** | **97.71%** weighted across 3,773 responses (median **99.54%** per response); **98.67%** continuous-use sample (3,527 reqs) | Only 41 dips (1.13%) caused 54.78% of uncached input; no turn-1 parallel stock control |
| **Cross-version retrieval fidelity** | `v0.21.3`–`v0.23.0` end-of-turn delivery **96.8%–99.6%**; **394/394 (100%)** delivered images byte-identical to originals; 97 retrieved across compactions | Includes 64 unique old IDs no longer present in active post-compaction history |
| **HTTP reduction & oversized survival** | 971 matched zstd HTTP bodies **103.88 GB → 12.17 GB (−88.3%)**; **257 requests > 256 MiB** shrunk into budget and completed | Largest matched bodies: **362.89 → 92.27 MB**, **457.93 → 23.88 MB**; not equivalent to net stock traffic delta |
| **`v0.24.0` latency improvements** | 22 real slow requests **−18.1%** local prep; cold post-compaction prep on 1.41 GB history 10.12 s → **7.22 s** (warm **1.18 s**); 41-req fork WS delta **794.46 MB → 11.69 MB** | Subsequent live local prep held at **0.34–0.81 s** after initial load |

## Archived synthetic evaluations

- Earlier synthetic benchmarks and scripted validation reports (`v0.20`–`v0.24.0`, including order/locker fixtures, synthetic audio/video C1–C6, A1 offline replay and synthetic handoff checks) remain archived in Git tag [`v0.24.0/eval`](https://github.com/chipfighter/context-attachment-manager/tree/v0.24.0/eval).
- Pre-`v0.20` historical experiments remain in [`v0.19.0/eval`](https://github.com/chipfighter/context-attachment-manager/tree/v0.19.0/eval).
- Offline regression tests and local diagnostics are documented in [spike/README.md](../spike/README.md).
