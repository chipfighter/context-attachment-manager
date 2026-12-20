# Codex 和 Antigravity App 双向交接实测

[English](antigravity.md) · [接入、隐私和关闭方式](../../../INSTALL.md#visual-handoff) · [Claude Code 的验证进度](integration_CN.md)

2026-12-16，在 Windows 上用两个真实模型各做了一次完整往返。Codex 为 `0.178.0-alpha.5`，使用 `gpt-6.2-sol`、low。Antigravity App 为 `2.41.1`，其内置会话接口选择 Flash，实际返回 `gemini-4-hydrogen-tiered-high`。CAM 为本地开发版，使用 Node 24.14.0。

## 做了什么

每次在空项目里放三版合成审核页，每版都有独立随机四位码。用户先选一版，再切换到另一个客户端的新会话询问上次选了哪版、定稿上的四位码、第一和第三版各自的四位码。随后用户改用第一版，再回到最初的客户端开一个全新会话，只问定稿上的四位码。

接收端的问题没有给出正确版本、答案、文件位置、会话 ID 或工具参数。测试检查发往模型的实际请求，核对原图 Base64 内容的 SHA-256、图片顺序和回复。交接文字里出现四位码、发送未知图片或调用无关工具都会使测试失败。Codex 端使用只读环境，App 端使用独立测试配置。两端都限制了无关操作。

| 步骤 | Codex 起稿，Gemini 接手（中文） | Gemini 起稿，Codex 接手（英文） |
| --- | --- | --- |
| 只问决定 | 第二版，0 张 | 第三版，0 张 |
| 核对定稿 | 取第二版 1 张，数字正确 | 取第三版 1 张，数字正确 |
| 跨版本对比 | 1 次取图调用拿到第一、第三版，顺序和数字正确 | 同左 |
| 改用第一版 | 0 张 | 0 张 |
| 回到起稿端的新会话 | Codex 只取第一版，数字正确 | Gemini 只取第一版，数字正确 |
| 无关问题 | 无新增交接文字，0 张 | 无新增交接文字，0 张 |

表中计数是每个问题实际发给模型的原图张次。一次取图调用可以包含两张图。模型请求数另算，例如 Codex 第一次核对定稿时有 3 次模型请求，其中只有一次携带原图。

另跑了一轮中文的 Gemini 起稿测试。Codex 只取第二版并读对四位码。用户改选第一版后，新的 Gemini 会话只取第一版，也读对了。这个补测跳过了两图对比。结束时确认本轮测试进程全部退出，原有 App 窗口仍在运行。

## 适用范围

- 两端共用同一个 CAM 引擎和数据目录。只处理同一物理目录、身份和当前轮次可核验的主会话。App 需要个人 Google 登录及单目录项目。引擎重启后，须通过 CAM 重新打开 App 完成身份核验。
- Codex 起稿用原生图片输入。App 起稿时用户在同一条消息中写明页面和三个项目 PNG，每行一条路径，Gemini 逐张读取。确认完成后，测试脚本把这三份合成文件移出项目。CAM 只从 App 自己的会话记录取原始图片，不打开模型传入的路径。偶然读到的文件或浏览器截图不参与交接。
- App 这次分三次读取文件，起稿阶段的四次请求各带 0、1、2、3 张图，累计 6 张次。还存在同轮重复上传。这里没有测成本或缓存命中率。
- 实测使用 App 自带的 `agentapi`，未验证桌面聊天框拖图、普通窗口的所有消息形式、其他操作系统或线上 Claude 模型。结果说明这两条路径可以走通，不代表所有任务的成功率。
- 开发期间有试跑被测试保护拦下。Gemini 在收到图片后尝试列出目录，测试没有转发命令结果。随后补充了图片位置说明及只读测试约束。另一次安全检查拒绝了含命令措辞的测试文案，保留了检查并调整测试措辞。上表为最后两次完整运行。

## 复现

使用已登录的 Windows 版 Codex 和 Antigravity App。以下命令会消耗现有模型套餐用量。测试在被 Git 忽略的 `local/ag-live-handoff/` 中创建独立 App 配置、合成素材和审计结果。结束时归档本次 Codex 任务并退出本次启动的 App 和引擎。

```sh
node spike/src/eval-antigravity-handoff.ts --online
node spike/src/eval-antigravity-handoff.ts --online --app-source --en
node spike/src/eval-antigravity-handoff.ts --online --app-source --short
```

[运行脚本](../../../spike/src/eval-antigravity-handoff.ts) · [App 会话驱动](../../../spike/src/eval-ag-sidecar.ts) · [出站核对](../../../spike/src/eval-ag-audit.ts)
