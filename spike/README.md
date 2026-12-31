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

验证同轮压缩后的原图补发时，同时检查上游收到的图片、累计请求字节和编号取回。以下命令使用离线夹具，后两条启动本机模拟上游。对照旧版使用 `--source` 指定含 `plugin/src/proxy.ts` 的旧版源码目录。

```sh
node --test --test-concurrency=1 spike/src/codex-compaction-resend.test.ts spike/src/codex-compaction-reader.test.ts spike/src/codex-ws-compaction-resend.test.ts spike/src/codex-history-replay.test.ts spike/src/claude-compaction.test.ts spike/src/platform-compaction.test.ts
node spike/src/eval-compaction-resend.ts
node spike/src/eval-compaction-resend.ts --no-reader
```

### 对话音频与项目媒体

对话音频用 `node --test --test-concurrency=1 "spike/src/native*.test.ts"` 覆盖来源、按毫秒回读、重试、压缩、工具授权、HTTP 和 WS 清单。Windows 上的 `node spike/transport/native-audio-live.ts --offline --compact` 使用隔离的客户端、本地 MCP 和模拟响应。在线入口另行使用订阅额度。

[连续读取](../docs/spec.md#read-loops)可用 `node --test --test-concurrency=1 spike/src/read-loop.test.ts spike/src/codex-log-security.test.ts spike/src/media-relay.test.ts spike/src/claude-read-loop.test.ts spike/src/platform-image-loop.test.ts` 验证。同一脚本的 `node spike/transport/native-audio-live.ts --offline --loop` 在隔离的 Codex CLI 中依次检查正常回听、重复状态和改区间后恢复。仅支持离线运行，和 `--compact` 分开测试。

项目 WAV 与视频媒体链路可用以下命令进行离线回归（均使用本机模拟上游与隔离目录，不触碰真实授权和素材）：

```sh
node --test --test-concurrency=1 "spike/src/media-*.test.ts"
node --test --test-concurrency=1 "spike/src/*antigravity*.test.ts" spike/src/platforms.test.ts spike/transport/a1-replay.test.ts
```

需要 FFmpeg、FFprobe 与无头浏览器检查时，可按需设置 `CAM_TEST_VIDEO=1`、`CAM_TEST_VIDEO_PANEL=1` 或在 Windows 上设置 `CAM_TEST_ASTRA_VOICE=1`。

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

Codex 与 Antigravity 的 `--online` 会使用真实订阅额度。Antigravity 的 `--preflight` 也涉及真实登录和服务发现。两者均不属于离线回归。

在线选稿脚本只接受 Windows 上**独立、已登录、仅用于这项测试**的 Codex 配置目录。将其绝对路径写入 `CAM_REVIEW_CODEX_HOME`，保持日常 `CODEX_HOME` 不变。确认使用订阅额度并关闭自动充值后，运行 `node spike/src/review-codex-probe.ts --online zh` 或 `--online en`。脚本拒绝日常目录、活动会话和陌生归档。每种语言新建四个测试会话，最多发出 14 次模型请求，结果留在 Git 忽略的 `local/review-live-codex`。未完成归档、缺少签收、选错图或取回额外图片均计为失败。

## 文字变更

面板在 [panel.html](../plugin/src/panel/panel.html) 同步简中、英文、日文。Claude 桌面语言读取见 [panel-language.ts](../plugin/src/panel/panel-language.ts)，备用面板的文字在 [hooks/register.js](../hooks/register.js) 的 `WORDS`。服务和 CLI 在 [messages.ts](../plugin/src/core/messages.ts) 同步简中、英文。检查[中英文字与占位参数](src/language.test.ts)和[面板日文及语言选择](src/panel-language.test.ts)。面板支持日文不改变模型语言。

修改 [words.ts](../plugin/src/core/words.ts) 的模型可见占位或说明时，可先运行[语言测试](src/language.test.ts)和[请求改写回归](src/rewrite-golden.test.ts)。只改文档、注释或面板翻译无需调用模型。

<a id="live-checks"></a>
## 可选的真机自测

以下脚本用于观察真实模型的行为，使用已登录的 Codex 账户并消耗额度。提交贡献不要求拥有特定模型或运行这组脚本。可在 PR 中列出已验证的场景和仍待核实的行为。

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

真实重度多模态长会话的对照实测与跨版本测绘见 [eval](../eval/README_CN.md)。日常开发先运行相关的离线回归；需要发布性能结论时，按[评测方法](../eval/benchmarks/README_CN.md)基于真实长会话或代表性重负载定好预算、口径和停止条件再运行对照。

只引用版本、路径、模型和任务相符的证据。模拟服务只验证链路，单例不能推出普遍成功率。保留失败和零命中，缺失用量记未知。比较时同时检查取图与任务正确性、端到端耗时、请求次数和缓存读写。
