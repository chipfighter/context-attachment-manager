<h1 align="center"><img src="plugin/assets/logo.png" width="36" height="36" align="absmiddle" alt=""> Context Attachment Manager (CAM)</h1>

<p align="center"><b>聊了几十轮，Agent 还能找回你说的那张原图。</b></p>

**CAM** 帮 AI Agent 连续处理长任务，减少重复发送截图、视频关键帧和设计稿。即使对话已经压缩，Codex 和 Claude Code 也能找回原图。Codex 还可以按行查回早先的工具日志。[换个 Agent](#handoff)，还能接着用你选好的那一版。

<p align="center"><b><a href="#install">安装插件</a></b> · <a href="#platforms">14 个平台</a> · <a href="#sdk">接入 SDK</a> · <a href="#developers">架构图</a> · <a href="#handoff">交接演示</a> · <a href="#use-cases">适用场景</a> · <a href="#results">实测</a></p>

<p align="center">
  <a href="README.md">English</a> &nbsp; <b>简体中文</b> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_TW.md">繁體中文</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_JA.md">日本語</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_KO.md">한국어</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_VI.md">Tiếng&nbsp;Việt</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_ES.md">Español</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_PT_BR.md">Português&nbsp;(Brasil)</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_FR.md">Français</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_DE.md">Deutsch</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_IT.md">Italiano</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_PL.md">Polski</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_RU.md">Русский</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_TR.md">Türkçe</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_AR.md">العربية</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_HI.md">हिन्दी</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_ID.md">Bahasa&nbsp;Indonesia</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_TH.md">ไทย</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/cam-zh-dark.gif">
    <img src="docs/images/cam-zh-light.gif" width="100%" alt="改按钮文案时，CAM 把六张截图换成编号，请求正文从 3.09 MB 降至 10.3 KB。随后 Codex 取回第一张手机截图，把收藏按钮移回商品图右上角，保留新版布局和文案。">
  </picture>
</p>

<p align="center"><sub>「保留新版布局，把收藏按钮放回第一版的位置。」六张旧截图，Codex 只取回了第一张。</sub></p>

<a name="developers"></a>

## 上下文压缩后，CAM 怎么找回之前的截图？

CAM 在本机给图片建索引，用简短编号替代旧图。上下文压缩后，Codex 和 Claude Code 仍能根据索引，从本地对话记录中一次取回一张或多张原图。你只管描述画面，不用记编号。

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

**桌面交接预览版**　支持 Codex ↔ Gemini（Antigravity App） 和 Codex ↔ Claude Code 两组独立交接。需共用项目目录和本机 CAM 引擎，并开启自动选图。每组最多 20 张 PNG。[条件与关闭方法](INSTALL.md#visual-handoff)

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

<a name="controls"></a>

<details>
<summary>面板、手动选图和音视频</summary>

- Codex 可按编号[回听对话中的音频](INSTALL.md#conversation-audio)，压缩后仍可取回。项目中的 WAV 和 MP4 文件需分别授权。
- 在 Codex 桌面版打开「上下文素材」，或在 Claude 桌面版的 Code 标签页输入 `/cam`。固定参考图可让 Agent 每轮都看到它。
- 在 Antigravity App，Gemini 通过 `read_file` 完整读取符合条件的本地 MP4 或 MP3 后，可以按需重读。直接上传不受影响。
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

**CAM SDK · 预览版**　分镜 Agent 记录你选定的角色设定图和视频关键帧，同一任务里的审片 Agent 就能一次取回这两张原图。SDK 在进程内运行，宿主负责授权、保留历史和安排交接。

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

**CAM 是 AI Agent 的多模态上下文基础设施。** Agent 调用模型和工具生成、分析和修改内容，CAM 管理每轮要带上哪些素材。

1. **自动化短剧与视频制作**　让 Agent 调用生图模型画分镜，再用视频模型生成镜头。抽帧检查时，如果发现第 8 镜里主角的红围巾变蓝了，Agent 就能通过 CAM 一次取回角色设定图和第 7 镜尾帧，核对后只重做第 8 镜。
2. **Computer Use 连续截图**　结算流程测了几十步才报错，Codex 可以一次取回报错前后的两张原图。如果 CAM 把测试日志缩成了摘录，Codex 还能[按行查回原文](INSTALL.md#long-screenshot-sessions)，不用重跑测试。
3. **音视频审片与配音复核**　[Antigravity App 里的 Gemini](INSTALL.md#google-antigravity-app) 用 `read_file` 读完本地 MP4 或 MP3 后，CAM 可以在后续文字修改中省去重复上传。核对台词或画面时，Gemini 再按原路径重读文件。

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
