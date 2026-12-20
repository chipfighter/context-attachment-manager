# Codex CLI 长日志重放与按行取回

**第 25 批测试后强制断线，原生 CLI 重放收到 413，CAM 完成了日志取回和下一轮文字追问。** 在真实 MCP 组，Codex 从 `ALL_TOOLS` 找到 `mcp__codex_attachment_manager__cam_read_log`，按重放占位中的编号，准确读回第 2 批的第 175 至 177 行，含原换行。四个 CAM 组各执行 25 次 `run_tests`、1 次读取，所有原始结果与临时会话记录逐一相符。

Windows，Codex CLI 0.179.0，Node.js 24.14.0。[脚本](../../spike/transport/v20-log-host.ts)启动隔离的真实 app-server，[回环服务](../../spike/transport/issue33-ws-host.ts)按解码后的 UTF-8 JSON 字节强制执行 1 MiB 上限。下表是单次观察，宿主元数据会使字节数略有波动。

| 路径 | 被拒的完整重放 | 省略的批次 | 成功重放，字节 | HTTP 追问，字节 |
| --- | --- | --- | ---: | ---: |
| 原生 | WS 1009，HTTP 413 共 6 次 | 无 | 失败 | 未执行 |
| 动态工具，已知上限 | 无 | 2–5 | WS 1,007,721 | 1,009,268 |
| 动态工具，未知上限 | WS 1009，HTTP 413 两次 | 2–15 | HTTP 557,417 | 559,108 |
| 真实 MCP，已知上限 | 无 | 2–5 | WS 1,007,198 | 1,009,078 |
| 真实 MCP，未知上限 | WS 1009，HTTP 413 两次 | 2–15 | HTTP 556,890 | 558,914 |

原生 WS 重放为 1,187,445 字节。第 1 批原文 131,071 字节，Codex 发出时已经截成 48,028 字节。CAM 保留宿主截断后的内容。后 24 批每批 45,055 字节，断线前逐批核对增量输出。未知上限组从 32 MiB 预算开始，只从真实拒收中获得反馈。追问强制改用 HTTP 完整重放，核对旧占位和取回片段。

动态工具组把 app-server 的调用信息映射成 MCP 元数据，直接调用本地 `callTool`。真实 MCP 组在临时配置中以 stdio 启动仓库里的 [plugin-server.ts](../../plugin/src/plugin-server.ts)，不安装插件。工具名通过 Code Mode 发现，首轮开发者消息只列出命名空间，追问沿用该声明。脚本核对声明与会话记录一致，并检查真实调用携带的线程、会话和轮次标识。

```sh
node spike/transport/v20-log-host.ts
node spike/transport/v20-log-host.ts --unknown
node spike/transport/v20-log-host.ts --mcp
node spike/transport/v20-log-host.ts --mcp --unknown
node spike/transport/v20-log-host.ts --mcp --slow
node spike/transport/v20-log-host.ts --mcp --unknown --slow
```

第十二轮另测 MCP 延迟上线。第一批命令运行时，客户端在完整声明后追加 `Added deferred tool namespaces` 通知。修复前，CAM 未识别该声明，25 批日志后的完整重放连续收到 6 次 HTTP 413。修复后，已知上限组通过 WS 发出 1,007,644 字节，未知上限组经宿主两次 HTTP 拒收后缩到 557,341 字节。两组都只读一次，原文和追问核对通过。另测[声明移除、异常顺序与缺失授权](../../spike/src/codex-log-security.test.ts)。读取工具尚未出现时仍不省略日志。

合成日志和模拟上游只验证本机传输与取回链路。没有调用在线模型，未验证模型是否会自行选择读取、真实服务上限或费用。
