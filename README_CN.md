<p align="center">
  <img src="plugin/assets/logo.png" width="96" height="96" alt="Context Attachment Manager 图标">
</p>

<h1 align="center">Context Attachment Manager</h1>

<p align="center"><b>旧图不用反复上传，长对话也能保持流畅。</b><br>在 Codex、Claude Code、Google Antigravity App 等平台，CAM 自动把旧图换成简短的编号。模型需要时按编号取回原图，对话压缩后也一样。在 Antigravity 里，Gemini 还能按需重读本地 MP4 和 MP3。</p>

<p align="center">
  <a href="https://github.com/chipfighter/context-attachment-manager/releases"><img src="https://img.shields.io/github/v/release/chipfighter/context-attachment-manager?include_prereleases" alt="版本"></a>
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey" alt="支持 Windows、macOS、Linux">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="MIT 许可证"></a>
</p>

<p align="center">
  <a href="README.md">English</a> · <b>简体中文</b> · <a href="README_TW.md">繁體中文</a> · <a href="README_JA.md">日本語</a> · <a href="README_KO.md">한국어</a> · <a href="README_VI.md">Tiếng Việt</a><br>
  <a href="README_ES.md">Español</a> · <a href="README_PT_BR.md">Português (Brasil)</a> · <a href="README_FR.md">Français</a> · <a href="README_DE.md">Deutsch</a> · <a href="README_IT.md">Italiano</a> · <a href="README_PL.md">Polski</a><br>
  <a href="README_RU.md">Русский</a> · <a href="README_TR.md">Türkçe</a> · <a href="README_AR.md">العربية</a> · <a href="README_HI.md">हिन्दी</a> · <a href="README_ID.md">Bahasa Indonesia</a> · <a href="README_TH.md">ไทย</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-zh-dark.gif">
    <img src="docs/images/hero-zh.gif" alt="循环动图，分三段。一：每条消息都把之前的图再发一遍，24 张关键帧越积越多，请求大小涨到 15.6 MB，变成红色。二：装上插件，之前的图收成一行行编号占位，比如“IMG-004 雨夜长街”，只有固定的设定图照常发送，请求降到 1.3 MB。三：模型按编号取回 IMG-007，原图加在本轮末尾，占位留在原处，前面的内容从缓存读取。" width="100%">
  </picture>
</p>

<table>
  <tr>
    <td align="center" width="33%"><h3>42.4 MB → 0.12 MB</h3>Codex 里九张关键帧的对话，<br>一次请求的大小</td>
    <td align="center" width="33%"><h3>20/20 对 8/20</h3>压缩之后再问图里的细节，<br>答对的题数（Sonnet 5.5）</td>
    <td align="center" width="33%"><h3>花费差不多</h3>最大一次请求<br>41,859 对 110,671 个 token</td>
  </tr>
</table>

## 三步用起来

**1. 安装。** 把这句话发给你的 Agent，它会认出自己的平台，自己装好：

```text
帮我安装 Context Attachment Manager 插件，按这里的说明来：https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md
```

装好后重启 Agent。Claude 桌面版需要新建一个 Code 会话。使用 **[Google Antigravity App](INSTALL.md#google-antigravity-app)** 时，先完全退出应用。macOS 用户打开 **Antigravity (CAM)**，Windows 和 Linux 用户按 CAM 给出的命令启动，照常用 Google 账号登录。

手动操作请看[安装、更新和卸载说明](INSTALL.md)（英文）。Codex 和 Claude Code 会在后台自动更新插件，下次启动时生效。

**2. 照常干活。** 插件默认开着。之前各轮的图换成一行占位，新图和你固定的参考图照常发送。占位大概长这样：

```text
[图片 IMG-004 已省略｜shot-1.png｜生成的图片｜第 2 轮｜505×505]
特征：场景:雨夜长街｜青禾｜中景，撑伞，灯笼
需要原图时调用 cam_view_image，传入“IMG-004”。
```

**3. 模型按编号取回。** 需要再看哪张，模型自己按编号把原图取回来，对话压缩之后也一样。原图和对话记录都不删，全部留在你的电脑上。

## 面板：按角色、场景翻图

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/panel-zh-dark.png">
    <img src="docs/images/panel-zh.png" alt="面板：左边按场景浏览，雨夜长街、月下栏杆、雾中庭院等六张场景卡片；右边点开角色青禾，设定图在前，下面是她在雨夜长街的镜头。底部显示这次请求 1.3 MB，全部发送要 15.6 MB，省 91%。" width="100%">
  </picture>
</p>

不打开面板也能用；想自己掌控时再打开：

- **按角色、场景浏览**：图按角色、场景、界面、文档分好类，一个名字一张卡片。点开角色，设定图在前，后面按场景排好她出镜的图。
- **凭印象找图**：搜“雨夜”或“脸最好”，按记得的画面和你说过的评价找回来。
- **固定参考图**：点开图片，勾上**每轮都发**。
- **自己选图**：关掉**自动选图**，决定下一条消息带哪些图。

**Codex**：在任务的侧边面板里打开**上下文素材**。**Claude 桌面版的 Code 标签页**：有了图，面板会自动打开；输入 `/cam` 可以再打开。

## 效果

- **Codex**：一段有九张关键帧的对话涨到 42.4 MB，重启或压缩之后发不出去；装上插件，同样的请求是 0.12 MB。
- **Claude Code（Sonnet 5.5）**：一段 16 轮的短片任务，图只在对话里，压缩之后再问这些图：装插件 20 题全对，不装插件对 8 题；最大一次请求是 41,859 个 token，不装是 110,671 个，花费差不多。
- 在 **Google Antigravity App** 的[真机测试](docs/v0.16/plan.md)中，Gemini 看完视频后，下一轮文字追问的请求从 8.39 MB 降到 72 KB。问到画面颜色时，Gemini 自己重读了视频，答对了颜色顺序。

结果和复现步骤见 [Codex 对比评测](eval/README_CN.md)、[Claude Code 压缩评测](eval/compaction/README_CN.md)和 [Claude Code 长任务评测](eval/long-task/README_CN.md)。

## 原理：尽量不打断缓存

模型服务会缓存对话的开头：一次请求的开头和上一次完全相同时，这部分从缓存读取，更快，也便宜得多。对话靠前的内容一变，从改动的地方往后都要重新处理。插件把改动放在尽量靠后的地方：

<p align="center">
  <img src="docs/images/cache-compare-zh.svg" alt="处理多图长对话的四种做法，各画成下一次请求。全部照发时缓存接得上，但每张图都要重发。压缩图片或丢掉早期历史，几乎整段对话都要重新处理。用本插件的占位符，只有上一轮剩下的部分重新处理。" width="100%">
</p>

- **占位符只写一次**：图片在它出现的下一轮换成占位符，之后每次请求里都是同样的文字。
- **取图不动前面的内容**：原图加在当前这一轮的末尾，占位符留在原处，之前各轮照常从缓存读取。
- **拿回来的是原图**：不是缩小的副本，也不是一段摘要。

<details>
<summary>取图的过程和代价</summary>

<p align="center">
  <img src="docs/images/cache-fetch-zh.svg" alt="模型取回 IMG-001 时，原图加在当前这一轮的末尾，第 1 轮里的占位符保持原样，之前各轮全部从缓存读取。下一轮，取回的副本换成一句说明，只有它后面的内容重新处理。" width="100%">
</p>

这不是没有代价：有图的一轮结束后，那一轮剩下的内容要重新处理一次，模型还要给每张新图写一行特征。在面板里改一张旧图的设置（取消、勾回、**每轮都发**），对话在那张图的位置变了，后面的内容也要重新处理一次。在 [Claude Code 长任务评测](eval/long-task/README_CN.md)里，装插件时 87% 的输入从缓存读取，不装是 91%。

Agent 自带的压缩、API 侧清理旧工具结果（例如 Anthropic 的 context editing），做法都是拿掉靠前的内容，后面的重新处理，也就是第一张图的第三行。

</details>

## 支持的平台

**[Google Antigravity App](INSTALL.md#google-antigravity-app) 在 Windows、macOS 和 Linux 上都支持自动选图和按需重读 MP4、MP3。** 用 Google 账号登录即可，无需 API Key。

CAM 在后台自动处理大请求。Gemini 用 `read_file` 读取的 MP4 和 MP3 会保留到本轮结束。后续追问时，CAM 省略重复上传的内容，Gemini 可以单独重读需要的文件。请把原文件保留在原路径。直接上传的音视频附件仍会照常发送。

Codex 和 Claude Code 已实测，桌面版还带面板。WorkBuddy、Gemini CLI、DeepSeek Harness 和 Hermes Agent 的自动选图也已实测跑通。其余平台按各自的代码和文档接入，尚未实测。欢迎[告诉我们用起来怎么样](https://github.com/chipfighter/context-attachment-manager/issues)。

| 平台 | 简介 | 接入情况 |
|---|---|---|
| [Codex](https://github.com/openai/codex) | OpenAI 的编程智能体，桌面版和命令行 | 自动选图＋面板，已实测 |
| [Claude Code](https://github.com/anthropics/claude-code) | Anthropic 的编程智能体，桌面版和命令行 | 自动选图＋面板（桌面版），已实测 |
| [WorkBuddy](https://www.workbuddy.cn) | 腾讯的桌面 AI 工作助手，内置 CodeBuddy | 自动选图，已实测 |
| [Google Antigravity App](https://antigravity.google/) | Google 桌面智能体，直接用 Google 账号登录 | [自动选图、按需重读 MP4 和 MP3](INSTALL.md#google-antigravity-app) |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli) | Google 开源的终端智能体 | 自动选图，已实测 |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | DeepSeek 的智能体框架，一切皆插件 | 自动选图（dsh 插件），已实测 |
| [Hermes Agent](https://github.com/NousResearch/hermes-agent) | Nous Research 开源的终端、桌面与网关智能体 | 自动选图（Hermes 插件），已实测 |
| [OpenCode](https://github.com/anomalyco/opencode) | 开源的终端编程智能体，能接任意模型服务 | 自动选图，未实测 |
| [pi](https://github.com/earendil-works/pi) | 极简、可扩展的终端编程智能体 | 自动选图（pi 扩展），未实测 |
| [Qwen Code](https://github.com/QwenLM/qwen-code) | 通义千问开源的终端智能体 | 自动选图，未实测 |
| [Cline](https://github.com/cline/cline) | 开源的编程智能体，VS Code、JetBrains 和终端都能用 | 自动选图，未实测 |
| [Kilo Code](https://github.com/Kilo-Org/kilocode) | 开源的编程智能体，VS Code、JetBrains 和终端都能用 | 自动选图，未实测 |
| [goose](https://github.com/aaif-goose/goose) | 开源的桌面和终端智能体，用 MCP 扩展 | 自动选图，未实测 |
| [Cherry Studio](https://github.com/CherryHQ/cherry-studio) | 开源的桌面 AI 聊天客户端，能接多家模型 | 自动选图，未实测 |

这些平台的安装步骤见 [INSTALL.md](INSTALL.md#other-agents)（英文）。想接入别的 Agent，见[接入说明](ADAPTERS.md)（英文）。

## 常见问题

### 为什么 AI 智能体的对话图一多就变慢，甚至报“请求过大（413）”？

Agent 每发一条消息，通常会把之前所有的图再发一遍，图一多，请求体积和 token 消耗都会暴涨，对话越来越慢，最后甚至触发请求大小上限（如 `413 Payload Too Large`）发不出去。在 Codex 里，一段有九张关键帧的对话涨到 42.4 MB，重启或压缩之后发不出去；装上 Context Attachment Manager，同样的请求是 0.12 MB。

### 怎么去掉上下文里的旧图，又不打断提示缓存（prompt cache）？

Context Attachment Manager 只在图片出现的下一轮把它换成固定的一行编号占位，之后不再变动；模型通过 `cam_view_image` 取回原图时，原图加在当前这一轮的末尾，之前各轮照常从提示缓存读取。有图的一轮结束后，只有那一轮剩下的内容要重新处理一次。在 Claude Code 长任务评测里，装插件时 87% 的输入从缓存读取，不装是 91%。

### 它和对话压缩、截断历史或压缩图片有什么不同？

对话压缩和截断早期历史会拿掉对话靠前的内容，缩放或压缩图片则会改动这些内容。两种做法都会打断提示缓存、让几乎整段对话重新处理，模型手里只剩摘要或低清副本。用 Context Attachment Manager，前面的对话照常命中缓存，只有上一轮剩下的部分重新处理，模型按编号取回的是完整原图。

### 对话压缩之后，模型还认得出之前的图吗？

认得出。每张图都有编号，比如 `IMG-001`，模型还给每张图记了一行特征（类别、名字、画面里的角色），这些写在占位里，压缩之后也还在。需要再看时，模型按编号取回原图。

### Codex 做长任务时，每一步都要把前面的图片重新传一遍吗？

用 ChatGPT 登录、开着**自动选图**时，Codex 主任务可以沿用官方的 WebSocket 连接。工具分次返回的图片按原尺寸发送，后续步骤可以只传新增结果。如果工具一次返回多张尺寸相同、内容不同的图片，为了让模型看清细节，Codex 会改用 HTTP 发送完整请求，之后可能再次上传旧图。

更新 CAM 后，如果旧任务一直走 HTTP，等正在运行的任务结束后，完全退出 Codex，再打开并继续原任务。这样 Codex 就有机会重新尝试 WebSocket 连接。

### 电脑操作（computer use）、浏览器操作（browser use）的大量截图也能管吗？

能。在 Codex 和 Claude Code 里，如果工具一次返回 18 张截图，模型第一次就能看到全部 18 张。随着任务推进，CAM 可以把较早的截图整批换成占位。需要再看哪一张，模型按编号取回原图即可。

### PDF 也能管吗？能减少 Claude Code 读 PDF 的 token 消耗吗？

Claude Code 里能。Claude Code 读进来的 PDF，默认每发一条消息都会把整个文件再发一遍，token 消耗涨得很快。开着**自动选图**时，之前各轮读过的 PDF 会换成一段简短的占位，带着 `PDF-001` 这样的编号，模型需要时按编号和页码只取回那几页。文字版和扫描件都行。Codex 不会把 PDF 文件本身发给模型，在那里转成图片的页面按普通图片管理。

### 我的图片会被删除，或者发到别的地方吗？

不会。插件在本机运行，原始图片和对话记录保持原样，请求仍发给 Agent 原本使用的服务。除了这些请求，它大约一天问一次 GitHub 有没有新版本，这个请求不带你的任何信息；面板里可以关掉自动更新。

### 支持哪些 AI 智能体？多个会话能共用一个本地引擎吗？收费吗？

Codex、Claude Code、Google Antigravity App、WorkBuddy、Gemini CLI、DeepSeek Harness 和 Hermes Agent 已实测。各平台的功能和其他接入方式见[支持的平台](#支持的平台)。走本地代理的平台共用一个本地引擎和 MCP 服务（`cam_view_image`），图片编号按会话隔离，多个会话同时跑也不会串图。DeepSeek Harness 和 Hermes Agent 直接作为原生进程内插件运行。项目开源，使用 MIT 许可证，不收费。

### 怎么安装？要用终端吗？

大多数 Agent 只要收到[上面的安装请求](#三步用起来)就能自己安装。Codex 也可以从插件页安装。[Google Antigravity App](INSTALL.md#google-antigravity-app) 初次配置需要终端。之后，macOS 用户在“应用程序”里打开 **Antigravity (CAM)** 即可。Windows 用户运行一条 PowerShell 命令就能启动，也可以选装快捷方式。Linux 用户在两个终端里分别运行提示的两条命令。

<p align="center"><sub><a href="CHANGELOG.md">更新记录</a> · <a href="CONTRIBUTING.md">参与开发</a> · <a href="LICENSE">MIT 许可证</a></sub></p>
