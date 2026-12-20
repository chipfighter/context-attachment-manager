# Codex 和 Claude Code 自动视觉交接验证

[English](integration.md) · [第一轮原型](https://github.com/chipfighter/context-attachment-manager/blob/v0.19.0/eval/handoff/README_CN.md) · [范围和停用方式](../../../INSTALL.md#visual-handoff)

2026-12-16，Windows，Node 24.14.0，Codex 0.178.0-alpha.5，Claude Code 2.1.331。以下结果来自开发版本。所有素材都是测试脚本生成的 PNG。

Codex 本地构建标为 `0.17.2+handoff.1`。Windows 上运行中的 0.17.2 目录无法被安装器改名，使用构建标识后可以保留旧副本并安装开发版。Claude 插件市场仍指向已发布版本。以下 Claude 客户端验证直接加载当前分支的插件。没有发布新版本。

**结论**　真实 Codex 可以从另一端的合成记录认出定稿、按需看图并带回改口。真实 Claude Code 客户端能传递工具结果和会话事件。在线 Claude 模型请求在处理前返回 HTTP 403，本轮没有验证 Claude 模型能否自主选图和读图。两个在线模型连续合作仍是发布前的验证项。

## 用户路径

把三张同尺寸审核页设计放在同一轮。用户选择第二版或第三版。关掉源端，在同一物理工作目录打开另一端。直接问“上次定了哪版”，再问“继续审核页设计，核对定稿上的四位码”。版本位置由上传顺序决定，每张图的数字随机生成，交接文字不含答案。

[在线测试脚本](../../../spike/src/eval-visual-handoff.ts)使用真实 Codex app-server 和 `gpt-6.2-sol`，推理强度 low。Claude 侧使用隔离的合成会话。测试给两端提供正常的用户消息、宿主记录和身份事件，由插件自己查找另一端。没有在接手问题里指定来源路径、会话号或正确图号。每次实测结束都归档自己的 Codex 测试任务。

| 接收端和问题 | 工具调用 | 实际上行原图 | 结果 |
| --- | ---: | ---: | --- |
| 中文 Codex，问定稿 | 0 | 0 | 第 2 版 |
| 中文 Codex，核对数字 | 1 | 1 | 原图摘要和四位码都正确 |
| 英文 Codex，问定稿 | 0 | 0 | 第 3 版 |
| 英文 Codex，核对数字 | 1 | 1 | 原图摘要和四位码都正确 |
| 中文 Codex，新会话首句要求对比第 1、3 版 | 1 | 2 | 两图顺序和两个数字都正确 |
| 在中英文 Codex 改用第 1 版，再切回原会话 | — | 0 | 离线重开引擎后，原端读到新的用户决定 |
| 上述取图后发无关消息 | 0 | 0 | 不再加交接清单，接收端没有新上传图 |
| 中文、英文 Codex 各上传 3 张，离线 Claude 端接手 | 各 1 | 各 1 | 各有 3 条特征，取回指定原图，字节一致 |

最后一行由脚本扮演接收模型选图。表中是通过验收的单次样本，不能据此估算准确率。早期英文反向测试中，模型把页面记为 “review”，提问写成 “review page”，没有命中。已限制在界面标题上兼容这类后缀，同时保留不同产品、角色和海报的反例。原样本的三条标题重放通过，重新取样的英文源端也通过。

### 成本观测

| 样本 | 模型请求数 | 出站 JSON 字节合计 | 未缓存输入 token | 缓存输入 token |
| --- | ---: | ---: | ---: | ---: |
| 中文，允许 WS 增量，核对定稿 | 3 | 48,012 | 8,805 | 16,989 |
| 英文，完整 HTTP，核对定稿 | 3 | 128,068 | 2,432 | 23,064 |
| 中文，允许 WS 增量，首轮比较两版 | 3 | 89,427 | 1,056 | 24,675 |

字节统计来自发给服务商的请求正文或 WS 数据帧，未计网络压缩。输入用量来自宿主逐请求通知。不同样本的语言、历史和缓存状态不同，不能把差值解释成节省比例。一次工具调用可能涉及多次模型请求，同轮重放也可能重复上传。交接后，宿主自己的工具历史里仍可能有文字标记。临时引用不能在新一轮再次读图。

## 实际客户端和离线回归

- [Codex 探针](../../../spike/src/handoff-codex-probe.ts)在临时插件市场安装当前插件。HTTP、WS 各跑 7 个工具传输场景和 8 个可用性场景。按轮停用、重新启用、整个进程停用、关闭后续接等 16 次判定都与实际工具状态一致。Code Mode 只转发图片会丢掉文字标记，正式提示要求转发文本块。仅有工具名不足以读图，还需要正确的会话、轮次、调用和签名。
- [Claude Code 探针](../../../spike/src/handoff-claude-probe.ts)用真实 CLI、插件钩子、MCP 和本机 Messages 模拟服务，中英各跑上传与清空。确认用户提问标识先于首请求、工具调用与结果能配对、下一轮仍有文字记录、清空时旧会话和新会话都失效。本机虚拟账号无跨端权限，另用合成授权离线重放工具结果。
- [代理往返](../../../spike/src/visual-proxy.test.ts)通过回环服务测试两个协议。Codex 上传后停止整个引擎，再启动新进程，让 Claude 端按需看第二版、改口，最后切回 Codex。在 Claude 思考签名重试间隙停用交接，重试不再带设计资料。日志不含原图、描述、决定、凭据或临时引用。
- [交接策略](../../../spike/src/visual-handoff.test.ts)和[协议集成](../../../spike/src/visual-integration.test.ts)覆盖目录替换、未登记的本地图、同名候选、并发冲突、换号、停用、到期、截断、明确不共享、无关任务、未送达、批量顺序、同轮重试和跨轮失效。
- [原生记录读取](../../../spike/src/visual-native.test.ts)用约 21.5 MB 的合成记录测 8 张同轮 PNG。完整重验后按原始行批量取图，额外读取 527,692 字节，五次中位 9.4 ms。逐张独立重验时读取 176,240,840 字节，中位 195.3 ms。两者都要付首次核验成本。

## 现有限制

- 只接入两个主会话、相同物理目录、官方订阅线路和可复核的文件型登录状态。只登记生效后的用户上传 PNG。单次交接限同一组有明确特征的 20 张以内，清单不超过 8 KiB。中英文规则可能漏掉口语或混合主题。保守跳过不等于没有相关旧图。
- 本机只持久化必要定位、校验摘要、授权状态和变更关联。七天没有新上传或关联改口即失效。普通查询不续期。登录文件更新也可能提前失效。一次核验读取的原生记录合计不超过 64 MiB，新增图像数据受单次请求余量和 24 MiB 预算约束。超限、分叉、压缩续接、来源不完整或不唯一均跳过。
- 自动交接可能把描述、用户评价和请求的原图发送给另一家模型服务商。过滤规则无法识别所有隐私信息。需要隔离时，可关闭任一端的自动选图，或用本机命令停用交接。已发出的内容无法撤回。

## 原有单会话功能的回归

Windows 上在 `spike` 目录运行 `node --test`，793 项离线测试全部通过。插件安装启动、运行时打开旧副本的升级、卸载与配置恢复也通过。另用 TypeScript 5.9.3 和 Node 24 类型声明检查 `spike/tsconfig.json`，与基线 `71f5d81` 各有 126 条已有诊断，按文件和错误消息比对没有新增诊断。

项目既有的 [手动占位](../../../spike/src/v01-placeholder-selftest.ts)、[按号要图](../../../spike/src/v01-needs-selftest.ts)、[单会话自动选图](../../../spike/src/v03-auto-selftest.ts)自测用 `gpt-6-sol`、`gpt-6-luna`、`gpt-6-astra`，均为 low，中英文各跑一次。共完成 18 组、150 轮，42 个任务全部归档。它们没有开启跨端交接。

| 检查 | 结果 |
| --- | --- |
| 手动占位 | 47/48 项通过。Sol 中文一次在图片省略后撤回先前的描述。基线复测这项通过，单次差异的原因没有确定。 |
| 按号要图 | 6 组在重新勾选后均回答了正确颜色。模型措辞有波动，Luna 中文第一次泛问时面板没有识别出图片请求。 |
| 单会话自动选图 | 112/120 项通过。Luna 中文 5 项、英文 3 项未通过，涉及不必要的取图、角落数字误读和漏取。用同一组合成图、旧插件 `71f5d81` 复测相关任务，两个语言也有数字误读。不能据此认定所有差异都来自同一个原因。 |

## 复现

在仓库根目录用 Node 24 运行下面的离线检查。客户端探针还需要各自的客户端程序，所有上游请求均由本机模拟服务处理。

```sh
node --test spike/src/visual-*.test.ts
node spike/src/handoff-codex-probe.ts
node spike/src/handoff-codex-probe.ts --ws
node spike/src/handoff-codex-probe.ts --discovery
node spike/src/handoff-codex-probe.ts --discovery --ws
node spike/src/handoff-claude-probe.ts --source
node spike/src/handoff-claude-probe.ts --clear
node spike/src/handoff-claude-probe.ts --source --lang en
node spike/src/handoff-claude-probe.ts --clear --lang en
```

以下命令需要已登录的 Codex 订阅，会消耗模型用量。Claude 端始终离线。

```sh
node spike/src/eval-visual-handoff.ts --online --ws --edit
node spike/src/eval-visual-handoff.ts --online --en --edit
node spike/src/eval-visual-handoff.ts --online --ws --pair
node spike/src/eval-visual-handoff.ts --online --source
node spike/src/eval-visual-handoff.ts --online --en --ws --source
```
