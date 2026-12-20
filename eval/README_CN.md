# CAM 评测

[English](README.md) · **简体中文**

下表记录特定版本在具体任务上的表现。目前还没有能证明跨平台取图准确率、成本或速度普遍改善的正式基准结果。做新对照前，先看[评测方法和测试预算](benchmarks/README_CN.md)。

## 已验证的场景

| 场景 | 观察结果与适用范围 |
| --- | --- |
| [Codex 十轮自提柜真机复核](validation/retrieval/v20-pilot_CN.md) | 两组均交付十项结果。CAM 自主查回原行和原图，测试脚本触发次数保护后续接了最后一轮。总输入低 2.69%，折算费用高 19.69%。 |
| [Codex 普通对话与长任务](benchmarks/v20-general_CN.md) | 离线回放中，3 MiB 模拟限制下 CAM 完成 84 张截图与 21 段工具日志，原生在第 11 张图被拒。上限放宽到 64 MiB 后两组均完成。估算总费用受缓存复用和回读影响。 |
| [Codex 14 轮订单复核](validation/retrieval/v20-review_CN.md) · [逐轮数据](validation/retrieval/v20-review.json) | 单项配对均答对 14 轮。候选总输入减少 14.5%，命中率低 5.03 个百分点，已报告用量折算高 33.4%。一次 429 用量未知。 |
| [Codex 相似订单截图](validation/retrieval/README_CN.md) · [逐轮数据](validation/retrieval/cache.json) | 三组配对复用同一批 50 张图。启用 CAM 后总输入减少 40.4%～42.0%，未缓存输入增加 27.2%～94.0%，输出也增加。其中一组强制走 HTTP。无法据此判断是否省钱。 |
| [Codex 区分同一订单的不同版本](validation/retrieval/README_CN.md#同一订单的三个版本) | 另用 24 张图，在未压缩和主动压缩后各试一次。Codex 先确认批次，再只取回第 11 张。 |
| [Codex 增量传输](validation/transport/README_CN.md)和[压缩清单](validation/transport/stable-index_CN.md) | 传输对照两边都启用 CAM。清单对照只有一对会话。上传量、缓存命中和回答质量需分别看。 |
| [Codex 与 Antigravity App 中的 Gemini](validation/handoff/antigravity_CN.md) | Windows 上用真实模型，通过 App 的会话接口双向交接选稿和核对原图。 |
| [Codex 与 Claude Code](validation/handoff/integration_CN.md) | 使用真实 Codex 模型、真实 Claude Code 客户端和模拟的 Claude 回复。验证了工具调用和图片送达，尚未验证该场景下 Claude 模型能否自主选对图。 |

[SDK 示例](../sdk/examples/orders.mjs)使用模拟服务。[独立宿主接入验证](https://github.com/chipfighter/context-attachment-manager/blob/v0.19.0/eval/production/README_CN.md#换-agent串图和接入成本)用宿主提供的订单描述和真实 Codex 模型取图，未测自动写特征。

仅在追溯旧版本时查看[历史实验](archive/README_CN.md)，包括早期关键帧和 Claude 对照、音视频省略策略及中间版本的传输实验。
