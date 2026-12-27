# CAM 评测

[English](README.md) · **简体中文**

下表记录特定版本在具体任务上的表现。目前还没有能证明跨平台取图准确率、成本或速度普遍改善的正式基准结果。做新对照前，先看[评测方法和测试预算](benchmarks/README_CN.md)。

## 已验证的场景

原生音频从对话记录回听。Codex 项目音视频测试使用另行授权的本地文件。

| 场景 | 观察结果与适用范围 |
| --- | --- |
| [Codex 原生对话音频回听](validation/retrieval/native-audio_CN.md) | Astra 最后一次真机验证共 7 个请求。同轮和主动压缩后各回听一次，原声字节均与原件一致。压缩请求未带原声。 |
| [Codex 项目 WAV 留版与恢复 · C2](validation/retrieval/codex-c2_CN.md) | 离线测试中，一次授权后同名覆盖 64 次，64 组比较通过。删除合成源文件、换进程后完整恢复 65 个版本和 130 个指定片段。 |
| [Codex 自主混音与回听 · C3](validation/retrieval/codex-c3_CN.md) | Astra 在 4 个合成项目中，每次覆盖前均通过 CAM 试听，共 20 次。4 次指定旧版对比均正确。单轮 8 版仍额外重传 56 份音频。 |
| [Codex 同轮 24 版 HTTP 对照 · C4](validation/retrieval/codex-c4_CN.md) | 真机对照满 10 组留最近 2 组，另保留有效对听组。比 C3 少传 23.9% 的压缩正文，未命中输入增加 5,388 个 token。6 次即时对比均正确，最终总结误撤 6 版评分。交付标记修正后仅离线复核。 |
| [Codex 视频版本与同步 · C6](validation/retrieval/codex-c6_CN.md) | 面板可在本机回看已保存的 MP4。离线回放 24 版，6 次对比的声画和时序均与原始解码结果一致。未测线上模型。 |
| [Antigravity App 原生图片、MP3 和 MP4](validation/retrieval/antigravity-a1_CN.md) | 两组 24 版离线回放，同轮完整保留。下一问分版保存省略 48 份音视频，同名覆盖省略 0 份。两组均取回 24 张原图。未测当前 App 的模型和缓存。 |

## 试验与原型

[Codex 早期入口 · C0/C1](validation/retrieval/codex-c1_CN.md) 固定了 12 个基线样例。4 次有引导的试听都选了实验工具，3 次交付成功，1 次组合输出被误拒。一次无引导试听走原生入口。

[受控音频 WS 增量 · C5](validation/retrieval/codex-c5_CN.md)和 [C6 的模型侧视频传输](validation/retrieval/codex-c6_CN.md)默认关闭。离线 24 版音频回放中，连续 WS 额外重传 0 份，切换 HTTP 再接回 WS 重传 13 份。视频试验中连续 WS 比 32 MiB 目标的 HTTP 重放少上传 87.4%。两项均未测线上缓存或模型判断。

早期 Astra 试验分别验证了[短引用和本地压缩](validation/retrieval/astra-audio_CN.md)、[自主混音与回听](validation/retrieval/astra-edit_CN.md)和[单轮 24 版保留策略](validation/retrieval/astra-cycle_CN.md)。这些试验使用专用工具，不能据此判断原生对话音频或正式项目工具的表现。

## 截图、日志回读与交接

下列结果沿用各报告记录的构建。Codex 已移除 v0.20 按缓存预测跨轮暂留截图的策略，费用与命中率不能直接套用到 v0.21。

| 场景 | 观察结果与适用范围 |
| --- | --- |
| [Codex CLI 日志按行回读](benchmarks/v20-log-host_CN.md) | 在 1 MiB 模拟限制下强制断线，原生重放收到 413。真实 CLI 和 MCP 回环中，CAM 从第 2 批日志读回第 175 至 177 行，保留原换行。 |
| [Codex 十轮自提柜真机复核](validation/retrieval/v20-pilot_CN.md) | 两组均交付十项结果。CAM 自主查回原行和原图，测试脚本触发次数保护后续接了最后一轮。总输入低 2.69%，折算费用高 19.69%。 |
| [Codex 普通对话与长任务](benchmarks/v20-general_CN.md) | 离线回放中，3 MiB 模拟限制下 CAM 完成 84 张截图与 21 段工具日志，原生在第 11 张图被拒。上限放宽到 64 MiB 后两组均完成。估算总费用受缓存复用和回读影响。 |
| [Codex 14 轮订单复核](validation/retrieval/v20-review_CN.md) · [逐轮数据](validation/retrieval/v20-review.json) | 单项配对均答对 14 轮。候选总输入减少 14.5%，命中率低 5.03 个百分点，已报告用量折算高 33.4%。一次 429 用量未知。 |
| [Codex 相似订单截图](validation/retrieval/README_CN.md) · [逐轮数据](validation/retrieval/cache.json) | 三组配对复用同一批 50 张图。启用 CAM 后总输入减少 40.4%～42.0%，未缓存输入增加 27.2%～94.0%，输出也增加。其中一组强制走 HTTP。无法据此判断是否省钱。 |
| [Codex 区分同一订单的不同版本](validation/retrieval/README_CN.md#同一订单的三个版本) | 另用 24 张图，在未压缩和主动压缩后各试一次。Codex 先确认批次，再只取回第 11 张。 |
| [Codex 增量传输](validation/transport/README_CN.md)和[压缩清单](validation/transport/stable-index_CN.md) | 传输对照两边都启用 CAM。清单对照只有一对会话。上传量、缓存命中和回答质量需分别看。 |
| [Codex 与 Antigravity App 中的 Gemini](validation/handoff/antigravity_CN.md) | Windows 上用真实模型，通过 App 的会话接口双向交接选稿和核对原图。 |
| [本机项目协作 · 源码预览](validation/handoff/projects_CN.md) | 核对四种客户端、12 个有向组合、选稿与并发冲突。分别记录真实 Codex、Gemini、模拟 Claude 回复与自建 Agent 的验证边界。 |
| [Codex 与 Claude Code](validation/handoff/integration_CN.md) | 使用真实 Codex 模型、真实 Claude Code 客户端和模拟的 Claude 回复。验证了工具调用和图片送达，尚未验证该场景下 Claude 模型能否自主选对图。 |

[SDK 示例](../sdk/examples/orders.mjs)使用模拟服务。[独立宿主接入验证](https://github.com/chipfighter/context-attachment-manager/blob/v0.19.0/eval/production/README_CN.md#换-agent串图和接入成本)用宿主提供的订单描述和真实 Codex 模型取图，未测自动写特征。

[历史实验](archive/README_CN.md)按主题列出 v0.20 截图保留、回读和重连对照，以及更早的关键帧、Claude 和音视频实验。
