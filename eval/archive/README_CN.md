# 历史实验

[English](README.md) · [评测索引](../README_CN.md)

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
