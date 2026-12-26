# 历史实验

[English](README.md) · [评测索引](../README_CN.md)

<a id="v020"></a>
## v0.20 截图、缓存与回读

保留报告原路径，便于核对[当时的验收条件](../../docs/history/v0.20/acceptance.md)。复查时按各报告指定的构建和对照条件运行。[v0.20.0 快照](https://github.com/chipfighter/context-attachment-manager/tree/v0.20.0/eval)保留了发布时的报告。早期实验使用的脚本和参数可能不同。

v0.21 已移除 Codex 依靠缓存预测、停顿和后续文字决定是否跨轮暂留截图的策略。重放容量、截图副本折叠与按行读日志仍有对应的[现行规则](../../docs/spec.md)。下列数字只适用于被测版本。

| 查什么 | 报告 |
| --- | --- |
| 省略和跨轮保留候选 | [省略时机与计量](../benchmarks/v20-timing_CN.md) · [自动保留和回看](../benchmarks/v20-retention_CN.md) · [混合任务预测](../benchmarks/v20-mixed_CN.md) · [策略组合](../benchmarks/v20-router_CN.md) |
| 重连与容量限制 | [请求容量](../benchmarks/v20-capacity_CN.md) · [长任务和缓存边界](../benchmarks/v20-automation_CN.md) · [大图与增量](../benchmarks/v20-continuity_CN.md) · [完整重放保护](../benchmarks/v20-replay-wire_CN.md) · [紧容量重放](../benchmarks/v20-tight-wire_CN.md) |
| 截图转文字 | [截图追问](../benchmarks/v20-revisit_CN.md) · [长日志](../benchmarks/v20-text-exit_CN.md) · [提前退图的风险](../benchmarks/v20-exit-risk_CN.md) · [百步任务](../benchmarks/v20-endurance_CN.md) · [短对话与跨轮暂留](../benchmarks/v20-switch-wire_CN.md) |
| 回读与工具 | [工具日志](../benchmarks/v20-log-wire_CN.md) · [CLI 按行回读](../benchmarks/v20-log-host_CN.md) · [取图副本折叠](../benchmarks/v20-copy-policy_CN.md) · [工具声明](../benchmarks/v20-declarations-host_CN.md) |
| 缓存预测与换批 | [停顿和回看](../benchmarks/v20-idle-wire_CN.md) · [用量回执](../benchmarks/v20-feedback-wire_CN.md) · [连续会话和首次省略](../benchmarks/v20-session-wire_CN.md) |
| 综合验收 | [普通对话与长任务](../benchmarks/v20-general_CN.md) · [十轮自提柜](../validation/retrieval/v20-pilot_CN.md) · [14 轮订单](../validation/retrieval/v20-review_CN.md) |

## 更早的实验

仅用于追溯当时的决策。原始报告、失败用例、图表和数据统一保存在 [v0.19.0 快照](https://github.com/chipfighter/context-attachment-manager/tree/v0.19.0/eval)。标签标明存档位置，各实验的实际版本和条件以原报告为准。

| 实验 | 引用限制 |
| --- | --- |
| [v0.9 九张关键帧](https://github.com/chipfighter/context-attachment-manager/blob/v0.19.0/eval/README_CN.md#codex-关键帧对话安装-cam-前后对比) | 单一场景，每组正式跑一次。重启后发送失败与当时的传输和环境有关。 |
| [v0.10 Claude Code 分叉](https://github.com/chipfighter/context-attachment-manager/tree/v0.19.0/eval/long-task) | 多数原图能从磁盘重读。每组一次，不能推断典型费用。 |
| [v0.12 Claude Code 压缩](https://github.com/chipfighter/context-attachment-manager/tree/v0.19.0/eval/compaction) | 两次分叉共用历史和问题。启用 CAM 后，仅在对话里有图的 20 次检查中只有 1 次取回原图。 |
| [音视频省略时机](media-cache/README_CN.md)和[四组对照](media-cache/policies.md) | 每种策略每条路径只重复两次，素材由脚本提供。本地保留 CSV 供离线复核用量。 |
| [问题 33 的实验过程](https://github.com/chipfighter/context-attachment-manager/tree/v0.19.0/eval/issue33) | 早期恢复故障与候选策略涉及多个版本。已接入的路径见[传输验证](../validation/transport/README_CN.md)和[压缩清单](../validation/transport/stable-index_CN.md)。 |
| [首批订单实验](https://github.com/chipfighter/context-attachment-manager/tree/v0.19.0/eval/production)和[交接原型](https://github.com/chipfighter/context-attachment-manager/blob/v0.19.0/eval/handoff/README_CN.md) | 开发期间改过订单提示词。早期 Claude 交接使用模拟模型回复。 |

本机已有该标签时，可用 `git ls-tree -r --name-only v0.19.0 eval` 列目录，用 `git show v0.19.0:eval/README_CN.md` 读原文，无需切换分支。
