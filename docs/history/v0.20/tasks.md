# CAM v0.20.0 开发任务与技术设计

[产品方案](plan.md) · [验收与测试预算](acceptance.md) · [维护指南](../../README.md)

**版本验收**　2026-12-21，算法冻结于整体验收构建 `1343c5a484b3`。[十轮真机对照](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/retrieval/v20-pilot_CN.md)完成。已验证自主回读与最终交付，测试脚本在第九轮触发保护，CAM 组续接一次。未通过全程无人干预验收，未证明普遍节费。

**T20-03、06、08 交叉检查与简化**　汇总[普通对话和独立任务对照](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-general_CN.md)。复用请求内选图结果和轮次校验。核实[压缩后换批](../../../spike/src/codex-tight-replay.test.ts)、[工具不可用和报错原文](../../../spike/src/codex-history-replay.test.ts)。未调整已有预测参数。

**T20-03、06、08 提前释放额度**　[输入差额](https://github.com/chipfighter/context-attachment-manager/blob/v0.20.0/plugin/src/adapters/codex/cache-samples.ts)与[已确认回执](../../../plugin/src/core/cache-feedback.ts)共同估算同一分区的净节省，扣除额外开销和已用额度。对相同的两个长任务[回放提前结束与立即回看](../../../spike/src/eval-v20-session-forks.ts)，分别核对总费用、额外取图和峰值。见[取舍和反例](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-session-wire_CN.md)。

**T20-03、06、08 全程费用与整轮峰值**　[用量反馈](../../../plugin/src/core/cache-feedback.ts)累计已确认的输入，并限制可采信的历史时间范围。[释放估价](https://github.com/chipfighter/context-attachment-manager/blob/v0.20.0/plugin/src/adapters/codex/screen-cache.ts)比较立即结束与继续繁忙工作的风险。[逐轮核价](../../../spike/src/eval-v20-session-peaks.ts)复查同一批长任务、图前后位置和中途停止，见[验收数据与反例](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-session-wire_CN.md)。

**T20-03、06、08 同一会话的改写成本**　[统一估价](https://github.com/chipfighter/context-attachment-manager/blob/v0.20.0/plugin/src/adapters/codex/screen-cache.ts)按已确认的实际位置分别计量图片、工具文字和对话文字。同一 WS 增量前缀允许[前后两批暂留](https://github.com/chipfighter/context-attachment-manager/blob/v0.20.0/plugin/src/adapters/codex/screen-continuity.ts)，不叠加已省文字。复用原任务，增加[同一份源码和文稿的前后位置对照](../../../spike/src/eval-v20-session-context.ts)。见[实际请求与反例](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-session-wire_CN.md)。

**T20-03、06、08 连续会话和首次省略**　[截图记录](https://github.com/chipfighter/context-attachment-manager/blob/v0.20.0/plugin/src/adapters/codex/screen-continuity.ts)在增量传输中保留前一阶段尚待退出的位置，按图后文稿和可能的回读计价。[历史预算](../../../plugin/src/adapters/codex/history-budget.ts)在确认首次省略时处理可逐字取回的[重复测量记录](https://github.com/chipfighter/context-attachment-manager/blob/v0.20.0/plugin/src/adapters/codex/log-rows.ts)。见[回归](../../../spike/src/codex-joint-release.test.ts)和[两条连续会话](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-session-wire_CN.md)。日志工具不可用或日志不适合摘录时收益受限。

**T20-01、06、08 正常回执校准**　[计量读取器](../../../plugin/src/core/engine/response-usage.ts)只使用正常响应。[会话内校准](../../../plugin/src/core/cache-feedback.ts)核实连续前缀和时间间隔后，调整 Codex 截图暂留或 Claude Code 缓存标记竞争时的选择。缺报、方向反转和切换模型时撤回原判断，见[策略回归](../../../spike/src/cache-feedback.test.ts)。[协议与客户端回放](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-feedback-wire_CN.md)覆盖 15 条新任务和 22 条旧任务，另验收长任务容量。持续命中和突发失效仍有费用反例。

**T20-03、06、08 停顿与缓存变化**　[估价模块](https://github.com/chipfighter/context-attachment-manager/blob/v0.20.0/plugin/src/adapters/codex/screen-cache.ts)以当前可核实的相同日志、空闲时间和近期视觉需求估算保留图片的收益。确认时间和中断检查见[生产路径测试](../../../spike/src/codex-idle-screen.test.ts)，结果见[新任务与停顿扫描](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-idle-wire_CN.md)。[日志工具声明](../../../plugin/src/adapters/codex/tool-logs.ts)同时支持从最后一份完整清单开始逐项核实增加和移除通知，未核实的声明不提供省略资格。

**T20-02、03、04、06、08 短对话与截图转文字**　[工具声明回环](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-declarations-host_CN.md)区分真实 MCP 与显式声明。实现[纯文字连续增量](../../../spike/src/codex-ws-text.test.ts)、[已发送截图短期保留](https://github.com/chipfighter/context-attachment-manager/blob/v0.20.0/plugin/src/adapters/codex/screen-continuity.ts)和[按压力及新画面退出](../../../spike/src/codex-screen-continuity.test.ts)。[16 条任务](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-switch-wire_CN.md)另测全冷、连续写作和最后明确撤图。保留并纳入 Codex 子代理取图修复，子线程共享根会话时只在本地确认归属后按子线程自身权限取图，见[来源核验](../../../spike/src/codex-verified-history.test.ts)。

**T20-03、06、08 工具日志与副本**　[重放试算](../../../plugin/src/adapters/codex/history-budget.ts)按可用性核对和价格决定是否对旧日志、过期截图副本再腾空间。[按行读取](../../../plugin/src/adapters/codex/tool-logs.ts)只认确认过的当前任务记录。覆盖[隔离与分页](../../../spike/src/codex-log-security.test.ts)、[同轮折叠与再取](../../../spike/src/codex-history-replay.test.ts)、[多档协议对照](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-log-wire_CN.md)、[真实 MCP 回环](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-log-host_CN.md)及[副本时机](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-copy-policy_CN.md)。已有日志压力时按近期日志大小预留。普通容量下保留当轮副本。操作日志不享受图片入口余量。

**T20-03、06、08 重连与跨轮稳定性**　实现[按完整动作比较最近截图](../../../plugin/src/adapters/codex/replay.ts)、[同轮压缩和跨轮占位](../../../spike/src/codex-tight-replay.test.ts)、[当轮取回与禁用核验](../../../spike/src/codex-tight-recall.test.ts)、[大帧入口](../../../spike/src/codex-tight-ingress.test.ts)和[拒收反馈](../../../spike/src/codex-replay-pressure.test.ts)。[真实 CLI 回环](../../../spike/transport/v20-replay-host.ts)区分已知上限和首次 413 后的宿主重试。[百步回放](../../../spike/src/eval-v20-endurance.ts)检查输入与上行字节、完整前缀和工具结果。[最终回复特征](../../../spike/src/eval-v20-late-notes.ts)已能避免回填旧占位。[顺便多省图](../../../spike/src/eval-v20-natural-report.ts)、提前折叠取图副本以及最后一张图提前退出仍限于实验。

**T20-06、08 完整重发**　实现[完整重放保护](../../../plugin/src/adapters/codex/replay.ts)，实际回放覆盖[多次重连](../../../spike/src/eval-v20-replay-wire.ts)、[HTTP 进程重启](../../../spike/src/eval-v20-replay-http.ts)、[取回及隔离](../../../spike/src/codex-replay-recall.test.ts)和[并行组、压缩、失败与回退](../../../spike/src/codex-replay.test.ts)。[文字阶段](../../../spike/src/eval-v20-text-exit.ts)保留三种离线算法，等待独立复验。

**T20-06、08 追问与重连成本**　[39 条新任务](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-revisit_CN.md)按脚本独立核对即时回答与追加收尾。[帧账本](../../../spike/src/eval-v20-ws-cost.ts)对同一已发送前缀分别模拟重连缓存损失，排除本机拒绝和探针。下一步用真实编码与可恢复历史验证完整重放超限时的额外省略。提前省略不能推迟后续批次，重连也不能忘记已省略位置。

**T20-06、08 请求入口和重放**　[历史图片预算](../../../plugin/src/adapters/codex/request-reader.ts)在 260 张图的完整回放中经真实本地代理验证。固定、明确限额、位置不唯一及原件变化不得放宽限制。另有[WS 传输](../../../spike/src/eval-v20-wire-policy.ts)和[25 条新对话](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-continuity_CN.md)的离线对照。延后换批及允许单张截图跨轮仍属试验。

**T20-06、08 长任务自动化**　[新策略](../../../spike/src/eval-v20-boundary.ts)补充增量冻结、空间预留和按已知压缩条件保护最早一组。实际请求回放核对[12 次工具调用和压缩](../../../spike/src/codex-boundary.test.ts)、[60 步 HTTP 和 WS](../../../spike/src/eval-v20-wire-long.ts)。[18 条长任务与 12 条短对话](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-automation_CN.md)中有原生先超限、仅代理先超限及双方均完成的例子。压缩假设会改变结论，不开启默认跨轮保留。

**T20-06、08 动态组合**　新增[策略选择](../../../spike/src/eval-v20-router.ts)、[两组自然用语任务](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-router_CN.md)与[退出和首次改写回归](../../../spike/src/eval-v20-router.test.ts)。阶段切换、容量和重试分开验证。滚动估价导致保留过久。仅计算延迟新增风险的候选在九条项目任务中减少 23 次取图，但转文字时仍有额外开销，尚未通过独立复验。

**T20-06、08 混合任务预测**　新增[五种预测](../../../spike/src/eval-v20-predict.ts)和[交替任务回放](../../../spike/src/eval-v20-mixed.ts)，对照现行省略、上轮两种估计和原生模拟。专门覆盖连续截图、旧组回看、换目标、转文字、断线和隐含需求。已用合成数据跑通 26 步实际请求改写和 MCP 取图。经济性结论见[第三轮报告](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-mixed_CN.md)。不扩大默认发送范围。

| 第二轮项目 | 决定 |
| --- | --- |
| T20-03、04 连续截图 | [30 与 100 张回放](../../../spike/src/codex-feature-runs.test.ts)中，相同助手记录下中文占位字符减少约 26%，英文约 40%。保留单帧身份和异常顺序。跨语言模型遵从度未测。 |
| T20-06、08 保留和回看 | 已实现[联合计价](../../../spike/src/eval-v20-retention.ts)、[实际改写与取图回放](../../../spike/src/eval-v20-upload.ts)及后续取图空间预留。两种预测在长任务上均未稳定胜过现行策略，跨轮保留不上默认路径。见[对照和反例](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-retention_CN.md)。 |
| T20-06、08 请求容量 | [容量验证](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-capacity_CN.md)分别测原生先失败、CAM 先失败和双方均失败。WS 增量在已知回放必超本地解码上限时推迟主动换批。未知上游限制和被迫全量重发仍是风险。 |

**第一轮基线**　构建 `52ae1bda24c8`，1,047 项离线回归通过。两个真实会话使用同一合成任务，详见[14 轮对照](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/retrieval/v20-review_CN.md)。未达到经济性目标，暂不发布性能结论。

| 范围 | 本轮决定与证据 |
| --- | --- |
| T20-01 | [逐响应账本](../../../spike/src/eval-v20-ledger.ts)与[用量核对](../../../spike/src/eval-v20-long.test.ts)区分回执缺失和零命中。旧版的固定版本真机、独立短任务和正式样本仍缺。 |
| T20-02 | [旁聊隔离](../../../spike/src/codex-side-chat.test.ts)与 [Claude 重试](../../../spike/src/claude-rewrite.test.ts)覆盖来源后写、同轮更正、同图重贴、文件名与撤销。未获得请求位置时仍有平台能力限制。 |
| T20-03 | [30 张回放](../../../spike/transport/issue33-prefix-replay.ts)的四组首差均推迟到第 21 张。两次 427 步 WS 回放覆盖重连和 HTTP 退回路径的关联测试，均能恢复原图。Claude 冻结同轮特征，仍使用自己的同轮标题。 |
| T20-04 | 已验证 Codex 主任务共用一条说明，省略时不重复逐图取图规则。合成订单中 9/9 记录齐全。其他图类与语言未做完整专项。 |
| T20-05 | [较早评价](../../../spike/src/compact-ratings.test.ts)只补 Codex 清单内未重发图片，新增预算 1,024 个 UTF-16 代码单元。未做用户语义核实、分项决定或 Claude 清单扩展。 |
| T20-06 | [65 对合成轨迹](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-timing_CN.md)验证计量与反例。延迟省略、同步省略继续限于离线。 |
| T20-07 | 四种协议共用一次按位置分类和按需查重，见[规模回归](../../../spike/src/plan-scale.test.ts)。其他入口仅离线回归，未推断真实命中率。 |
| T20-08 | 候选保留隔离修复与稳定占位。短说明仅在已核实的 Codex 自动入口启用。旧版对照、跨端真机和多语言质量仍缺。下面未勾选项表示尚未完整通过原定范围。 |

## 实施顺序

| 工作 | 前置条件 | 交付物 |
| --- | --- | --- |
| [T20-01](#t20-01) 建立基线 | 方案评审通过 | 固定问题与预期行为、计量校验、首个差异位置 |
| [T20-02](#t20-02) 历史与取图范围 | T20-01 的隔离用例 | 可复现的失败用例、最小修复或保守退回 |
| [T20-03](#t20-03) 保持旧输入稳定 | T20-02 在目标入口通过 | 旧请求重放、同轮换批、重连对照 |
| [T20-04](#t20-04) 缩短说明与特征 | T20-03 | 说明长度和特征内容分别对照 |
| [T20-05](#t20-05) 恢复评价与决定 | T20-02，可与 T20-03 并行 | 两次压缩后的时间记录和冲突用例 |
| [T20-06](#t20-06) 比较省略时机 | T20-01 后独立进行 | 仅限合成数据的方案取舍 |
| [T20-07](#t20-07) 验证各端能力 | T20-01 后先做探针，随后按能力接入 | 三个客户端与 SDK 的验证记录 |
| [T20-08](#t20-08) 决定发布范围 | 汇总前七项证据 | 各项采用或暂缓的理由、回退范围、用户说明 |

## 技术边界

沿用两条现有路径，避免增加独立服务或全平台共用的大型接口。

- **选择和改写。** [session.ts](../../../plugin/src/core/session.ts) 管理可省略集合，[plan.ts](../../../plugin/src/core/plan.ts) 生成标签、占位或副本动作。适配器负责匹配图片、检查权限和能否取回、保持工具组与协议结构。核心仅使用已经核实的字段。新策略无法做决定时不扩大省略或发送范围。
- **特征和历史。** [notes.ts](../../../plugin/src/core/notes.ts) 解析现有特征、更正、评价。扩展“截至某位置可以看见什么”和“压缩清单应带哪些记录”两种读取方式。能从只读历史重建就不另存完整日志。模型标注属于有来源但可能出错的证据，不能改变权限。

图片出现记录与内容指纹分开。版本顺序按用户所指批次、作品或明确的变化关系确定。重复像素、同一路径、同一列表位置或同名角色均不足以证明是同一版。无法确认关联时保留各自身份。分支内事件按原消息位置与记录序号去重，不能按文字去掉用户在不同轮次重复说过的话。

<a id="t20-01"></a>
## T20-01 建立可比较的基线

- [ ] **先固定场景，再比较实现。** 依照[验收用例](acceptance.md#cases)生成只含合成素材的固定历史。记录每题目标编号、允许的澄清、需隐藏的视觉细节、输出顺序、正确答案和图片摘要。固定回放与模型自选图分别记账。
- [ ] 第一个小实验用一张图，分别在首发、一次纯文字追问、同轮五次工具调用后的追问结束。记录工具定义、CAM 说明、图像标签、占位和首个改变的输入项。另做 30 张连续截图，分别有、无后来补入的特征。后者可从 [issue33-prefix-replay.ts](../../../spike/transport/issue33-prefix-replay.ts) 扩展。
- [x] 在 `spike/src/eval-*.ts` 增加按响应去重的计量。原样保存零命中、失败、重试和每次压缩的计数或缺失原因，导出时只列允许字段。现有 [eval-order-cost.ts](../../../spike/src/eval-order-cost.ts) 接受特定日程且排除压缩操作，继续保留其原有口径，不能直接当新账本。
- [ ] 为 T20-06 保留逐请求的计费输入量、适用档位与费率版本、压缩开始和完成位置、保留历史范围、首个差异项及原因。区分服务端报告、宿主可见值和离线估计。缺失项记未知。整段汇总无法反推出哪些请求跨了档。
- [ ] 先跑 [A20-01、A20-02、A20-07](acceptance.md#cases)。无新实现时也要记录哪些风险现有测试没有覆盖。失败用例保留到修复后再跑。

<a id="t20-02"></a>
## T20-02 限定历史和可取原图的范围

- [x] **Codex 旁聊。** 核对[入口](../../../plugin/src/adapters/codex/engine.ts)、[请求历史对齐](../../../plugin/src/adapters/codex/request-index.ts)和[按编号取原图](../../../plugin/src/mcp-codex.ts)。构造源任务在旁聊开启后补评价、改选、同轮继续写、再压缩、新增图片的反例。普通跨轮、不压缩也要设对照。占位、评价、清单和实际取图必须遵守同一可见范围。仅有来源任务 ID 不足以证明分叉点。
- [x] **Claude Code 更正。** [索引](../../../plugin/src/adapters/claude/claude-index.ts)保留能重建顺序的消息和块位置，[改写](../../../plugin/src/adapters/claude/claude-rewrite.ts)传入本次请求的有效截止位置。不能只按轮次过滤评价。验证跨轮更正、同轮补写和旧请求重试，分别检查[思考块](../../../plugin/src/adapters/protocols/anthropic-messages/thinking.ts)与[缓存断点](../../../plugin/src/adapters/protocols/anthropic-messages/cache.ts)。不得由本地变化推定上游必然报错。
- [ ] **共同回退。** 不能证明请求范围时，不加入可疑记录、不按猜测的编号取图。对未确认能取回的素材不新增省略。手动取消和授权撤销优先于透传或缓存复用。自动模式取消固定后恢复按需取回。用 A20-07、A20-08 核查正文、实际出站内容和工具返回，不能只查面板。

<a id="t20-03"></a>
## T20-03 减少与当前问题无关的历史改写

- [x] **冻结已发送内容（Codex 截图）。** 复原每个占位第一次生成时的标题、说明位置和当时可见的特征。可确定轮次时试用稳定编号。分别试“只改标题”和“稳定整个占位”。后来才写出的有效信息必须能在原回复或随后的合法位置读到，直至压缩后合并。更正不能同时从新旧两个位置消失。
- [x] [Codex 改写器](../../../plugin/src/adapters/protocols/openai-responses/rewrite.ts)与 [WebSocket 续接](../../../plugin/src/adapters/codex/ws-input.ts)分别对照用户上传、首次工具回图、完整工具组、换批、重连和 HTTP 回退。不能在调用和结果之间插说明。完整重放按原位置重建，增量只发尚未送达部分。会改变上游已持有历史时，沿用现有安全重建路径。
- [ ] 通过 A20-02、A20-03、A20-07。对相同输入、相同选择和相同能力，重试生成相同的 CAM 内容。比较下一步首次变化是否推迟，并单独记录无法避免的原图转占位。只有前缀字节变长不能定为缓存提升。

<a id="t20-04"></a>
## T20-04 精简说明和特征

- [ ] **先改说明，再改特征策略。** 固定同一组取图和省略决定，比较现行说明、首发合并短说明、首次需要时在较晚合法位置给出取图说明。分别记录首次和后续成本。[批量上传说明](../../../plugin/src/core/words.ts)已有自己的触发条件。不能用订单样本证明它适用于所有图片。
- [ ] 复用已有记录语法，把类别、名称和最小区分项放前面。连续截图只在同对象、同状态、来源可核验时合写，异常与边界逐张列出。对[截图分组](../../../plugin/src/adapters/codex/screenshot-groups.ts)、[歧义判断](../../../plugin/src/core/revision-match.ts)和[交接资格](../../../plugin/src/core/handoff/registry.ts)分别做回归。丢失整批主题或编号顺序即退回逐张说明。
- [ ] 有意简写与中断、编号晚到、真正漏记分开统计，不触发额外补图。现有普通特征写第二次会被忽略，“更正”会替换整行。首版只做首次描述与后续用户评价，不增加补充语法，不用更正模拟追加。
- [ ] 加入连续回看同一原图的反例。核对没有为补写特征新增常驻规则、工具说明、隐藏输出或额外调用。正常回答中的新细节不自动转为已核实的特征。
- [ ] 通过 A20-01 至 A20-05 及受影响路径的提示词专项。单纯字符变少不足以采用。若出现漏写、误取、歧义时泄露候选值或让用户额外操作，单独撤回引发问题的改动。

<a id="t20-05"></a>
## T20-05 恢复历史评价与局部决定

- [ ] **压缩成功后才建立快照。** 同时覆盖 [Codex 压缩索引](../../../plugin/src/adapters/codex/thread-index.ts)和 Claude 保留下来的消息。快照说明截至哪里，按实际顺序再叠加宿主保留的后续内容。第二次压缩从可核实的原记录重建，禁止把第一次摘要当成唯一来源。不可识别的边界不新增确定性结论。
- [ ] 先核对评价来源。现有 `Rating` 只含模型记录的文字和轮次。沿当前分支的可见历史找到用户原句，连同上下文核对目标、用途、否定和假设。文字逐字匹配仍可能指错图。未核实的内容只作带来源说明的线索，不能加引号当成用户原话，也不能覆盖当前决定。原文留在本机，不把整段对话抄入清单。
- [ ] 构建按时间排列的评价表。必须在 Codex 的 `manifestEntry` 和公共 `compactLine` 截取最近三条之前读取完整的已记录评价。兼顾压缩后仍在原位置的用户图与需要清单恢复的工具图。普通占位不改展示上限。清单中有唯一来源的重复文字可去重，无法证明确实重复就保留。
- [ ] 同一份历史比较“最近三条”“预算内完整时间记录”“时间记录加明确用途和撤销”三种输出。优先用第二种。第三种只在相同证据下能减少分项决定错误时引入。语义未确认的记录不能变成权威指令。新清单文字按不可信资料处理，不直接拼接用户消息或图片内指令。
- [ ] 预算限定新增评价段，计入编号、轮次、换行与截断提示。先用足以容纳全部、恰好少一条、无法容纳最小提示三种边界做回放。完整条目保留，避免半句改变原意。超预算优先保留可核实的明确决定及对应撤销，再按图轮流分配其余位置，最终按原顺序呈现。无法同时保留互相依赖的决定时标注不完整，禁止只展示已撤销的决定。最小提示也放不下时退回原路径，不承诺完整历史。
- [ ] 用 A20-05 至 A20-08 验证漏记、错绑、多个版本、保留消息与摘要冲突。缺失计数仅表示“已记录但未展示”，不能证明模型记全了用户反馈。首版不根据关键词把原话自动发给上游。

<a id="t20-06"></a>
## T20-06 独立比较省略时机

**问题。** 对同一张已用完的图，在哪个可执行的时点省略，才能让用户以较低的总成本完成同一个任务？“早退和随压缩退出都便宜，中途最贵”的倒 U 形仅是假设。分别观察单次改写差额和整段任务总额，两条曲线可能完全不同。

**范围。** 只用合成历史离线对照。保持现行默认选择、固定与手动取消、权限、首发完整性和工具组边界。任何跨轮延长都只在隔离回放中模拟。禁止主动提前压缩、额外预取或人为制造一次前缀变化来提高实验收益。

### 6.1 先把三类成本分清

| 决定 | 需要计入 | 容易误判的地方 |
| --- | --- | --- |
| 保留 | 旧图实际产生的读取、未命中或写入，重复传输，跨计费档和提早压缩的影响 | 增量传输可能没再上传图，但仍占模型输入。跨档会影响其他内容。提前压缩可能只是挪早，也可能多发生一次 |
| 移除 | 替换后的占位与说明、原来可复用而现在需要重算或重写的内容、必要的重建与重发 | 图后全部历史只是潜在影响范围。要找真正的首个差异项。多图一起改，共用的后续内容只算一次 |
| 召回 | 再次需要时增加的工具调用、整段请求、图像输入、输出、等待和后续副本处理 | 留图未必省掉调用，省略也未必需要回看。分开记录无回看、立即回看、晚些回看及连续比较 |

每对比较用相同任务终点，计算“候选策略的逐请求费用之和减去对照策略的逐请求费用之和”。负值才表示在该口径下更便宜。三类成本用于解释差额，不再叠加到账本。单独列出上传量、端到端等待与失败。缺真实用量或费率时只做情景估算，详见[计量规则](acceptance.md#timing)。

### 6.2 先做最小对照，再扩展

- [ ] **固定基线。** 用 v0.19.0 作产品对照。比较时机时，所有候选使用相同的说明、特征、图片位置和工具轨迹，另设只保留到任务结束的参照组。参照组仍受硬限制约束。记录现行省略与最早安全省略是否本来就在同一步，避免重复算作不同证据。
- [ ] **单图先试。** 在相同任务里比较首次允许时省略、延迟一轮、等五步工具调用结束、等宿主原有压缩完成或一直保留。若任务在首发后就结束，或直到结束也没压缩，未触发的策略照实记录。对同一张图，先固定工具步数，改变图后已积累的文字量，再固定文字量改变步数。短、中、长可先用约 300、3,000、30,000 个 token，仅作合成样本。
- [ ] **控制未来信息。** 从相同历史分别续写“到此结束”“继续纯文字”“再次核对原图”。同一策略在分开前必须作出相同决定。先固定动作观察改写，再按同一视觉需求模拟原图不可见时才取回。不能从固定轨迹中凭空扣除一次调用。真实模型是否会主动取对图另验。
- [ ] **多图和压力。** 增加每批 10 张连续 5 批、同轮连续截图、跨批比较与断线重发。对照按压力整组省略与每批省略，报告实际改写次数。若每批都触发就记录没有合并收益。计费档位、自动压缩、上下文硬限制和请求字节上限分开变化，先逐项试，再挑会改变结论的组合。
- [ ] **压缩做两种对照。** 第一种在相同的已完成压缩边界比较保留与省略，隔离这次改写的额外影响。第二种固定宿主触发规则，允许两组在不同位置压缩。记录压缩次数、提前的步数、摘要和保留消息、压缩后首个请求及后续重建与取回。若宿主按改写前的历史决定压缩，不能假定减少出站输入能推迟它。触发规则未知时分别列假设。

### 6.3 利用已有变化同步省略

甲只执行本来就要发生的改动，乙执行同一改动并尝试同步省略一组旧图。两条路径从同一份上次已发送的历史出发，保持分支、授权、缓存范围和后续任务一致。只有以下条件同时成立时乙才执行额外省略，否则乙与甲应一致。另在没有外部变化的情况下比较单独省略与继续保留，避免把原改动本身的代价算作同步省略的收益。

1. 在本次决策时，已有独立、确定要发送且有持续依据的更早改动。例如用户已保存更早位置的选择变更，且该变更确实改变后续沿用的模型输入。仅观察到缓存计数下降不够。
2. 不含额外省略的甲已经在目标组之前发生变化。比较完整出站内容，含工具定义、说明和标签。乙不得把首次差异再往前移。无法重建增量请求的有效历史时跳过。
3. 目标组完整、能可靠取回且未固定。排除刚返回、刚取回、仍在对照、来源不明或活动状态不确定的图。更早的勾选变化不授权改动手动选择的内容。
4. 偶发重试、单次连接回退、一次零命中、临时工具列表变化和仅本次剥离思考块均不触发。工具或思考历史改变必须另有可验证的持续依据。只靠事后发现下一轮仍有变化，不能倒推当时有资格。

- [ ] 对照“改动在图之前或之后”“下次沿用或恢复原状”“同一请求重试”“同时涉及多张图”。即使首次差异未前移，也要比较后续缓存写入、重新命中、重新取图和总费用。若无法确认持续性，保持原策略。
- [ ] **记录实验结论。** 结合 A20-02 至 A20-04 的输入，按 [A20-09](acceptance.md#timing) 逐对报告首个分歧、当次差额、累计差额、任务结束前是否回本、压缩与召回次数及失败原因。允许结论为现有策略更好、只适用于某一类任务或证据不足。离线胜出只能推荐后续验证，不改变默认行为。

<a id="t20-07"></a>
## T20-07 验证 Antigravity App 与自建 Agent

- [ ] **Antigravity App。** 在[普通请求](../../../plugin/src/adapters/protocols/any.ts)、[Gemini 改写](../../../plugin/src/adapters/protocols/gemini/rewrite.ts)和[交接](../../../plugin/src/adapters/protocols/gemini/handoff.ts)分别核对相同开场、不同会话、内容相同但批次不同、工具结果卸载后恢复及签名字段。保留完整引用。改会话键前证明旧引用、宿主会话和取图工具能一致映射。普通图片与核验过的交接回执分别处理。
- [x] 在确认真实客户端隐藏记录、下一次请求保留记录、历史可按边界重建之前，普通 App 路径不启用桌面特征行或压缩时间表。能力不足时保留已支持的按需取图与原生重读，不把未验证的能力算作通过。
- [ ] **[自建 Agent SDK](../../../sdk/src/index.ts)。** 用离线宿主测试描述更正、同一位置换图、同一素材多次出现、作用域过期、重建、跨租户拒绝及缺工具透传。仅位置相同不能复用旧描述。宿主不能提供历史时保留原接口行为，不静默冻结错误标签。
- [ ] 执行 A20-08，逐项写明客户端、真实或模拟模型、传输和未覆盖能力。不得由一个入口通过推断其他入口可用。

<a id="t20-08"></a>
## T20-08 选择本版交付范围

- [x] 按[验收规则](acceptance.md#release)给每个入口列出要合入、仅保留实验、回退或证据不足的改动。安全修复与性能策略可分别验证。若回退会恢复已确认的越界读取，应停用有风险的路径。
- [ ] 发布验收时按[源码安装说明](../../../CONTRIBUTING.md#develop)验证 Codex 加载的缓存副本。检查旧会话、新会话、安装升级和恢复。按最终交付范围同步规格和设计。
