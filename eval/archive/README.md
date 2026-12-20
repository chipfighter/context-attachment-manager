# Historical experiments

[简体中文](README_CN.md) · [Evaluation index](../README.md)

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
