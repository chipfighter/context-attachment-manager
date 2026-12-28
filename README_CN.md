<h1 align="center"><img src="plugin/assets/logo.png" width="36" height="36" align="absmiddle" alt=""> Context Attachment Manager (CAM)</h1>

<p align="center"><b>上次选了哪版？还有哪几处没改？换个对话，接着问。</b></p>

**Context Attachment Manager（CAM）** 是运行在本机的 AI Agent 多模态上下文管理插件。它能从对话中接续选稿和反馈，并在[支持的客户端](#media)按需找回原图、回听音频、复核视频、查阅 PDF 页面和工具日志。

对话压缩后，Codex 和 Claude Code 仍能找回原图。你可以在同一客户端[继续改稿](docs/projects_CN.md#review)，也可以让同一台电脑上的 Codex、Claude Code、Antigravity App 里的 Gemini 和自建 Agent [按授权共用项目素材](#handoff)。

<p align="center"><b><a href="#install">安装插件</a></b> · <a href="#media">文件支持</a> · <a href="#platforms">14 个平台</a> · <a href="#sdk">接入 SDK</a> · <a href="#developers">架构图</a> · <a href="#handoff">交接演示</a> · <a href="#use-cases">适用场景</a> · <a href="#results">实测</a></p>

<p align="center">
  <a href="README.md">English</a> &nbsp; <b>简体中文</b> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_TW.md">繁體中文</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_JA.md">日本語</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_KO.md">한국어</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_VI.md">Tiếng&nbsp;Việt</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_ES.md">Español</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_PT_BR.md">Português&nbsp;(Brasil)</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_FR.md">Français</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_DE.md">Deutsch</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_IT.md">Italiano</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_PL.md">Polski</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_RU.md">Русский</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_TR.md">Türkçe</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_AR.md">العربية</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_HI.md">हिन्दी</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_ID.md">Bahasa&nbsp;Indonesia</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_TH.md">ไทย</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/project-media-zh.svg#still">
    <img src="docs/images/project-media-zh.svg" width="100%" alt="同一项目中，Codex 分别与 Claude Code 和 Antigravity App 的 Gemini 交接设计稿。Your Agent 通过 CAM SDK 接入。不同客户端可按需使用图片、音频、视频、PDF 和工具日志。">
  </picture>
</p>

<a name="developers"></a>

## 上下文压缩后，CAM 怎么找回之前的截图？

CAM 在本机给图片建索引，用简短编号替代旧图。上下文压缩后，Codex 和 Claude Code 仍能根据索引，从本地对话记录中一次取回一张或多张原图。你只管描述画面，不用记编号。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/cam-zh-dark.gif">
    <img src="docs/images/cam-zh-light.gif" width="100%" alt="改按钮文案时，CAM 把六张截图换成编号，请求正文从 3.09 MB 降至 10.3 KB。随后 Codex 取回第一张手机截图，把收藏按钮移回商品图右上角，保留新版布局和文案。">
  </picture>
</p>

<p align="center"><sub>「保留新版布局，把收藏按钮放回第一版的位置。」六张旧截图，Codex 只取回了第一张。</sub></p>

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

<a name="handoff"></a>

### 在 Codex 里选好的设计稿，Gemini 能直接打开吗？

可以。用 CAM 的桌面交接预览版，在 Codex 选定第 7 版，再用 Antigravity App 打开同一项目。问 Gemini「上次选了哪版？」它能根据选稿记录回答。再问「那版的状态标签是什么颜色？」它才取回第 7 版原图。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/handoff-zh-dark.gif">
    <img src="docs/images/handoff-zh-light.gif" width="100%" alt="CAM SDK 协作示例。Codex 选定第 7 版，Gemini 改选第 1 版，Claude Code 核对标签样式，Your Agent 导出第 1 版。">
  </picture>
</p>

<p align="center"><sub>SDK 协作示例 · 在 Gemini 改选第 1 版后，Claude Code 核对新版样式，自建 Agent 导出定稿原图。</sub></p>

**桌面交接预览版**　支持 Codex ↔ Gemini（Antigravity App）和 Codex ↔ Claude Code 两组独立交接。共用项目目录和本机 CAM 引擎，开启自动选图后，两端能接续选稿记录、按需取回原图。每组最多 20 张 PNG。对话历史各自独立，音视频和 PDF 不随选稿交接。[条件与关闭方法](INSTALL.md#visual-handoff)

**[换个对话接着改稿](docs/projects_CN.md#review)**　用同一账号、同一客户端打开同一项目目录，保持自动选图和交接开启。把几张 PNG 按顺序一起发给 Agent，像平常一样沟通。

> **选稿时**　审核页就定第二版。标题放大一点，按钮改成绿色，列表行距加宽。<br>
> **核对后**　标题已经放大了，这一项我确认完成了。<br>
> **新开对话**　审核页最后定的是哪版？还剩哪些修改没做？

这时应该能答出**选了第二版，还要把按钮改成绿色、加宽行距**。CAM 可以识别中英文中明确的选择和反馈。助手说改好了，先标成待核对，等你确认才算完成。无需手动维护清单，连续 7 天没有改动的本地续接记录会过期。[免账号试用](docs/projects_CN.md#review)

**[同一项目，四端协作](docs/projects_CN.md#share-review)**　打开 `cam project` 给各端授权一次。选稿和反馈单独授权，图片、PDF 页面、音视频片段和日志行段也能按需共享。平时可以关掉面板，直接和 Agent 对话。[各端实际能收到什么](docs/projects_CN.md#clients)

<details>
<summary>技术原理 · 如何保留原图、减少重复上传？</summary>

缩略图可能看不清小字，文字摘要可能漏掉你下一轮想问的字段。CAM 在图片原来的位置留下稳定编号。Agent 需要核对时，原图随工具结果追加到当前轮末尾，本机原始对话和文件保持不变。

下图比较四种发送方式，蓝色表示模型服务可以复用的请求前缀。

![四种连续发送图片的方式，以及各自可以复用的请求前缀。](docs/images/cache-compare-zh.svg)

[平台适配器](https://github.com/chipfighter/context-attachment-manager/tree/main/plugin/src/adapters)识别会话，[协议适配器](https://github.com/chipfighter/context-attachment-manager/tree/main/plugin/src/adapters/protocols)定位图片，[共享核心](https://github.com/chipfighter/context-attachment-manager/blob/main/plugin/src/core/session.ts)决定哪些保留原图。自动选图时，模型通过 `cam_view_image` 按编号取回旧图，下一轮再省去取回的副本。

![原位置保留 IMG-001，当前轮末尾取回原图，下一轮省去副本。](docs/images/cache-fetch-zh.svg)

</details>

<a name="install"></a>

## 给常用的 Agent 安装插件

**安装前须知**

- 按指南只为当前 Agent 安装。CAM 只读原始对话和素材。更改 Codex 连接设置前会先备份配置。
- 本机代理能读取请求正文和认证头，模型照常计费。[自动交接](INSTALL.md#visual-handoff)可能把图片描述、选稿记录和按需取回的原图发给另一家模型服务商。
- 通过 GitHub 安装的 Codex 和 Claude Code 插件默认自动更新。[关闭更新](INSTALL.md#update) · [本地数据](INSTALL.md#your-data) · [恢复连接与卸载](INSTALL.md#uninstall)

**Codex 和 Claude Code**　按[安装指南](INSTALL.md)手动安装，或把下面这句话发给 Agent。[面板与选图](#controls)

```text
请按这份指南为我安装 Context Attachment Manager。
https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md
```

**Google Antigravity App**　[按指南接入](INSTALL.md#google-antigravity-app)，用 CAM 启动器打开应用。普通图标仍直连 Google。

**其他平台**　[查看全部 14 个平台](#platforms) · [按平台安装](INSTALL.md#other-agents)

<a name="media"></a>

**各客户端能管理哪些文件？**

| 客户端 | 可以怎么用 |
| --- | --- |
| **Codex** | 取回原图、[按行查工具日志](INSTALL.md#long-screenshot-sessions)。对话压缩后仍可[回听对话音频](INSTALL.md#conversation-audio)，WAV 可指定区间，MP3 可整段回听。 |
| **Codex 项目文件** | 用支持的 Astra 模型试听和对比 [PCM16 WAV 配音](INSTALL.md#project-wav-files)，在本地面板保存并对比 [MP4 版本](INSTALL.md#local-mp4-versions)。两项需分别授权。让模型看片段仍属实验功能，默认关闭。 |
| **Claude Code** | 找回原图，或从已完整读过的 PDF 中按页取回表格、图注和脚注。 |
| **Antigravity App 中的 Gemini** | 用 `read_file` 完整读过符合条件的[本地 MP3 和 MP4](INSTALL.md#google-antigravity-app) 后，可按原路径重读。直接上传的文件沿用原有处理。 |
| **Your Agent** | 用 [Node.js SDK](#sdk) 在进程内管理原图，或接入同一台电脑上的项目库，按授权接续选稿和反馈。 |

即使模型能直接理解音频和视频，它能核对什么，仍取决于客户端实际发了什么。视频抽帧不带声音，客户端把 WAV 存到本地也不等于模型听到了。CAM 负责保留素材版本，让获准的客户端按需读取对应片段。

<a name="controls"></a>

<details>
<summary>面板、手动选图和项目权限</summary>

- 在 Codex 桌面版打开「上下文素材」，或在 Claude 桌面版的 Code 标签页输入 `/cam`。固定参考图可让 Agent 每轮都看到它。
- Codex 项目音视频读取需主动开启。Windows 支持，Linux 处于实验阶段，macOS 暂不支持。回听对话里已有的音频无需项目授权。
- [大请求和重连限制](INSTALL.md#long-screenshot-sessions)

</details>

### 看看 CAM 帮你做了多少事

在 Codex 或 Claude Code 的素材面板顶部点**统计**，就能看到近 7 天或 30 天省略了多少张次的图片、请求正文大小变化了多少、上下文压缩后又取回了多少张原图。统计只在本机保存日期和数字。

<details>
<summary>查看统计示例和命令行用法</summary>

<img src="docs/images/stats-zh.png" width="385" alt="本机近 30 天统计示例，显示每日省略图片张次、请求正文净变化和取回原图的张次。">

在源码目录里运行 `./cam stats`，Windows PowerShell 用 `.\cam.cmd stats`。加 `--json` 可导出每日数据。[统计口径与本机诊断命令 cam doctor](INSTALL.md#usage-statistics)

</details>

<a name="sdk"></a>

## 用 Node.js SDK 让自建 Agent 找回原图

**[CAM SDK 0.2.0](sdk/README.md)**　用 `createCAM()` 在进程内管理历史图片，用 `connectProject()` 连接本机项目库。宿主接入 `turn.review()` 后，已授权的 Agent 可跨会话接续选稿和修改意见。[下载 SDK](https://github.com/chipfighter/context-attachment-manager/releases/download/v0.22.0/context-attachment-manager-sdk-0.2.0.tgz)

从完整源码仓库的根目录开始。需要 Node.js 24+ 和 ESM。示例模拟两个模型服务，无需 API 密钥。

```sh
cd sdk
npm install
npm pack
node examples/orders.mjs
```

在自己的项目里安装生成的 `.tgz`，注册 `cam_view_image`，用 `prepare` 处理请求，用 `result` 返回原图。[接入模型调用流程](sdk/README.md#wire-it-into-a-model-loop) · [双模型示例](sdk/examples/orders.mjs) · [适配已有客户端](ADAPTERS.md)

<a name="use-cases"></a>

## 适用场景

1. **自动化短剧与视频制作**　让 Agent 调用生图模型画分镜，再用视频模型生成镜头。抽帧检查时，如果发现第 8 镜里主角的红围巾变蓝了，Agent 就能通过 CAM 一次取回角色设定图和第 7 镜尾帧，核对后只重做第 8 镜。
2. **Computer Use 连续截图**　结算流程测了几十步才报错，Codex 可以一次取回报错前后的两张原图。如果 CAM 把测试日志缩成了摘录，Codex 还能[按行查回原文](INSTALL.md#long-screenshot-sessions)，不用重跑测试。
3. **音视频审片与配音复核**　让 Codex 比较三版配音。连续回听时，只要请求空间足够，三段原声就能放在一起听。在 Antigravity App 里改字幕时，Gemini 可以先省去读过的 MP4，核对台词时再按原路径重读。

### 更多用法

- **长对话**　对话压缩后，让 Codex 或 Claude Code 回看最早的截图，核对摘要里没写的图表数值。
- **浏览器自动化**　对比结算页提交前后的两张截图，找出被清空的表单字段。
- **UI 设计与前端开发**　对照设计稿和页面截图，检查按钮位置、间距和选中状态。
- **电商商品图**　在面板里固定包装参考图，每次换背景都能核对商标和配色。
- **PDF 文档核查**　Claude Code 开启自动选图并读入整份 PDF 后，可按页取回原文，核对表格或脚注。
- **跨 Agent 交接**　在 Codex 里选好设计稿，[换到 Gemini 或 Claude Code](INSTALL.md#visual-handoff)，直接核对定稿细节。
- **自建 Agent 工作流**　用 [Node.js SDK](#sdk) 让同一进程内的两个 Agent 共享授权任务。一个记录选稿，另一个只取定稿导出。

<a name="results"></a>

## Codex 跑长任务时，CAM 有什么帮助？

在[两次受控音频比较](eval/validation/retrieval/native-audio_CN.md)中，Codex 使用 Astra，每次调用只能回听一段。中英文两组测试中，模型都只取了三次，每段一次，三段短音的数量全部答对。

在[十轮真机复核](eval/validation/retrieval/v20-pilot_CN.md)中，Codex 自主查回了指定日志行和正确原图。原生一次跑完。CAM 组答完第九题时触发了测试脚本的响应次数上限，续接原会话后完成交付。本次 CAM 总输入少了 2.69%，按实测用量折算的费用高了 19.69%。

另一次[离线回放](eval/benchmarks/v20-general_CN.md)把单次请求限制在 3 MiB，启用 CAM 后跑完了 105 步，原生组在第 11 张截图处被拒。

[查看测试场景、用量和局限 →](eval/README_CN.md)

<a name="platforms"></a>

## 支持的平台

CAM 的自动选图已适配 **14 款客户端和框架**，其中 7 款已用真实客户端测试过原图取回功能。[桌面交接](#handoff)支持两组 Agent。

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

<p align="center"><b>对话变长后，你最希望 Agent 还能找回什么？</b><br>
  <a href="https://github.com/chipfighter/context-attachment-manager/discussions/34">参与讨论</a> · <a href="https://github.com/chipfighter/context-attachment-manager/issues/new/choose">报告问题</a>
</p>

<p align="center"><sub><a href="https://github.com/chipfighter/context-attachment-manager/blob/main/CHANGELOG.md">更新记录</a> · <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/CONTRIBUTING.md">参与开发</a> · <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/LICENSE">MIT 许可证</a></sub></p>
