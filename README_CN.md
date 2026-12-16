<h1 align="center"><img src="plugin/assets/logo.png" width="36" height="36" align="absmiddle" alt=""> Context Attachment Manager</h1>

<p align="center"><b>旧图不用反复传，想看哪张就让 Agent 打开哪张。</b></p>

**CAM** 在本机运行，支持 Codex、Claude Code 和 Google Antigravity App 等。你追问时，它会自动用编号代替旧截图和生成图。在 Codex 和 Claude Code 里，对话压缩后也能取回原图。

<p align="center"><b><a href="#install">安装</a></b> · <a href="#platforms">平台</a> · <a href="#examples">用法</a> · <a href="#developers">开发者</a></p>

<p align="center">
  <a href="README.md">English</a> &nbsp; <b>简体中文</b> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_TW.md">繁體中文</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_JA.md">日本語</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_KO.md">한국어</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_VI.md">Tiếng&nbsp;Việt</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_ES.md">Español</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_PT_BR.md">Português&nbsp;(Brasil)</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_FR.md">Français</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_DE.md">Deutsch</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_IT.md">Italiano</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_PL.md">Polski</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_RU.md">Русский</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_TR.md">Türkçe</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_AR.md">العربية</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_HI.md">हिन्दी</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_ID.md">Bahasa&nbsp;Indonesia</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_TH.md">ไทย</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/cam-zh-dark.gif">
    <img src="docs/images/cam-zh-light.gif" width="100%" alt="改按钮文案时，CAM 把六张截图换成编号，请求正文从 3.09 MB 降至 10.3 KB。随后 Codex 取回第一张手机截图，把收藏按钮移回商品图右上角，保留新版布局和文案。">
  </picture>
</p>

<p align="center"><sub>改按钮文案时，六张旧截图一张也没重传。要把收藏按钮放回原位，Codex 只取回了第一张手机截图。</sub></p>

<a name="install"></a>

## 快速安装

<a name="privacy"></a>

**安装前须知**　CAM 的本机代理能读取请求正文和认证头。请求仍发往原来的服务商或网关，模型照常计费。通过 GitHub 安装的 Codex 和 Claude Code 插件[默认自动更新，可关闭](https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md#update)。

**用 Codex 搭配 Antigravity App（Gemini）或 Claude Code？** 这版开发代码支持在同一目录接着做设计。相关描述、用户取舍和按需取回的原图可能自动发给另一家模型服务商。[了解接入方式、范围和关闭方法](INSTALL.md#visual-handoff)

[安全说明](https://github.com/chipfighter/context-attachment-manager/blob/main/SECURITY.md) · [本地数据](https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md#your-data) · [卸载](https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md#uninstall)

**Codex 或 Claude Code**　[手动安装](https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md)，或把下面这句话发给 Agent。

```text
帮我按这份说明安装 Context Attachment Manager 插件
https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md
```

**Google Antigravity App**　按[专用说明](https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md#google-antigravity-app)安装，用 CAM 启动器打开应用。原图标仍直连 Google。

<a name="platforms"></a>

<details>
<summary><b>平台与配置</b> · Codex、Claude Code、Antigravity App 和其他 Agent</summary>

CAM 免费开源，支持 Windows、macOS 和 Linux。新会话默认开启“自动选图”。Agent 可以用 `cam_view_image` 按编号取图。

- [Codex](https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md#codex)　安装时 CAM 先备份 `~/.codex/config.toml`，再写入本机代理配置，必要时更新 `~/.codex/.env` 的 `NO_PROXY`。从插件页安装时先[启用 CAM](https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md#without-a-terminal)，再重启。卸载前先停用。
- [Claude Code](https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md#claude-desktop) 只为当前进程设置代理，可按页取回 PDF。安装后重启命令行客户端，或在 Claude 桌面版的 Code 标签页新建会话。Bedrock、Vertex AI 和 Foundry 不走 CAM。
- [Google Antigravity App](https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md#google-antigravity-app) 注册 MCP 工具，使用 CAM 入口才能代理请求。需要 Node.js 24 或更高版本。支持按需重读符合条件的本地音视频。
- [其他 Agent 和登录要求](https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md#other-agents)　WorkBuddy、Gemini CLI（API Key 登录）、DeepSeek Harness 和 Hermes Agent 已用真实客户端和模拟模型回复验证。OpenCode、pi、Qwen Code、Cline、Kilo Code、goose 和 Cherry Studio 待实测。这些平台没有素材面板。

</details>

<a name="examples"></a>

## 三个使用场景

**检查网页**　让 Agent 连续检查多个页面，再问“重新打开第一次报错的截图，看看当时选了哪个选项？”不用记图片编号。

**连续改图**　固定角色设定图，让 Agent 每一轮都能看到它。想找回之前喜欢的版本，可以在面板里搜“光线最好”这样的评价。

<details>
<summary>怎样固定一张参考图？</summary>

在 Codex 桌面版打开“上下文素材”，或在 Claude 桌面版的 Code 标签页输入 `/cam`。点开参考图，选中“每轮都发”，Agent 每一轮都能看到这张图。

[查看固定参考图的例子](docs/images/hero-zh.gif)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/panel-zh-dark.png">
    <img src="docs/images/panel-zh.png" alt="素材面板示例。按场景浏览，点开角色青禾查看设定图和她出镜的画面。底部显示预计请求大小。" width="100%">
  </picture>
</p>

</details>

**回看录屏**　在 Antigravity App 里，Gemini 用 `read_file` 读完符合条件的本地 MP4 或 MP3 后，CAM 可省去后续请求里的重复上传。文件留在原路径就能重读。直接上传的音视频不受影响。

<details>
<summary>常见问题 · 压缩后取图、请求过大、费用和自动更新</summary>

**怎么确认 Agent 看了原图？** 展开桌面面板的请求卡片，在“最近一轮模型取回”下查看图片编号。

**压缩后取回的是哪张图？** Codex 和 Claude Code 依赖本地历史，取回最初进入对话的那份图。CAM 不改原始对话和素材。

**还会重复上传或报 413 吗？** 会。新图和固定图仍可能[超出请求限制](https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md#long-screenshot-sessions)。Codex 重连或一次收到多张尺寸相同、内容不同的图片时，可能[重发历史](https://github.com/chipfighter/context-attachment-manager/blob/main/eval/issue33/production_CN.md)。CAM 无法恢复应用已打不开的对话。

**需要额外的模型吗？** 不需要。Codex 和 Claude Code 的当前模型会在回复中写图片描述，消耗输出 token。桌面版通常隐藏这些记录，要求严格 JSON 或纯代码时请检查原始输出。取图和缓存未命中也可能增加费用。Antigravity 用编号，不写这些描述。

**如何关闭自动更新？** GitHub 安装的 Codex 和 Claude Code 插件约每天检查一次。在桌面面板的请求卡片中选**关闭自动更新**，或设置 `CAM_AUTO_UPDATE=0`。

</details>

<a name="developers"></a>

## 为什么取回原图时要保留旧编号？

缩小截图可能让报错代码变得模糊，摘要也可能漏掉这行字。CAM 在后续请求里用固定编号代替旧图。Agent 需要核对细节时，调用 `cam_view_image` 从本机取回原图，追加到**当前轮次的末尾**，旧编号留在原处。

这样做是为了尽量复用**提示缓存**。越早改动对话内容，后面可能要重新处理的部分就越多。下图比较重发完整对话时的四种做法，蓝色表示模型服务可以复用的前缀。

![全部照发会重复上传原图。重新压缩旧图或删减早期历史会改变对话开头。图中的 CAM 保持早期编号不变，只替换上一轮的图片。](docs/images/cache-compare-zh.svg)

[平台适配器](https://github.com/chipfighter/context-attachment-manager/tree/main/plugin/src/adapters)识别会话，[协议适配器](https://github.com/chipfighter/context-attachment-manager/tree/main/plugin/src/adapters/protocols)定位请求中的图片，[共享核心](https://github.com/chipfighter/context-attachment-manager/blob/main/plugin/src/core/session.ts)决定哪些保留原图、哪些换成编号。

<details>
<summary>Agent 取回 IMG-001 后，请求会怎么变？</summary>

![工具在当前轮返回 IMG-001 原图，第一轮的编号保持原样。下一轮，取回的副本换成一句说明。](docs/images/cache-fetch-zh.svg)

Codex 还可以通过 WebSocket 只发送新增内容，减少上传量。模型服务能否复用缓存需要另外验证。[查看缓存实测](https://github.com/chipfighter/context-attachment-manager/blob/main/eval/long-task/README_CN.md)。

</details>

[为自己的 Agent 编写和测试适配器](https://github.com/chipfighter/context-attachment-manager/blob/main/ADAPTERS.md)

<a name="results"></a>

## 三项实测

- [Codex](https://github.com/chipfighter/context-attachment-manager/blob/main/eval/README_CN.md#请求发不发得出去)　九张图的对话压缩后首次追问，未装 CAM 时 42.4 MB 发送失败，装了 CAM 后 0.12 MB 发送成功。
- [Claude Code](https://github.com/chipfighter/context-attachment-manager/blob/main/eval/compaction/README_CN.md)　压缩后，用仅存于对话的图片出十道题，各问两遍。答对次数为 **20/20**（装 CAM）和 **8/20**（未装）。
- [Antigravity App](https://github.com/chipfighter/context-attachment-manager/blob/main/docs/v0.16/plan.md#v0161-大请求)　Gemini 看完本地 MP4 后，同一次文字追问的请求正文从 **8.39 MB** 降至 **72 KB**。

三项测试独立进行。请求变小不代表 token 用量或费用会同比下降。

<p align="center"><b>你上次让 Agent 回看的是哪张截图？</b><br>
  <a href="https://github.com/chipfighter/context-attachment-manager/discussions/34">参与讨论</a> · <a href="https://github.com/chipfighter/context-attachment-manager/issues/new/choose">报告问题</a>
</p>

<p align="center"><sub><a href="https://github.com/chipfighter/context-attachment-manager/blob/main/CHANGELOG.md">更新记录</a> · <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/CONTRIBUTING.md">参与开发</a> · <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/LICENSE">MIT 许可证</a></sub></p>
