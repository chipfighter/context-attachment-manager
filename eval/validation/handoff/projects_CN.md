# 同机项目协作验证

[English](projects.md) · [功能范围与授权](../../../docs/projects_CN.md) · [复跑方法](../../../spike/README.md#本机项目协作)

2026-12-27，Windows，Node.js 24.14.0，源码预览。使用新建的隔离目录和合成媒体。各客户端分开测试。四端连续交接使用本机模拟的服务与身份，没有四个在线模型参与同一次测试。

| 检查 | 观察到的结果 | 能证明的范围 |
| --- | --- | --- |
| [项目核心](../../../spike/src/project-workflow.test.ts) | 四种身份间 12 个有向组合均可查询、选稿、改选。两次并发操作只有一个能用同一修订号提交。验证了重启、同名覆盖、PDF 页与日志行、音视频片段。 | 合成身份。大于 64 MiB 的 WAV 与长 MP4 另有[解码测试](../../../spike/src/project-render.test.ts)。 |
| [四端工具链](../../../spike/src/project-four-clients.test.ts) | Codex 选第一版，Gemini 改选第二版，Claude Code 新会话读到第二版原图，自建 Agent 导出的字节与原图一致。Codex 用旧修订号提交被拒绝，再查得到第二版。 | 独立本机进程、真实 MCP 工具与 SDK 桥，宿主证明由测试提供。 |
| [Codex CLI](../../../spike/src/project-codex-probe.ts) | 0.180.0-alpha.5.1，GPT-6.3 Astra，low。给定工具操作的 6 轮共 12 次请求，检查待批准、列表、改选、发布、图片、PDF 第 2 页、日志第 2 行、WAV 节拍与音高、MP4 画面顺序与声音、撤权。 | 真实模型和 Code Mode，测试装置将已核对的身份事件送入绑定层。完整代理另有[路由回归](../../../spike/src/project-codex-route.test.ts)。 |
| [Codex 自然提问](../../../spike/src/project-codex-natural.ts) | 中英文各 4 题，最终 8 个答案均匹配样例。能区分最新试稿和 SDK 改选的较早版本，在新会话中核对原件。含一次上游错误和一次发送前校验中断，共 10 轮 34 次请求。 | 仅向模型提供 4 个项目工具。中断后重建合成项目，恢复原选择。英文 4 题在同一目录经历重启。两种语言第一次听 WAV 都误传了视频选项。 |
| [WAV 提问复测](../../../spike/src/project-codex-questions.ts) | 修改工具说明后，两个新的真实 Codex 会话分别用中文和英文询问提示音。各查一次目录、按版本 ID 读一次完整 4 秒 WAV，原声字节一致，均答对声数和末音高低。 | 两轮共 8 次请求，每轮零次重复读取。冗余的 `sound: true` 与默认读法使用相同的重复保护，另有[离线检查](../../../spike/src/project-policy.test.ts)。 |
| [Antigravity App](../../../spike/src/project-ag-live.ts) | 2.43.1，真实 Gemini，最终一组 7 轮 17 次请求、10 次工具调用。检查批准、改选、原图、发布、SDK 写回、视频抽帧与语音。送达的 3 个 PNG 和 1 个 WAV 均与预期字节一致。 | 通过 App 的会话接口。原生 MCP 音频曾在上游请求中丢失。现仅在同一已核对请求链中补交相应原声，并有[离线回放](../../../spike/src/project-ag-replay.test.ts)。未验证桌面鼠标操作。 |
| [Claude Code](../../../spike/src/project-claude-probe.ts) | 2.1.331 真实 CLI，4 个项目工具，21 次调用、46 次本机请求。与 SDK 双向读写。两份 WAV 存在于客户端本机，上游请求中的音频块数为 0。 | 模拟账号与模型回复。验证客户端、钩子、代理及工具协议。没有验证 Claude 模型能自主选对版本或听到声音。 |
| [页面与访问](../../../spike/src/project-panel.test.ts) | Windows 无头浏览器核对导入、比较、授权、撤销、按端查看版本、收件箱和重新加载。另测[宿主入口](../../../spike/src/project-entry.test.ts)。 | 入口使用模拟宿主。没有验证 macOS、Linux 图形界面或完整的桌面系统确认流程。 |
| Linux 补测 | WSL 的 Ubuntu 24.04 原生文件系统中，项目回归 76 项通过，16 项可选媒体或浏览器检查跳过。另跑 Windows 受权限限制的 3 项文件链接用例，全部通过。 | 使用 Node.js 24.14.0 与本机合成身份。无 Linux 在线客户端验证。 |

WSL 从 Windows 挂载盘加载时，一次代理启动在原生目录用时约 0.55 秒，挂载目录约 10 秒。调整[启动等待](../../../plugin/src/engine.ts)后，两组回环测试在挂载盘分开复测时共 10 项通过。并行运行其他重型检查时仍遇到一次 20 秒启动超时。建议从 Linux 原生文件系统运行。

SDK 还在安装打包归档后执行了跨进程读取和权限检查。以上结果只代表给定构建、夹具和客户端。授权范围以模型请求中实际包含的内容核对，缓存文件不能当作模型已收到媒体的证据。
