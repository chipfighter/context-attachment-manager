# 测试与实验

这里的代码用于验证。插件运行代码在 [plugin/src](../plugin/src/)，独立宿主用 [SDK](../sdk/README.md)。按[技术设计](../docs/design.md)找与改动相关的测试。

## 离线回归

Node.js 24+。完整离线回归包括根目录的 `test/` 用例和 `spike/` 下的递归测试。从仓库根目录依次运行以下命令。按 [CI](../.github/workflows/ci.yml) 串行执行大历史测试，避免多个引擎争用资源。Node 直接运行 TypeScript，不检查静态类型。另做类型检查时，记录工具版本和命令，对同一范围比较改动前后的诊断。

```sh
node --test --test-concurrency=1 "test/*.test.mjs"
cd spike
node --test --test-concurrency=1
```

从仓库根目录可用 `node --test spike/src/layers.test.ts spike/src/contract.test.ts` 选择单项，也可运行以下命令检查导航和严格类型。第二条使用 [SDK 开发依赖](../sdk/package.json)中的 TypeScript 与 Node 声明，运行前先确认已安装。

```sh
node --test spike/src/docs.test.ts
node sdk/node_modules/typescript/bin/tsc --project spike/tsconfig.json --typeRoots ./sdk/node_modules/@types
```

| 位置 | 用途 |
| --- | --- |
| [src/](src/) | `*.test.ts` 是回归用例。共用合成数据、宿主探针、提示词自测与 `eval-*.ts` 也在这里。只运行所需入口，不能把所有 `.ts` 当成离线测试。 |
| [transport/](transport/) | Codex 传输回放、实验和测试。保留 `issue33-` 前缀以便追溯。用[前缀回放](transport/issue33-prefix-replay.ts)查首个差异，用[传输回放](transport/issue33-ws-replay.ts)的 `--production` 和 `--production --drop-late` 查常规与断线场景。实验参数不代表默认配置。[真机入口](transport/issue33-live.ts)会使用账户额度。 |
| [scripts/](scripts/) | [面板预览](scripts/panel-dev.ts)和[自测任务归档](scripts/archive-test-threads.ts)。 |

`src/*.test.ts` 会漏掉 `transport/` 下的测试。完整回归用上面的递归命令。改 SDK 分发时另在 [sdk](../sdk/) 安装开发依赖并运行 `npm run test:pack`。安装和升级另有[插件冒烟测试](src/plugin-smoke.ts)与[安装脚本冒烟测试](src/scripts-smoke.ts)，依赖外部 CLI 和环境，不能用单元测试代替。

排查并发卡顿时，用[代理隔离测试](src/codex-http-isolation.test.ts)暂停一条会话的历史读取。另一条会话和健康检查必须在解除暂停前完成。再检查流式失败、手动排除、上传取消、413 拒绝和成功回执。测试只启动本机模拟上游。

排查引擎退出或缓存变化时，用[崩溃恢复测试](src/engine-guard.test.ts)在临时目录和隔离端口上启动引擎。测试核实身份后只终止自己启动的测试进程。用同一会话的 WebSocket 输入对照新进程收到的完整 HTTP 请求，再核对[计量](src/proxy-cache-feedback.test.ts)、[流式改写](src/codex-http-stream.test.ts)和[截图分组](src/codex-replay.test.ts)。模拟上游只能验证发送内容和计量解析，实际命中以真实服务的用量为准。

跨平台回归用合成对话和本机模拟上游。[截图测试](src/platform-screenshots.test.ts)对照代理和 SDK 每次追加结果时已有消息的变化。[Claude 线路测试](src/proxy-provider-http.test.ts)检查缓存标记能否在同一账户内复用。[入口测试](src/request-history.test.ts)用缩小的字节预算检查首次越限、重复取回和签名重试。Hermes 需要本机 Python。

```sh
node --test --test-concurrency=1 spike/src/platform-screenshots.test.ts spike/src/platform-turns.test.ts spike/src/gemini-prefix.test.ts spike/src/platform-image-loop.test.ts spike/src/proxy-provider-http.test.ts spike/src/proxy-cache-order.test.ts spike/src/proxy-platform-usage.test.ts spike/src/request-history.test.ts spike/src/hermes.test.ts spike/src/dsh-hooks.test.ts
```

```sh
node --test --test-concurrency=1 spike/src/codex-http-isolation.test.ts spike/src/codex-http-pool.test.ts spike/src/codex-history-cache.test.ts spike/src/codex-replay-receipt.test.ts spike/src/upstream-flow.test.ts spike/src/proxy-recovery.test.ts
```

大图会话还要区分单行工具响应、完整重放的解码大小和压缩后的上传大小。以下离线测试覆盖分组取图、同轮比较、权限撤销、跨预算音频、协议切换与缩略图调度。

```sh
node --test --test-concurrency=1 spike/src/codex-image-batch.test.ts spike/src/codex-history-replay.test.ts spike/src/codex-compaction-reader.test.ts spike/src/codex-large-audio.test.ts spike/src/codex-recovery.test.ts spike/src/panel-state.test.ts spike/src/jpeg-thumbnail.test.ts
```

### Codex 安装与重连

[正式安装脚本](../INSTALL.md#one-command)按发布提交安装。Git 工作树下执行 [`cam install`](../INSTALL.md#install-from-local-source) 会注册插件和市场清单的快照，解压目录则直接注册本地路径。两者都会修改当前 Codex 安装。只做离线回归时，从仓库根目录运行以下测试即可。

```sh
node --test --test-concurrency=1 spike/src/local-marketplace.test.ts spike/src/plugin-server-lifetime.test.ts
```

[本地市场测试](src/local-marketplace.test.ts)用临时目录和模拟 CLI 核对快照隔离、迁移、降级拒绝及失败回滚。[插件进程测试](src/plugin-server-lifetime.test.ts)用模拟引擎响应核对旧缓存消失、探测失败和新引擎注册。已加载的取图工具仍可用时，面板或项目工具可能已无法加载。实际升级后需完全退出并重启客户端，再核对工具列表。

排查 Codex 重试时，先用[请求索引测试](src/codex-request-index.test.ts)核对发出的历史范围。若完整请求正确，差异只出现在增量传输或断线后，再查 [WebSocket 测试](src/codex-ws.test.ts)和传输回放。

验证同轮压缩后的原图补发时，同时检查上游收到的图片、累计请求字节和编号取回。以下命令使用合成数据，后两条启动本机模拟上游。对照旧版使用 `--source` 指定含 `plugin/src/proxy.ts` 的旧版源码目录。见[测试条件与结果](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/transport/compaction-resend_CN.md)。

```sh
node --test --test-concurrency=1 spike/src/codex-compaction-resend.test.ts spike/src/codex-compaction-reader.test.ts spike/src/codex-ws-compaction-resend.test.ts spike/src/codex-history-replay.test.ts spike/src/claude-compaction.test.ts spike/src/platform-compaction.test.ts
node spike/src/eval-compaction-resend.ts
node spike/src/eval-compaction-resend.ts --no-reader
```

### 对话音频与项目媒体

[对话音频](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/retrieval/native-audio_CN.md)用 `node --test --test-concurrency=1 "spike/src/native*.test.ts"` 覆盖来源、按毫秒回读、重试、压缩、工具授权、HTTP 和 WS 清单。Windows 上的 `node spike/transport/native-audio-live.ts --offline --compact` 使用隔离的客户端、本地 MCP 和模拟响应。在线入口另行使用订阅额度。

[连续读取](../docs/spec.md#read-loops)可用 `node --test --test-concurrency=1 spike/src/read-loop.test.ts spike/src/codex-log-security.test.ts spike/src/media-relay.test.ts spike/src/claude-read-loop.test.ts spike/src/platform-image-loop.test.ts` 验证。同一脚本的 `node spike/transport/native-audio-live.ts --offline --loop` 在隔离的 Codex CLI 中依次检查正常回听、重复状态和改区间后恢复。仅支持离线运行，和 `--compact` 分开测试。

[Codex C0/C1](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/retrieval/codex-c1_CN.md)冻结现版行为，并在 Windows 隔离安装内验证插件身份、权限和两种传输。`node spike/transport/c0-baseline.ts` 无需安装。用 `node spike/transport/c1-host.ts --offline grant` 测 HTTP，`node spike/transport/c1-edges.ts` 测引擎重启、并发与等待，`node spike/transport/c1-ws-plugin.ts` 测 WS 回退与增量。三者均使用本地模拟上游。在线模式会消耗额度。

[Codex C2](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/retrieval/codex-c2_CN.md)用 `node spike/transport/c2-overwrite.ts` 在独立测试目录生成 65 份 WAV。加 `--installed` 从构建一致的本机安装副本运行。两种方式都不触碰真实授权和素材。`spike/src/media-*.test.ts` 覆盖身份、崩溃恢复、配额、撤权、片段和只读图片映射。

[Codex C3](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/retrieval/codex-c3_CN.md)用 `node --test spike/src/media-relay.test.ts spike/src/media-rpc.test.ts spike/src/media-http.test.ts spike/src/media-wire.test.ts` 验证授权、工具结果和 HTTP 回放。用 `node spike/transport/c1-ws-host.ts --audio-http` 在本地模拟上游核对 WS 发送前的线程级回退。`c3-live.ts` 另需合成项目身份和真实模型额度，`c3-report.ts` 只复核指定的本机结果。

[Codex C4](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/retrieval/codex-c4_CN.md)用 `node spike/transport/c4-window.ts` 比较 8 版和 60 版的离线负载。Windows 上设置 `CAM_TEST_ASTRA_VOICE=1` 后可用 `node --test spike/src/media-cycle.test.ts` 离线重放 24 版和乱序回读。用 `node spike/transport/c4-report.ts run-AAAAAA run-BBBBBB` 复核本地对照结果。另行运行 `c4-live.ts` 会消耗额度。

[Codex C5](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/retrieval/codex-c5_CN.md)用 `node spike/transport/c5-replay.ts` 在 Windows 上重放相同的 24 版混音，比较 HTTP、连续 WS 与切换连接。需要系统语音和 FFmpeg。用 `node spike/transport/c5-host.ts` 运行桌面 CLI 的隔离回环，模拟身份与服务端。用 `node --test spike/src/media-ws-audio.test.ts spike/src/media-ws.test.ts` 验证容量、授权、断线及确认。实验开关由测试进程设置，无需修改客户端配置。

[Codex C6](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/retrieval/codex-c6_CN.md)用 `node spike/transport/c6-replay.ts` 和 `node spike/transport/c6-replay.ts --default-http` 复现 24 版视频的上行与完整性对照。用 `node spike/transport/c5-host.ts --video` 验证实际 CLI 与隔离插件。FFmpeg 与 FFprobe 测试使用 `CAM_TEST_VIDEO=1`，另设 `CAM_TEST_VIDEO_PANEL=1` 可在本机无头浏览器检查面板。

[Antigravity App A1](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/retrieval/antigravity-a1_CN.md)用 `node spike/transport/a1-replay.ts` 对照 24 版覆盖与另存，验证旧件来自请求历史、原生重读还是图片索引。用 `node --test --test-concurrency=1 "spike/src/*antigravity*.test.ts" spike/src/platforms.test.ts spike/transport/a1-replay.test.ts` 复查图片、原生 MP3 和 MP4、流式传输及交接身份。`CAM_TEST_VIDEO=1` 启用 FFmpeg 渲染。

### 本机项目协作

从仓库根目录运行。默认使用临时项目、合成文件和注入的客户端身份。无需账号或云端额度。[离线演示](../docs/projects_CN.md#demo)用两个 SDK 会话演示覆盖文件、找回原稿和撤权。

```sh
node spike/src/project-demo.ts
node spike/src/review-demo.ts --lang zh
node --test --test-concurrency=1 "spike/src/project-*.test.ts" "spike/src/review-*.test.ts"
node --test --test-concurrency=1 spike/src/media-scope.test.ts spike/src/handoff-segments.test.ts spike/src/codex-http-isolation.test.ts
node --test spike/src/docs.test.ts spike/src/layers.test.ts
```

Codex 分段回归覆盖面板、手动选图时的 HTTP 回退、跨段工具调用与取消、跨段交接和共享选稿。设置 `CAM_TEST_LARGE_ROLLOUT=1` 后运行 `media-scope.test.ts`，还会在临时目录生成超过 256 MiB 的单文件历史，复查项目调用和取消。无需真实会话。

- [选稿与反馈](src/review-reduce.test.ts)核对中英文改选、用户确认、待核验和撤回。[同端续接与共享](src/review-sharing.test.ts)分别检查未建库时的回顾和授权后的跨端更新。[权限回归](src/review-exchange.test.ts)检查独立授权、并发冲突、撤回与过期。
- [四端交接](src/project-four-clients.test.ts)复现改选、冲突、重启和 SDK 读回。[SDK 回归](src/review-sdk.test.ts)核对图片顺序、跨会话原件与撤权。在 `sdk/` 中运行 `npm run test:pack`，用临时宿主离线安装本地构建的归档，核对类型声明和跨进程调用。
- `CAM_TEST_PROJECT_PANEL=1` 启用无头浏览器，覆盖[授权与撤回选稿](src/review-panel.test.ts)。另设 `CAM_TEST_PROJECT_MEDIA=1` 检查面板上的媒体与 PDF 预览。[文件渲染](src/project-render.test.ts)用 `CAM_TEST_VIDEO=1` 测长文件、音轨和原声对比，用 `CAM_TEST_PDF=1` 测 PDF 页。完整媒体测试需要 FFmpeg、FFprobe 和 Poppler 的 `pdftoppm`。

装有相应 CLI 时，可用以下入口验证本机客户端与模拟上游的请求。前两条使用合成 PNG，后两条还需上述媒体工具。

```sh
node spike/src/review-codex-probe.ts --offline
node spike/src/review-claude-probe.ts --lang zh
node spike/src/project-codex-probe.ts --offline
node spike/src/project-claude-probe.ts
```

[Codex 选稿](src/review-codex-probe.ts)默认依次测中英文，在独立目录检查跨会话取回、改选和无关提问。[Claude Code 选稿](src/review-claude-probe.ts)可改用 `--lang en`，检查新会话收到的摘要和指定原图。两者均模拟身份信息。媒体测试需分开核对文件、工具结果和发往上游的请求。例如 Claude Code 保存了本机 WAV，模拟上游只收到文字引用。[Antigravity 音频回放](src/project-ag-replay.test.ts)另查请求中实际附带的音频。

[验证记录](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/handoff/projects_CN.md)区分客户端模拟、真实模型、浏览器和未覆盖项目。Codex 与 Antigravity 的 `--online` 会使用真实订阅额度。Antigravity 的 `--preflight` 也涉及真实登录和服务发现。两者均不属于离线回归。

在线选稿脚本只接受 Windows 上**独立、已登录、仅用于这项测试**的 Codex 配置目录。将其绝对路径写入 `CAM_REVIEW_CODEX_HOME`，保持日常 `CODEX_HOME` 不变。确认使用订阅额度并关闭自动充值后，运行 `node spike/src/review-codex-probe.ts --online zh` 或 `--online en`。脚本拒绝日常目录、活动会话和陌生归档。每种语言新建四个合成会话，最多发出 14 次模型请求，结果留在 Git 忽略的 `local/review-live-codex`。未完成归档、缺少签收、选错图或取回额外图片均计为失败。

### 合成音频实验

[Astra 音频实验](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/retrieval/astra-audio_CN.md)包括工具钩子、真实 MCP 的文字引用与原生音频对照、压缩重启后回听和 26 分钟合成负载。默认使用本机模拟上游。在线听辨另有显式入口。

[FFmpeg 创作实验](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/retrieval/astra-edit_CN.md)用合成对白、敲门声和雨声验证多轮回听、同名覆盖、片段比较与实际请求体积。用 `node spike/transport/astra-edit.ts --offline` 排练本机回环。

[单轮音频实验](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/retrieval/astra-cycle_CN.md)比较 24 版盲听、单轮自主制作和 60 批容量压力。用 `node spike/transport/astra-edit.ts --cycle-offline check batch` 排练单轮盲听，用 `node spike/transport/astra-window-load.ts` 离线测量请求体积。在线入口消耗额度。

### 截图与日志回放

[历史评测索引](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/archive/README_CN.md)保留 v0.20 的试验背景和版本。下列脚本读取当前工作树。重现旧数据时使用相应标签，避免把旧版缓存策略的结果用作当前版本的预期。

用 `node spike/src/eval-v20-pilot.ts` 排练[冻结后的配对计划](../docs/history/v0.20/acceptance.md#pilot)。它只用合成数据和脚本回答，核验图片和日志的省略、回读与预算公式，不启动模型或接受在线参数。

用 `node spike/transport/v20-pilot-host.ts` 启动隔离的 Codex CLI，使用虚拟凭据和本地模拟上游核验采集工具、真实 MCP 和第 117 行回读。根据[真机发现的差异](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/retrieval/v20-pilot_CN.md)，该回环现已包含两次工具发现，预期 CAM 19 次响应、原生 15 次。

[通用场景验收](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-general_CN.md)用 `node spike/src/eval-v20-ordinary.ts --full` 检查短对话。可加 `--baseline` 和可信的旧源码目录，脚本会加载其中的插件与测试代码。用 `node spike/src/eval-v20-holdout.ts --full` 检查独立长任务，默认按两分钟失效计价，可加 `--profile hot` 或 `--profile missing`。

[连续长会话](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-session-wire_CN.md)用 `node spike/src/eval-v20-session-wire.ts --full` 复现两条任务。加 `--http` 切换传输，加 `--no-reader` 验证日志读取服务不可用时的行为。用 `--profile hot` 只测持续命中。

用 `node spike/src/eval-v20-session-context.ts --full` 在相同时间线上移动一次含源码和长文稿的整理工作，支持同样的传输、回读和计费选项。按同一位置的原生组对照。

对同一组参数生成的两份完整报告，运行 `node spike/src/eval-v20-session-peaks.ts previous.json current.json`。逐项核对原生请求、全程计价、回读数和撤图结果，按用户轮聚合工具费用。另看 `worstStop`，即在各个可能的停止点，本轮相对上版最大的累计费用差额。

用 `node spike/src/eval-v20-session-forks.ts --no-reader` 复跑原两条任务的中途停止及立即回看，默认持续命中。可加 `--http`、换 `--profile` 或去掉 `--no-reader`。每个结局从头独立运行，核对分支前的逐请求历史、目标原图、指定日志行和全程计价。各结局含重复前缀，不能相加。

复现 v0.20 的[回执校准实验](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-feedback-wire_CN.md)请使用 `v0.20.0` 标签下的代码和脚本。当前版本用 `node spike/src/eval-v20-feedback-wire.ts --full` 比较原生与 CAM 的发送内容和估算费用。分别追加 `--http`、`--cadence` 或 `--validation` 复核 HTTP、变速追问或旧任务。

用 `node spike/transport/v20-feedback-host.ts` 连接隔离的 Codex CLI 和本地模拟上游。脚本核对用量缺报、持续命中、持续零命中三组请求，确保四轮文字追问均省略上轮截图。

[空闲窗口实验](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-idle-wire_CN.md)用模拟时间复现暂停与恢复。主命令为 `node spike/src/eval-v20-idle-wire.ts --full`，另加 `--holdout` 验证独立任务或 `--sweep` 改变单次停顿时长。不同的缓存窗口只参与事后计价。

短对话可分别复现[模型请求与估算](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-switch-wire_CN.md)和[真实客户端工具声明](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-declarations-host_CN.md)。前者的 `--extended` 追加连续 16 轮修订和最后一次明确撤图，后者的 `--transitions` 检查纯文字跨轮后再调用工具和首次上传图片。

Codex 重放可单跑[日志与工具回读](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-log-wire_CN.md)、[同轮取图副本](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-copy-policy_CN.md)和[隔离 CLI 回环](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-log-host_CN.md)。前两项只用合成数据。最后一项还需要本机 Codex CLI，配合本机模拟上游，按 `--mcp` 和 `--unknown` 分别验证真实 stdio 工具和未知容量。

## 文字变更

面板在 [panel.html](../plugin/src/panel/panel.html) 同步简中、英文、日文。Claude 桌面语言读取见 [panel-language.ts](../plugin/src/panel/panel-language.ts)，备用面板的文字在 [hooks/register.js](../hooks/register.js) 的 `WORDS`。服务和 CLI 在 [messages.ts](../plugin/src/core/messages.ts) 同步简中、英文。检查[中英文字与占位参数](src/language.test.ts)和[面板日文及语言选择](src/panel-language.test.ts)。面板支持日文不改变模型语言。

修改 [words.ts](../plugin/src/core/words.ts) 的模型可见占位或说明时，可先运行[语言测试](src/language.test.ts)和[请求改写回归](src/rewrite-golden.test.ts)。只改文档、注释或面板翻译无需调用模型。

<a id="live-checks"></a>
## 可选的真机自测

以下脚本用于观察真实模型的行为，使用已登录的 Codex 账户并消耗额度。提交贡献不要求拥有特定模型或运行这组脚本。可在 PR 中列出已验证的场景和仍待核实的行为。

十轮自提柜任务先运行上面的隔离回环。`node spike/transport/v20-pilot-live.ts --preflight` 只核验登录和路由。改为 `--online` 会创建两个付费测试会话，使用 GPT-6.2 Sol、标准速度、medium。每组 3 credits 等值、25 万输入、3,500 输出，先到即停。实测后将两组合计 36 次响应预分配为 CAM 20 次、原生 16 次。按回执检查，正在处理的请求可能越线。脚本不自动续跑，启动一次会新建一组数据。原始记录只留在本机。是否答对、取回目标是否一致、是否需要人工干预需另核实。

| 相关改动 | 自测脚本 | 核对结果 |
| --- | --- | --- |
| 占位与说明 | [v01-placeholder](src/v01-placeholder-selftest.ts) | 旧图变成占位后，模型能沿用先前已看到的信息。 |
| 按编号要图 | [v01-needs](src/v01-needs-selftest.ts) | 未命名截图都被取消后，模型按编号索要，面板能识别。 |
| 自动选图占位、说明或 `cam_view_image` 描述与返回文字 | [v03-auto](src/v03-auto-selftest.ts) | 需要原图时能取，不需要时不取。 |
| 特征行说明 | [v08-features](src/v08-features-selftest.ts) | 记录新图和原话评价，正文不提，压缩后按特征找对。 |
| 压缩后放回的说明或清单 | [v10-compaction](src/v10-compaction-selftest.ts) | 通过 HTTP 完整请求核对清单正文和评价，按编号取对原图。WS 补图和增量另见[离线回归](src/codex-ws-compaction-resend.test.ts)。 |

子代理和旁聊另有 [v07-children](src/v07-children-selftest.ts)。上表脚本的模型与推理强度默认值见 [testkit.ts](src/testkit.ts)，可通过 `CAM_TEST_MODEL` 和 `CAM_TEST_EFFORT` 覆盖。使用 `--lang zh` 或 `--lang en` 选择语言，用不同的 `--label` 区分运行记录。报告结果时注明实际入口、模型、推理强度、语言和未覆盖项。

v08 和 v10 统计 HTTP 请求和 WebSocket 输入帧，连接事件不算一次读取。v10 按合成 PNG 的内容或像素核对身份，工具没有写出文件名时另查压缩前特征。先检查能否只凭清单回答，再明确要求取回原图，分别核对请求编号、实际找到的原图和回答。数字可能已出现在特征里，单看答对不能证明取过图。

部分脚本导入时即执行。只检查语法时用 `node --check <文件路径>`。自测脚本会归档自建任务，遗留时先用 `node spike/scripts/archive-test-threads.ts --dry-run` 核对，再归档测试任务。

## 评测

v0.20 的逐响应账本、用量阈值、固定题目和已归档的合成用量摘要可离线核对。下面的脚本不调用模型。

```sh
node --test spike/src/plan-scale.test.ts spike/src/codex-screenshot-prefix.test.ts spike/src/codex-side-chat.test.ts spike/src/compact-ratings.test.ts
node --test spike/src/eval-v20-ledger.test.ts spike/src/eval-v20-timing.test.ts spike/src/eval-v20-long.test.ts
node spike/transport/issue33-prefix-replay.ts
node spike/src/eval-v20-timing-report.ts
node --test --test-concurrency=1 spike/src/eval-v20-retention.test.ts spike/src/codex-retention.test.ts spike/src/codex-feature-runs.test.ts spike/src/codex-ws-capacity.test.ts spike/src/eval-v20-capacity.test.ts
node spike/src/eval-v20-retention-report.ts
node --test --test-concurrency=1 spike/src/eval-v20-workloads.test.ts spike/src/eval-v20-cue.test.ts spike/src/eval-v20-mixed.test.ts
node spike/src/eval-v20-mixed-report.ts
node spike/src/eval-v20-mixed-report.ts --holdout --full
node spike/src/eval-v20-mixed-report.ts --orders
node --test --test-concurrency=1 spike/src/eval-v20-router.test.ts spike/src/eval-v20-field.test.ts spike/src/eval-v20-projects.test.ts
node spike/src/eval-v20-router-report.ts --field
node spike/src/eval-v20-router-report.ts --projects --full
node spike/src/eval-v20-router-report.ts --orders
node --test --test-concurrency=1 spike/src/eval-v20-boundary.test.ts spike/src/codex-boundary.test.ts spike/src/eval-v20-wire-long.test.ts spike/src/eval-v20-automation.test.ts spike/src/eval-v20-boundary-trials.test.ts
node spike/src/eval-v20-wire-long.ts
node spike/src/eval-v20-automation-report.ts
node spike/src/eval-v20-automation-report.ts --extra
node --test --test-concurrency=1 spike/src/codex-ingress.test.ts spike/src/eval-v20-continuity.test.ts spike/src/eval-v20-continuity-policy.test.ts spike/src/eval-v20-wire-policy.test.ts
node spike/src/eval-v20-ingress.ts --large
node spike/src/eval-v20-wire-policy.ts
node spike/src/eval-v20-continuity-report.ts
node --test --test-concurrency=1 spike/src/eval-v20-followups.test.ts spike/src/eval-v20-journeys.test.ts spike/src/eval-v20-ws-cost.test.ts spike/src/eval-v20-revisit.test.ts
node spike/src/eval-v20-revisit-report.ts --full
node spike/src/eval-v20-ws-cost.ts --full
node --test --test-concurrency=1 spike/src/codex-replay.test.ts spike/src/codex-replay-recall.test.ts spike/src/eval-v20-replay-wire.test.ts spike/src/eval-v20-text-exit.test.ts
node spike/src/eval-v20-replay-wire.ts --full
node spike/src/eval-v20-replay-http.ts
node spike/src/eval-v20-text-exit.ts --full
node --test --test-concurrency=1 spike/src/codex-tight-replay.test.ts spike/src/codex-tight-recall.test.ts spike/src/codex-tight-ingress.test.ts spike/src/codex-replay-pressure.test.ts
node spike/src/eval-v20-tight-wire.ts --full
node spike/src/eval-v20-tight-wire.ts --holdout
node spike/src/eval-v20-tight-wire.ts --large
node spike/src/eval-v20-ws-ingress.ts --large
node spike/src/eval-v20-replay-http.ts --reject
node spike/src/eval-v20-endurance.ts --large
node spike/src/eval-v20-endurance.ts --large --wide
node spike/src/eval-v20-late-notes.ts --full
node spike/src/eval-v20-natural-report.ts --holdout
node spike/src/eval-v20-exit-forks.ts --holdout --natural
node spike/transport/v20-replay-host.ts --enforce
node spike/transport/v20-replay-host.ts --unknown
node spike/src/eval-v20-capacity-report.ts --large --full
```

[动态保留](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-retention_CN.md)按有效输入估算经济性。[混合任务](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-mixed_CN.md)比较连续截图、反复查看和转文字时的预测收益。[组合策略](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-router_CN.md)增加自然用语和同轮工具动作，检查首次改写和转文字后整段费用。[容量回放](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-capacity_CN.md)按实际编码字节和模拟限额判断能否发送。[长任务自动化](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-automation_CN.md)分别比较完成率、短对话开销、增量重发及宿主压缩。容量对照和费用对照单列，失败不折算为节省。

[截图追问与重连成本](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-revisit_CN.md)分别核对脚本完成、统一退图、额外图像输入与重连后保留的共同前缀。帧报告使用实际编码数据和估算 token，脚本报告另测已知上限与断线位置。

[完整重放保护](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-replay-wire_CN.md)验证实际 WS 帧、zstd 请求、引擎重启和本地 MCP 取回。HTTP 脚本会启动临时引擎和回环上游。[长工具链转文字](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-text-exit_CN.md)比较不同退图时点的估算费用。均使用合成数据。

[第九轮回环](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-tight-wire_CN.md)使用已安装的 Codex CLI、临时目录和本机模拟服务，默认接受所有有效重放。`--enforce` 实际拒绝超限请求，原生组预期在第 4 个结果失败。`--unknown` 只跑默认预算的 CAM，不预告服务端上限。不会使用真实模型账户。[百步任务与缓存](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-endurance_CN.md)列出大图、普通追问和各项隔离实验的具体口径。

[14 轮真机对照](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/retrieval/v20-review_CN.md)另有配置预检和消耗额度的运行入口。仅 `--v20` 配对的原生组直连，历史订单脚本默认仍使用代理透传作传输对照。重试、失败与用量缺失不能按零处理。

日常先做相关离线回归。有模型行为风险时补小规模配对验证。重要算法变更、发布性能结论或小样本无法判定时，按[评测方法](../eval/benchmarks/README_CN.md)先定预算和停止条件再扩大范围。真实长会话对照与测绘放在 [eval](../eval/README_CN.md)，早期 `v0.24.0` 及之前的合成数据报告保留在 Git 标签 `v0.24.0`。

只引用版本、路径、模型和任务相符的证据。模拟服务只验证链路，单例不能推出普遍成功率。保留失败和零命中，缺失用量记未知。比较时同时检查取图与任务正确性、全程成本和缓存读写。总输入、上传字节和命中率都不能单独证明省钱。
