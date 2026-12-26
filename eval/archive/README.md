# Historical experiments

[简体中文](README_CN.md) · [Evaluation index](../README.md)

<a id="v020"></a>
## v0.20 screenshots, cache and retrieval

The reports remain at their original paths. Use the build and conditions in each report to check the [original acceptance criteria](../../docs/history/v0.20/acceptance.md). The [v0.20.0 snapshot](https://github.com/chipfighter/context-attachment-manager/tree/v0.20.0/eval) preserves the reports at release. Earlier trials may have used different scripts and parameters.

In v0.21, Codex no longer uses cache predictions, idle time or later text to keep screenshots across turns. The [current specification](../../docs/spec.md) still covers replay limits, duplicate screenshots and log retrieval by line. The measurements below apply only to the builds tested. The reports are in Chinese unless indicated.

| Topic | Reports |
| --- | --- |
| Retention candidates | [Timing and accounting](../benchmarks/v20-timing_CN.md) · [Revisits](../benchmarks/v20-retention_CN.md) · [Mixed tasks](../benchmarks/v20-mixed_CN.md) · [Routing](../benchmarks/v20-router_CN.md) |
| Reconnects and limits | [Request limits](../benchmarks/v20-capacity_CN.md) · [Long tasks](../benchmarks/v20-automation_CN.md) · [Large images](../benchmarks/v20-continuity_CN.md) · [Full replay](../benchmarks/v20-replay-wire_CN.md) · [Tight limits](../benchmarks/v20-tight-wire_CN.md) |
| Switching to text | [Follow-ups](../benchmarks/v20-revisit_CN.md) · [Long logs](../benchmarks/v20-text-exit_CN.md) · [Early removal](../benchmarks/v20-exit-risk_CN.md) · [Long workflows](../benchmarks/v20-endurance_CN.md) · [Short chats](../benchmarks/v20-switch-wire_CN.md) |
| Retrieval tools | [Log replay](../benchmarks/v20-log-wire_CN.md) · [CLI line retrieval](../benchmarks/v20-log-host_CN.md) · [Duplicate images](../benchmarks/v20-copy-policy_CN.md) · [Tool declarations](../benchmarks/v20-declarations-host_CN.md) |
| Cache predictions and batching | [Idle time](../benchmarks/v20-idle-wire_CN.md) · [Usage feedback](../benchmarks/v20-feedback-wire_CN.md) · [Long sessions](../benchmarks/v20-session-wire_CN.md) |
| End-to-end checks | [Short and long tasks](../benchmarks/v20-general_CN.md) · [Pickup lockers (English)](../validation/retrieval/v20-pilot.md) · [Order review](../validation/retrieval/v20-review_CN.md) |

## Earlier experiments

These records explain past decisions. Use the version and conditions in each report. The [v0.19.0 snapshot](https://github.com/chipfighter/context-attachment-manager/tree/v0.19.0/eval) preserves the original reports, failed cases, charts and data together. The tag identifies the archive snapshot. Each experiment used its own build.

| Original experiment | What limits its use |
| --- | --- |
| [v0.9 · nine keyframes](https://github.com/chipfighter/context-attachment-manager/blob/v0.19.0/eval/README.md#codex-keyframe-chat-with-and-without-cam) | One scenario, one formal run per arm. The restart failure depended on the transport and environment. |
| [v0.10 · Claude Code forks](https://github.com/chipfighter/context-attachment-manager/tree/v0.19.0/eval/long-task) | Most originals could be reread from disk. One run per arm cannot establish a typical cost. |
| [v0.12 · Claude Code compaction](https://github.com/chipfighter/context-attachment-manager/tree/v0.19.0/eval/compaction) | Two forks reused one history and question set. Only one of the 20 chat-only checks with CAM fetched an original. |
| [Media policies](media-cache/README.md) · [four-way comparison](media-cache/policies.md) | Two repeats per policy and path, scripted media supply. CSVs remain here for offline accounting checks. |
| [Issue 33 experiments](https://github.com/chipfighter/context-attachment-manager/tree/v0.19.0/eval/issue33) | Early recovery failures and proposed strategies span several builds. For the implemented paths see [transport](../validation/transport/README_CN.md) and [indexing](../validation/transport/stable-index_CN.md). |
| [First order tests](https://github.com/chipfighter/context-attachment-manager/tree/v0.19.0/eval/production) and [handoff prototype](https://github.com/chipfighter/context-attachment-manager/blob/v0.19.0/eval/handoff/README_CN.md) | The order prompts changed during development. The early Claude handoff used simulated model replies. |

With the tag available locally, use `git ls-tree -r --name-only v0.19.0 eval` and `git show v0.19.0:eval/README.md` to inspect the original files without switching branches.
