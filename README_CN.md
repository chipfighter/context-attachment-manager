<h1 align="center"><img src="plugin/assets/logo.png" width="34" height="34" align="absmiddle" alt=""> Context Attachment Manager (CAM)</h1>

<p align="center">
  <b>上次选了哪一版？还有哪几处没改？</b><br>
  CAM 在本机管理多模态素材，让 Agent 换个对话也能找到定稿和待办。
</p>

<p align="center">
  <b><a href="#install">安装</a></b> &nbsp;·&nbsp; <a href="#review">选稿</a> &nbsp;·&nbsp; <a href="#handoff">四端协作</a> &nbsp;·&nbsp; <a href="#media">文件支持</a> &nbsp;·&nbsp; <a href="#sdk">SDK</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/project-media-zh.svg#still">
    <img src="docs/images/project-media-zh.svg" width="100%" alt="同一项目中，Codex 分别与 Claude Code 和 Antigravity App 的 Gemini 交接设计稿。Your Agent 通过 CAM SDK 接入。不同客户端可按需使用图片、音频、视频、PDF 和工具日志。">
  </picture>
</p>

<p align="center"><sub><a href="README.md">English</a> &nbsp;·&nbsp; 简体中文 &nbsp;·&nbsp; <a href="#languages">全部 18 种语言</a></sub></p>

<a name="install"></a>

## 开始使用

[Codex](INSTALL.md#codex) 和 [Claude Code](INSTALL.md#claude-desktop) 可以按[指南](INSTALL.md)手动安装，也可以直接把下面这条消息发给 Agent。

> **隐私提示**　CAM 只读原件，修改 Codex 连接设置前会备份配置。本机代理可读取请求正文和认证头，模型照常计费。默认开启的[桌面交接](INSTALL.md#visual-handoff)可能把描述、选稿、反馈原话和按需取回的原图发送给另一家模型服务商。

```text
请按这份指南帮我安装 CAM。
https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md
```

安装后请重启 Codex，或新开 Claude Code 会话。使用 **Antigravity App** 时，请通过 [CAM 启动器](INSTALL.md#google-antigravity-app)打开应用。

[全部 14 个平台](#platforms) · [本地数据](INSTALL.md#your-data) · [自动更新](INSTALL.md#update) · [卸载](INSTALL.md#uninstall)

<a name="review"></a>

## 换个对话，接着改稿

以 Codex 为例，用 ChatGPT 账号登录，在主对话中一次上传三张 PNG 设计稿。保持自动选图和交接开启，两次对话使用同一账号、客户端配置和项目目录。

> **选稿**　审核页就定第二版。标题放大一点，按钮改成绿色，列表行距加宽。
>
> **确认进度**　标题已经放大了，这一项我确认完成了。
>
> **新开对话**　审核页最后定的是哪版？还剩哪些修改没做？

**第二版，还剩两项。** 按钮改成绿色，列表行距加宽。上传新稿不会自动改选。

CAM 能识别部分中英文选稿和反馈。助手说已改好，先记为待核对。经你确认后才算完成。本机索引连续 7 天没有改动就会过期。

[免账号试用](docs/projects_CN.md#review) · [更正选稿](docs/projects_CN.md#选错了或没接上) · [关闭自动接续](docs/projects_CN.md#privacy)

### 上下文压缩后，怎么核对原图？

直接描述你想看的画面。Codex 和 Claude Code 可以按 CAM 留下的编号，从本机对话记录里取回一张或多张原图。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/cam-zh-dark.gif">
    <img src="docs/images/cam-zh-light.gif" width="100%" alt="改按钮文案时，CAM 把六张截图换成编号，请求正文从 3.09 MB 降至 10.3 KB。随后 Codex 取回第一张手机截图，把收藏按钮移回商品图右上角，保留新版布局和文案。">
  </picture>
</p>

<p align="center"><sub>「保留新版布局，把收藏按钮放回第一版的位置。」六张旧截图中，Codex 只取回了第一张。</sub></p>

<a name="handoff"></a>

## 在同一台电脑上换 Agent

**交接选稿。** 在 Codex 选定第 7 版，再用 Antigravity App 打开同一项目。问 Gemini「上次选了哪版？」它可以根据选稿记录回答。追问「那版的状态标签是什么颜色？」时，它才需要看原图。

[桌面交接预览版](INSTALL.md#visual-handoff)默认开启，支持 Codex ↔ Claude Code 和 Codex ↔ Antigravity 中的 Gemini。两端需共用项目目录和 CAM 引擎，并开启自动选图。每组最多 20 张 PNG，聊天记录各自独立。

**共享项目文件和修改进度。** [项目库](docs/projects_CN.md#access)默认关闭。在 Codex 或 Claude Code 素材面板点「项目」，或用[终端命令](INSTALL.md#project-library)打开。首次启用后重启客户端，再给各端和通过 [SDK](#sdk) 接入的自建 Agent 分别授权。

可以指定共享的图片版本、音视频片段、PDF 页面和日志行段。[选稿和逐条反馈的进度](docs/projects_CN.md#share-review)需单独授权。设置好后，关掉面板就能继续在对话中工作。

<details>
<summary>四端协作演示 · 从选稿到导出原图（SDK 示例）</summary>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/handoff-zh-dark.gif">
    <img src="docs/images/handoff-zh-light.gif" width="100%" alt="CAM SDK 协作示例。Codex 选定第 7 版，Gemini 改选第 1 版，Claude Code 核对标签样式，Your Agent 导出第 1 版。">
  </picture>
</p>

<p align="center"><sub>SDK 示例中，Gemini 把选择从第 7 版改为第 1 版，Claude Code 核对标签样式，自建 Agent 导出第 1 版原图。</sub></p>

</details>

<a name="media"></a>

## 文件与平台支持

CAM 支持图片、音频、视频、PDF 和工具日志。能回查哪些内容，取决于你使用的客户端。

| 客户端 | 可以交给 Agent 的任务 |
| --- | --- |
| **Codex** | 找回原图，[按行查日志](INSTALL.md#long-screenshot-sessions)，[回听对话音频](INSTALL.md#conversation-audio)。WAV 可以指定区间，MP3 可以整段回听。 |
| **Claude Code** | 回看原图，或从完整读过的 PDF 中取回指定页面，核对表格和脚注。 |
| **Antigravity** | Gemini 用 `read_file` 完整读过[本机 MP3 或 MP4](INSTALL.md#google-antigravity-app) 后，可按原路径重读。直接上传的文件不变。 |
| **自建 Agent** | 通过 [CAM SDK](#sdk) 管理图片历史，或按权限读取同一项目的素材、选稿和反馈。 |

**Codex 项目音视频**需分别授权。支持的 Astra 模型可以对比 [PCM16 WAV 配音](INSTALL.md#project-wav-files)，本机面板可保存并对比 [MP4 版本](INSTALL.md#local-mp4-versions)。把视频片段发给模型仍属实验功能，默认关闭。

即使模型原生支持音视频，能核对什么也取决于客户端实际发送的内容。视频抽帧没有声音，保存在磁盘上的 WAV 也可能只给模型留下文件名。[各端实际能收到什么](docs/projects_CN.md#clients)

<a name="platforms"></a>

<details>
<summary>全部 14 个客户端和框架 · 接入方式与验证范围</summary>

下表记录自动选图的适配情况。已用 7 款真实客户端测试原图取回，其中 4 款使用模拟回复。

| 平台 | 接入方式 | 验证情况 |
| --- | --- | --- |
| [Codex](https://github.com/openai/codex) | [桌面版（带面板）和 CLI](INSTALL.md#codex) | 真实模型 |
| [Claude Code](https://github.com/anthropics/claude-code) | [Code 标签页（带面板）和 CLI](INSTALL.md#claude-desktop) | 真实模型 |
| [Google Antigravity App](https://antigravity.google/) | [用 CAM 启动器打开应用](INSTALL.md#google-antigravity-app) | 真实模型 |
| [WorkBuddy](https://www.workbuddy.cn) | 本机代理与 MCP | 真实客户端，模拟回复 |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli) | 本机代理与 MCP（API 密钥登录） | 真实客户端，模拟回复 |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | 原生 dsh 插件 | 真实客户端，模拟回复 |
| [Hermes Agent](https://github.com/NousResearch/hermes-agent) | 原生 Python 插件 | 真实客户端，模拟回复 |
| [OpenCode](https://github.com/anomalyco/opencode) | 模型服务配置与 MCP | 适配器已就绪 |
| [pi](https://github.com/earendil-works/pi) | pi 扩展 | 适配器已就绪 |
| [Qwen Code](https://github.com/QwenLM/qwen-code) | 模型服务配置与 MCP | 适配器已就绪 |
| [Cline](https://github.com/cline/cline) | 自选模型服务与 MCP | 适配器已就绪 |
| [Kilo Code](https://github.com/Kilo-Org/kilocode) | 自选模型服务与 MCP | 适配器已就绪 |
| [goose](https://github.com/aaif-goose/goose) | 在 `config.yaml` 中配置扩展 | 适配器已就绪 |
| [Cherry Studio](https://github.com/CherryHQ/cherry-studio) | 在设置里配置 API 地址与 MCP | 适配器已就绪 |

[安装与登录要求](INSTALL.md#other-agents) · [哪些平台能互相交接？](INSTALL.md#visual-handoff) · [用 SDK 接入自建 Agent](#sdk)

</details>

<a name="controls"></a>

<details>
<summary>面板、手动选图、项目权限与更新</summary>

- 在 Codex 桌面版打开「上下文素材」，或在 Claude 桌面版的 Code 标签页输入 `/cam`。固定参考图可让 Agent 每轮都看到它。
- Codex 项目音视频读取需主动开启。Windows 支持，Linux 处于实验阶段，macOS 暂不支持。回听对话里已有的音频无需项目授权。
- 从 GitHub 安装的 Codex 和 Claude Code 插件默认自动更新。[关闭更新](INSTALL.md#update)
- [大请求和重连限制](INSTALL.md#long-screenshot-sessions)

</details>

<details>
<summary>查看最近 7 天或 30 天的本机统计</summary>

打开 Codex 或 Claude Code 素材面板的**统计**，查看省略图片张次、请求体大小变化和压缩后取回的原图数量。统计仅在本机保存日期和数字。

<img src="docs/images/stats-zh.png" width="385" alt="本机近 30 天统计示例，显示每日省略图片张次、请求正文净变化和取回原图的张次。">

在源码目录里运行 `./cam stats`，Windows PowerShell 用 `.\cam.cmd stats`。加 `--json` 可导出每日数据。[统计口径与本机诊断命令 cam doctor](INSTALL.md#usage-statistics)

</details>

<a name="use-cases"></a>

## 还可以用在哪些任务里？

- **前端开发**　让 Agent 对照设计稿和页面截图，核对按钮位置、间距和选中状态。
- **浏览器自动化**　取回结算页报错前后的截图，找到被清空的字段，再[查回对应日志行](INSTALL.md#long-screenshot-sessions)。
- **视频制作**　如果第 8 镜的红围巾变成了蓝色，一次找回角色设定图和第 7 镜的尾帧，核对后只重做第 8 镜。
- **配音复核**　让 Codex 连续回听三版配音。请求空间足够时，三段原声可以放在一起比较。
- **商品图制作**　在面板里固定包装参考图，每次换背景都能核对商标和配色。

<a name="sdk"></a>

## 接入自己的 Agent

[CAM SDK 0.3.0](sdk/README.md) 适用于 Node.js 24+ 和 ESM。同一轮里工具连续截图时，`createCAM()` 可以把较早的截图成批替换为 ID。请在自己的应用中保留原始历史。图片 ID 只在当前内存会话中有效。[Chat Completions](sdk/README.md#protocols) 需搭配支持在工具结果中返回图片的网关。

用 [`connectProject()`](sdk/README.md#same-machine-projects) 连接本机安装的 CAM 0.24.0 项目库，用 `turn.review()` 接续已授权的选稿和反馈。

[下载 SDK](https://github.com/chipfighter/context-attachment-manager/releases/download/sdk-v0.3.0/context-attachment-manager-sdk-0.3.0.tgz) · [接入模型调用流程](sdk/README.md#wire-it-into-a-model-loop) · [适配已有客户端](ADAPTERS.md)

<details>
<summary>从源码运行双模型示例，无需 API 密钥</summary>

在完整源码的根目录运行。示例模拟两个模型服务。

```sh
cd sdk
npm install
npm pack
node examples/orders.mjs
```

将生成的 `.tgz` 安装到自己的项目，再注册 `cam_view_image`。用 `prepare` 处理请求，只把 `prepared.body` 发给模型。[查看双模型示例](sdk/examples/orders.mjs)

</details>

<a name="developers"></a>

<details>
<summary>查看架构图和接入方式</summary>

```mermaid
flowchart TB
    C["Codex"] --> P(["客户端适配器"])
    G["Gemini"] --> P
    A["Claude Code"] --> P
    Y["Your Agent"] --> S(["Node.js SDK"])
    P --> M["CAM<br/>多模态上下文管理"]
    S --> M
    M --> I["建立素材索引"]
    M --> O["省略重复图片"]
    M --> R["按需取回原图"]
    M --> H["交接选稿记录"]
    classDef core fill:#18558f,color:#fff,stroke:#144d83,stroke-width:2px
    classDef entry fill:#eaf3ff,color:#164679,stroke:#8eb5e1
    classDef task fill:#e4f6ef,color:#105540,stroke:#7dbba9
    class M core
    class P,S entry
    class I,O,R,H task
```

</details>

<details>
<summary>技术原理 · 如何保留原图、减少重复上传？</summary>

缩略图可能看不清小字，文字摘要可能漏掉你下一轮想问的字段。CAM 在图片原来的位置留下稳定编号。Agent 需要核对时，原图随工具结果追加到当前轮末尾，本机原始对话和文件保持不变。

下图比较四种发送方式，蓝色表示模型服务可以复用的请求前缀。

![四种连续发送图片的方式，以及各自可以复用的请求前缀。](docs/images/cache-compare-zh.svg)

[平台适配器](https://github.com/chipfighter/context-attachment-manager/tree/main/plugin/src/adapters)识别会话，[协议适配器](https://github.com/chipfighter/context-attachment-manager/tree/main/plugin/src/adapters/protocols)定位图片，[共享核心](https://github.com/chipfighter/context-attachment-manager/blob/main/plugin/src/core/session.ts)决定哪些保留原图。自动选图时，模型通过 `cam_view_image` 按编号取回旧图，下一轮再省去取回的副本。

![原位置保留 IMG-001，当前轮末尾取回原图，下一轮省去副本。](docs/images/cache-fetch-zh.svg)

</details>

<a name="results"></a>

## 实测与局限

- [真实多媒体长会话对照](eval/codex-long-sessions_CN.md)　在真实视频项目的续聊对照（第 44 轮、5 次压缩后）中，原生 Codex 因高清上传失败耗时 8 分 13 秒、21 次请求；启用 CAM 从历史取回四张原画，5 次请求、1 分 45 秒答完，总输入减少 75.6%（单看第二问慢约 13 秒）。在另一项超大分叉项目（第 71 轮）中，CAM 约 126 秒完成压缩并找回选定原画与两份预览，原生经历五次流中断约 401 秒停止未得答案。
- [两长会话跨版本测绘](eval/codex-history-telemetry_CN.md)　上述两条真实项目跨 `v0.21.3`～`v0.24.0` 累计 3,773 笔响应，全程缓存命中率 97.71%（单笔中位数 99.54%），971 笔匹配 HTTP 正文从 103.88 GB 压至 12.17 GB（−88.3%），257 笔超 256 MiB 请求压入限额顺利完成，394 次实际带图返回 100% 逐字节与原件一致。

[查看真实实测、评测口径与历史归档 →](eval/README_CN.md)

---

<p align="center"><a href="https://github.com/chipfighter/context-attachment-manager/discussions/34">参与讨论</a> · <a href="https://github.com/chipfighter/context-attachment-manager/issues/new/choose">报告问题</a> · <a href="CHANGELOG.md">更新记录</a> · <a href="CONTRIBUTING.md">参与开发</a> · <a href="LICENSE">MIT</a></p>

<a name="languages"></a>

<p align="center"><sub>
  <a href="README.md">English</a> · <b>简体中文</b> · <a href="README_TW.md">繁體中文</a> · <a href="README_JA.md">日本語</a> · <a href="README_KO.md">한국어</a> · <a href="README_VI.md">Tiếng&nbsp;Việt</a><br>
  <a href="README_ES.md">Español</a> · <a href="README_PT_BR.md">Português&nbsp;(Brasil)</a> · <a href="README_FR.md">Français</a> · <a href="README_DE.md">Deutsch</a> · <a href="README_IT.md">Italiano</a> · <a href="README_PL.md">Polski</a><br>
  <a href="README_RU.md">Русский</a> · <a href="README_TR.md">Türkçe</a> · <a href="README_AR.md">العربية</a> · <a href="README_HI.md">हिन्दी</a> · <a href="README_ID.md">Bahasa&nbsp;Indonesia</a> · <a href="README_TH.md">ไทย</a>
</sub></p>
