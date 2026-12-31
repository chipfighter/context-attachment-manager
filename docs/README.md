# 项目维护

## 先判断要查哪件事

| 问题 | 查哪里 |
| --- | --- |
| 产品应当怎样表现，什么不能改坏 | [规格](spec.md)定义现行范围、约束和验收。涉及取图、交接或配置时先核对权限边界。 |
| 工作树实际上怎样运行 | [设计](design.md)按任务列实现与测试。结合 `git status -sb`、`git diff`、`git diff --cached` 和相关源码核对，留意未跟踪文件。 |
| 某版本是否已经发布这项能力 | 对照[发布记录](../CHANGELOG.md)和对应标签的源码。工作树的 [Codex 清单](../plugin/.codex-plugin/plugin.json)和 [Claude 清单](../.claude-plugin/plugin.json)给出插件版本，[SDK](../sdk/package.json)单独编号。清单版本相同，提交内容也可能不同。 |
| 如何安装，哪些接入实测过 | [安装与恢复](../INSTALL.md)、[适配器](../ADAPTERS.md)、[SDK](../sdk/README.md)。[评测索引](../eval/README_CN.md)记录真实长会话对照与跨版本测绘（早期合成数据报告归档于 `v0.24.0` 标签）。 |
| 为什么当初这样做 | 追溯时查[历史索引](history/README.md)。旧记录中的决定、待办、版本号和测试结果只对应当时的任务。 |

例如，核对某次发布之后新增了什么，可把下面的标签换成实际目标。先确认标签在本地存在，比较提交后再看未提交改动。

```sh
git log --oneline v0.20.1..HEAD
git diff v0.20.1 -- plugin/src sdk/src
```

<a id="plans"></a>
## 方案状态

### 当前工作树

| 场景 | 当前默认行为 | 验证范围与待办 |
| --- | --- | --- |
| [同端改稿续接](projects_CN.md#review) | 自动选图和交接开启时，同一账号、客户端和项目目录可在新会话中接续选稿与反馈，无需建库。 | [开关与保留期限](projects_CN.md#privacy)及[跨会话回归](../spike/src/review-continuation.test.ts)。 |
| [本机项目库](projects_CN.md#access) | 默认关闭。四种客户端可按授权核对文件版本和决定。[共享选稿和反馈](projects_CN.md#share-review)需另行授权。 | [技术设计](design.md#project-catalog)、[文件和决定验证记录](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/handoff/projects_CN.md)及[选稿共享回归](../spike/src/review-exchange.test.ts)。 |
| 同轮重复读取 | [触发条件与适用范围](spec.md#read-loops)按工具和宿主区分。Codex 可返回重复状态，Claude Code 和兼容的 Chat 代理可在发送前折叠副本。 | [实现与离线回归](design.md#read-loops)核对调用和实际结果。模型是否继续调用由宿主和模型决定。 |
| Codex 对话内的音频 | 主任务开启自动选择且可用 `cam_read_audio` 时，可从原始记录回听，无需项目授权。 | [同轮与压缩后回听](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/retrieval/native-audio_CN.md)已核对原声字节。宿主未记录的音频无法恢复。 |
| Codex 项目 WAV | 默认关闭。授权后，官方 Astra 主任务可在自动模式下用 [`cam_listen`](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/retrieval/codex-c3_CN.md) 试听。完整 HTTP 请求按组换批，满 10 组后保留最近 2 组，另保护有效对比组。 | [C4](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/retrieval/codex-c4_CN.md) 修正交付标记后待复测模型总结和缓存。[C5 的 WS 音频增量](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/retrieval/codex-c5_CN.md)仅做过离线验证，默认关闭。 |
| Codex 项目 MP4 | 需单独授权，可在面板保存版本、回看与比较。向模型发送受控视频片段默认关闭。 | [C6](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/retrieval/codex-c6_CN.md) 已离线核对画面和原声，待验证线上模型的音画同步判断。 |
| Antigravity App | 同轮保留完整音视频。下一问可省略符合重读条件的 `read_file` 整段 MP3、MP4，发现同名换版或重读失败时保留原件。 | [A1](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/retrieval/antigravity-a1_CN.md) 已做离线回放，待在当前 App 验证工具调用和实际用量。 |

[v0.21 阶段方案](history/v0.21/plan.md)已归档。[后续设想](history/v0.21/tasks.md)中的跨端共享决定（X1）和按需核对音视频（X2）现在通过独立项目授权提供。原图片交接权限仍不覆盖音视频。Antigravity 原生历史的旧版与区间回读（A2）仍未实现。更早的方案见[历史索引](history/README.md)。

## 修改文档

行为变化时，同步更新受影响的规格、设计与测试。依据现行规格和已接受的变更判断需求，用代码与可重复的测试判断实现。两者冲突时说明具体差异和未验证部分，不把缺陷写成正式要求，也不把拟议能力写成已交付。

- **现行行为**写进 [spec.md](spec.md)，按场景写可观察的结果、例外和验收。**实现和排障**写进 [design.md](design.md)，链接到实现与回归测试。原地替换过期段落，版本沿革留给发布记录。
- **待做变更**按需放在 `docs/v<版本>/`。方案写范围、理由和评审状态，任务写依赖与进度，验收写条件和证据。在[方案状态](#plans)链接仍在推进或待决的方案。小修不用新建三份文件。
- **完成或搁置**时，只把已确认并实现的内容合入现行文档。将旧方案移入 `docs/history/`，标出适用范围，更新历史索引、引用和本节。验证方法与结果分别归入[测试指南](../spike/README.md)和 [eval](../eval/README_CN.md)。
- **入口只做导航**。Codex 和 Claude 共用 [AGENTS.md](../AGENTS.md)。不要在入口重复版本列表、脚本清单或临时交接。文件搬移后从仓库根运行 `node --test spike/src/docs.test.ts` 检查本地链接。

## 开发与交付

- 插件使用 TypeScript 和 Node.js 24+。[离线测试](../spike/README.md)直接读取工作树，无需安装插件。原始数据只读，只提交合成样例。[安装脚本](../scripts/)中的 `*.ps1` 只写 ASCII，兼容 Windows PowerShell 5.1 下载后的解码。
- **验证已安装的 Codex 插件**时，Codex 读取缓存副本。改动运行代码后，按[源码开发说明](../CONTRIBUTING.md#develop)重新安装并重启，检查加载的版本与路径。
- **预览面板**可用 `node spike/scripts/panel-dev.ts` 查看合成数据。相关界面截图可以帮助复核。文字和模型行为验证见[测试指南](../spike/README.md)。
- 面向用户的 README、INSTALL、CONTRIBUTING、仓库简介、CHANGELOG、评测英文版以英文为主。中文版见 [README_CN](../README_CN.md) 和[评测中文入口](../eval/README_CN.md)。维护指引、规格、方案和开发记录使用中文。README 底部只用几句话介绍评测并给链接，详细数据写给工程师。
- [CHANGELOG](../CHANGELOG.md) 每版也是 Release 说明。先用一句话说这一版带来的变化，再分新功能、修复、更新后要做的、怎么测的。机制、token 数、版本细节放入末尾折叠的 `<details>`。仓库简介草稿见 [github-about.md](github-about.md)。
- 发布前先等 `main` 的三平台 CI 通过，再给同一提交打版本标签。[Release 工作流](../.github/workflows/release.yml)逐项核对该提交的测试记录，缺项时会对标签提交重跑三平台测试。推送标签只会为缺失的版本创建草稿，确认说明和附件后再手动发布。
- 已发布版本可以在 `main` 上只读复验，例如 `gh workflow run release.yml --ref main -f tag=v0.22.4`。它从标签提交读取版本配置和更新日志，并逐字节核对四个安装、卸载脚本。版本缺失、仍是草稿或文件不符时复验失败，不改动已有发布。

## 提交贡献

向 `main` 提交 PR。贡献说明与审核要求见 [CONTRIBUTING.md](../CONTRIBUTING.md#pull-requests)，自动检查见 [Windows、macOS、Linux CI](../.github/workflows/ci.yml)。
