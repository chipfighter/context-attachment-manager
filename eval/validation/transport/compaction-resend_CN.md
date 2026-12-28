# 同一轮压缩后的图片补发

[测试脚本](../../../spike/src/eval-compaction-resend.ts) · [回归用例](../../../spike/src/codex-compaction-resend.test.ts) · [问题 #40](https://github.com/chipfighter/context-attachment-manager/issues/40)

2026-12-28，Windows，Node.js 24.14.0。使用实际 CAM 代理、注册的本机 Codex Responses 端点和合成 PNG。以下数字衡量一个固定场景中发往上游的 HTTP 请求正文。没有模型推理、网络压缩、远程传输或计费。

## 同一份输入的对照

一个用户轮次先有 3 张上传图和 8 张工具截图。客户端本地压缩后留下 8 个输入项，以开发者工具声明开头，以用户角色的摘要结束，首个请求不带图。此后仍在同一轮，逐次添加简短的工具调用及结果。第 8 次请求加入 1 张新截图，后续 54 次含图请求均应保留它。所有完整请求共 61 次。

| 取图声明 | 引擎 | 客户端字节 | 上游字节 | 压缩前原图补发张次 |
| --- | --- | ---: | ---: | ---: |
| 有 | v0.22.0 | 31,260,712 | 443,055,792 | 671 |
| 有 | 修复版 | 31,260,712 | 31,513,579 | 1 |
| 无 | v0.22.0 | 31,236,495 | 443,031,575 | 671 |
| 无 | 修复版 | 31,236,495 | 443,017,118 | 671 |

有取图声明时，上游累计少传 411,542,213 字节，降低 92.89%。首次仍带最后一张截图，因没有后续动作证明模型已有机会看到它。下一次工具调用后，该图也只列编号。四组的 11 个编号每次都可见，新增截图字节完全相同，未知图片均为 0。无取图声明时两边都保留原来的补图行为，字节差来自说明文字。

| 有取图工具时的请求 | 客户端字节 | v0.22.0 上游字节 | 修复版上游字节 |
| --- | ---: | ---: | ---: |
| 首次，无图 | 1,168 | 6,750,426 | 87,253 |
| 第 2 次，无图 | 1,320 | 6,750,578 | 2,594 |
| 第 8 次，新增截图 | 574,587 | 7,325,518 | 577,534 |
| 第 61 次 | 582,799 | 7,333,730 | 585,746 |

脚本逐次读取本地接收端的原始正文，将图像数据与合成原图逐字节比较，再核对代理日志的输入、输出及补发编号。脚本同时报告本机 HTTP 累计往返时间，受磁盘、进程负载和系统缓存影响，不能推算服务端首字时间或费用。

## 复现

在仓库根目录执行。用同一个脚本分别启动两版代理。基线目录需含受信任的旧版 `plugin/src/proxy.ts`。使用单独的端口和临时配置，运行结束后关闭代理和模拟上游。

```sh
mkdir -p local/compaction-baseline
git archive --format=tar -o local/compaction-baseline/source.tar v0.22.0 -- plugin
tar -xf local/compaction-baseline/source.tar -C local/compaction-baseline
node spike/src/eval-compaction-resend.ts --source local/compaction-baseline
node spike/src/eval-compaction-resend.ts
node spike/src/eval-compaction-resend.ts --source local/compaction-baseline --no-reader
node spike/src/eval-compaction-resend.ts --no-reader
```

## 适用范围

- [Codex](../../../spike/src/codex-compaction-reader.test.ts) 核对取图声明。真实 Codex CLI 0.180.0-alpha.5.1 与本机模拟上游的双压缩回放还覆盖了客户端生成的摘要、MCP 按编号取回及首次补图。专门用于生成摘要的请求可能没有取图工具或包含额外指令，仍可能补发原图。
- [WebSocket 回归](../../../spike/src/codex-ws-compaction-resend.test.ts)覆盖补图、工具失效、增量、换批和旧请求重试。此表只统计完整 HTTP 请求。
- [Claude 回归](../../../spike/src/claude-compaction.test.ts)在压缩前已看到后续助手回复的条件下，61 次摘要重放均未补回那 11 张图。另验固定图、并行结果、取回和旧摘要。Claude 的请求结构和图片大小与上表不同。
- [其他协议和 SDK](../../../spike/src/platform-compaction.test.ts)覆盖 Responses、Chat Completions、Anthropic Messages 和 Gemini 的合成消息。摘要中仅提及编号不会触发补图。主动取图产生的工具结果、交接和 PDF 取页另有各自的交付规则。
