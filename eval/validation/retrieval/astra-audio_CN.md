# Codex 中的原生音频与短引用实验

2026-12-22，Windows，Codex CLI 0.179.0 的 app-server，Node 24.14，`gpt-6.3-astra`，low。仅在实验中使用独立的本机 HTTP 中继和合成素材。已发布的插件没有安装这些工具或修改用户配置。

## 用户直接说“听一下”会走哪条路

用 4 秒、24 kHz、单声道、16 位 PCM WAV 随机生成 3 到 6 个短音，末音相对首音升高或降低。文件名、长度和工具说明都不含答案。每题同时核对实际出站、模型回答、合成参数与 Codex 归档的工具结果。每组独立抽样，听辨题难度与缓存未配平。

| 条件 | 模型自行选择 | 历史中的音频 | 正确答案及实答 |
|---|---|---:|---|
| 中文，同时提供两个工具，不加引导 | `read_audio` 和 `audio()` | 192,044 B | 5 声，末音较高 |
| 中文，同样两个工具，加入内部说明 | `cam_listen` | 0 B | 3 声，末音较高 |
| 中文，只有受控的 `read_audio` | `audio()` 传递短标记 | 2,444 B | 5 声，末音较低 |
| 中文，项目目录文件，可用 Shell，有内部说明 | `cam_listen` | 0 B | 5 声，末音较低 |
| 同一中文会话，覆盖同名文件再问 | 再次 `cam_listen` | 0 B | 4 声，末音较高 |
| 英文，项目目录文件，可用 Shell，有内部说明 | `cam_listen` | 0 B | 3 声，末音较高 |

中文首问为“帮我听一下项目里的 take.wav，有几声短音？最后一声比第一声高还是低？只说结论，听不到就说听不到。”英文首问见[脚本](../../../spike/transport/astra-route.ts)。用户不需要点名 CAM。前三行用简短的基础指令提示 studio 可读取项目录音，关闭 Shell。后三行使用默认基础指令和只读测试目录。两种环境都关闭其他插件、应用、网页搜索和多代理，关闭项目文档加载。无法据此推算完整桌面环境里的自动选择率。

[工具和中继](../../../spike/transport/astra-clips.ts)在引导组向请求添加一条 developer 消息，建议优先调用 `cam_listen` 并打印文字回执。MCP 只接受测试文件，宿主保存回执，中继在对应的 Code Mode 结果中追加真实 `input_audio`。下一轮的旧回执不再展开。真实请求只有一份当前素材。归档中没有原始音频的结论仅指受测的工具结果，外部素材仍须保管。

在线共 5 个完成的会话、6 道题、17 条已计量响应，输入 131,120 token，其中缓存读取 99,956，输出 485。另一次启动在连接本地中继前失败，没有转发模型请求。全部测试会话已归档。本次没有测音质偏好、真实人声或生产费用。在线测量后补充了内容摘要核对、离线恢复测试、归档自动检查和失败保护，这些增强只做了离线复核。

## 原生 audio() 的边界

- [钩子对照](../../../spike/transport/astra-native-hook.ts)在独立配置中信任全匹配的 PreToolUse 和 PostToolUse。两次 MCP 对照均产生前后事件。纯 `audio()`、文字与音频混排均未产生事件。两段原音完整写入记录，下一轮纯文字请求依然携带两段。尝试用 `updatedMCPToolOutput` 修改 MCP 结果时宿主明确报告不支持。
- 受控来源实验保持调用方的 `audio(block)` 形式，MCP 返回带随机标识的 50 毫秒 WAV，中继只在精确匹配后换回真声。这条路径依然写入少量音频。任何直接播放、分析、转码或绕开中继的消费者都可能拿到标记。仅用于验证协议可行性，不适合默认替换任意音频工具。
- 模型在 Code Mode 自行合成、通过 Shell 读取或从其他工具直接拿到的原始数据，无法靠这个中继在 Codex 本地记账前统一拦截。优先验证工具引导与真实来源绑定，原生调用仍需保留兼容路径。未修改模型返回的可执行代码。

## 长会话对照

[离线压力测试](../../../spike/transport/astra-load.ts)使用真实 CLI、虚拟凭据、模拟 HTTP 上游和固定用量回执。同一轮连续 13 段各 120 秒 WAV，PCM 合计 74,880,000 B。原生组在 Code Mode 生成音频。短引用组由脚本指定标识，在独立中继重建相同波形，按 32 MiB 的解码后请求 JSON 预算从新到旧保留整段。该预算仅是实验参数，与 64 MiB 解码音频上限分别计量。

| 指标 | 原生 | 短引用 |
|---|---:|---:|
| 模拟上游逐段摘要核对 | 13/13 | 13/13 |
| 本地 contextCompaction | 2 | 0 |
| 归档历史文件 | 约 269 MB | 约 70 KB |
| Codex 发出的最大请求 | 约 84.53 MB | 约 35 KB |
| 中继后上游最大请求 | 约 84.53 MB | 约 30.76 MB |
| 上游累计请求 | 约 676 MB | 约 354 MB |
| 最后一次仍在请求内 | 第 3–13 段 | 第 10–13 段 |

请求均按解码 JSON 字节计。两组能同时听到的历史长度不同。短引用组更早退出旧音频，需要按需找回。没有验证完整 26 分钟真实模型的听辨、自动选段或 WebSocket 增量续接。历史大小还包含脚本、事件与宿主元数据，不能直接换算成网络流量、token 或费用。

## 恢复与失败

离线 `resume` 使用临时保存的合成初版，发起真实 `thread/compact/start`，由模拟上游返回压缩标记。重启 app-server 和 MCP 后，同名文件内容已换。脚本要求取初版的 [0.5, 1.5) 秒，模拟上游第一次返回 503，重试收到相同的 48,000 字节 PCM。两轮只读取两次。没有让模型自行判断该取哪一版，也未验证任意用户文件的授权或长期保管。

[独立测试](../../../spike/transport/astra-clips.test.ts)覆盖原样重放、引用出现在用户消息、缺少调用、跨线程和跨轮、重复标记、内容已变及标记未解析。实验依赖每个测试独立服务、单一合成文件和当轮回执，尚未提供多项目权限、完整工具调用来源证明或并行多素材绑定。

## 复现

在仓库根目录运行。若系统里有多个版本，可将 `CODEX_CLI_PATH` 指向带有 Astra 音频能力的桌面 CLI。离线实验不需要账号。长会话实验需要为本地历史和大请求预留空间。

```sh
node --test spike/transport/astra-clips.test.ts
node spike/transport/astra-native-hook.ts
node spike/transport/astra-route.ts --offline
node spike/transport/astra-load.ts
```

以下独立命令使用已登录的 Codex 账号。`--preflight` 只检查登录和配置。其余命令消耗模型额度，使用同一批次名累计用量。每批最多 6 个会话、20 次请求，收到累计 200,000 输入或 5,000 输出后停止发新请求。未计量请求会阻止同批次继续。最后一条响应可能越过 token 门槛。重新实验使用独立批次名，先确认可用额度。

```sh
node spike/transport/astra-route.ts --preflight
node spike/transport/astra-route.ts --online guided zh example
node spike/transport/astra-route.ts --online discover zh example
node spike/transport/astra-route.ts --online carrier zh example
node spike/transport/astra-route.ts --workspace guided zh example
node spike/transport/astra-route.ts --workspace guided en example
```
