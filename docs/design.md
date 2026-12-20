# CAM 技术设计

[产品规格](spec.md)定义要保护的行为。这里按请求经过的模块说明实现。链接指向当前工作树。核对发布版可用 `git show <标签>:<路径>` 直接查看对应文件，无需切换分支。下文的测试文件从仓库根目录用 `node --test <文件路径>` 单独运行，完整验证见[测试指南](../spike/README.md)。

## 从问题找到代码

| 从哪里开始排查 | 先看实现 | 最小回归入口 |
| --- | --- | --- |
| 引擎没起来、MCP 找错宿主 | [plugin-server.ts](../plugin/src/plugin-server.ts)、[engine.ts](../plugin/src/engine.ts) | [服务分派](../spike/src/plugin-server.test.ts)、[引擎生命周期](../spike/src/engine.test.ts) |
| 手动取消、固定、同轮截图数量不对 | [selection.ts](../plugin/src/core/selection.ts)、[session.ts](../plugin/src/core/session.ts)、[plan.ts](../plugin/src/core/plan.ts) | [选择](../spike/src/selection.test.ts)、[同轮分组](../spike/src/in-turn.test.ts) |
| Codex 压缩后错图、重试看到后续内容 | [thread-index.ts](../plugin/src/adapters/codex/thread-index.ts)、[request-index.ts](../plugin/src/adapters/codex/request-index.ts)、[recalled.ts](../plugin/src/adapters/codex/recalled.ts) | [请求截断](../spike/src/codex-request-index.test.ts)、[嵌套分叉](../spike/src/codex-nested-forks.test.ts)、[压缩](../spike/src/codex-compaction.test.ts)、[副本与别名](../spike/src/codex-recalled.test.ts) |
| 大图内存、断线或传输退回 HTTP | [proxy.ts](../plugin/src/proxy.ts)、[Codex 请求读取](../plugin/src/adapters/codex/request-reader.ts)、[ws.ts](../plugin/src/adapters/codex/ws.ts) | [大图](../spike/src/codex-large-images.test.ts)、[增量](../spike/src/codex-ws.test.ts)、[帧](../spike/src/ws-frames.test.ts) |
| Claude 续接、取图 | [Claude 索引](../plugin/src/adapters/claude/claude-index.ts)、[会话绑定](../plugin/src/adapters/claude/fetch-binding.ts) | [续接](../spike/src/claude-compaction.test.ts)、[绑定](../spike/src/claude-fetch-binding.test.ts)、[取图](../spike/src/claude-fetch-session.test.ts) |
| Claude 追问时 PDF 页面消失 | [文档改写](../plugin/src/adapters/protocols/anthropic-messages/documents.ts)、[原件与切页](../plugin/src/adapters/claude/claude-pdfs.ts) | [跨轮取页](../spike/src/claude-pdf.test.ts)、[切页](../spike/src/pdf.test.ts) |
| Antigravity 重复上传媒体 | [Gemini 媒体](../plugin/src/adapters/protocols/gemini/antigravity-media.ts)、[分块读取](../plugin/src/adapters/protocols/gemini/request-reader.ts) | [媒体规则](../spike/src/antigravity-media.test.ts)、[大请求](../spike/src/antigravity-stream.test.ts) |
| 交接开关、项目范围或关闭后清理 | [命令行](../plugin/src/cam.ts)、[目录与开关](../plugin/src/core/handoff/store.ts) | [命令状态](../spike/src/visual-cli.test.ts)、[两对引用](../spike/src/visual-pair-store.test.ts) |
| 跨客户端选稿或回执错误 | [handoff.ts](../plugin/src/handoff.ts)、[范围](../plugin/src/handoff-scope.ts)、[匹配](../plugin/src/core/handoff/match.ts) | [交接](../spike/src/visual-handoff.test.ts)、[回执](../spike/src/visual-receipt.test.ts)、[Gemini](../spike/src/visual-ag-transfer.test.ts) |
| 面板找不到图、任务串绑、语言 | [面板状态](../plugin/src/panel/panel-state.ts)、[Codex 绑定](../plugin/src/adapters/codex/binding.ts)、[页面](../plugin/src/panel/panel.html) | [状态](../spike/src/panel-state.test.ts)、[绑定](../spike/src/binding.test.ts)、[语言](../spike/src/panel-language.test.ts) |
| 安装、更新、卸载和统计 | [CLI](../plugin/src/cam.ts)、[Codex 接入](../plugin/src/adapters/codex/setup.ts)、[更新](../plugin/src/core/update.ts)、[用量](../plugin/src/core/usage.ts) | [配置](../spike/src/setup.test.ts)、[更新](../spike/src/update.test.ts)、[恢复](../spike/src/uninstall-upstream.test.ts)、[统计](../spike/src/usage.test.ts) |
| 新平台、协议适配 | [平台注册](../plugin/src/platforms.ts)、[协议翻译](../plugin/src/adapters/protocols/) | [依赖方向](../spike/src/layers.test.ts)、[协议契约](../spike/src/contract.test.ts) |
| 自建宿主切换模型、租户隔离或重启 | [SDK 会话](../sdk/src/index.ts)、[历史解析](../sdk/src/protocol.ts)、[取图结果](../sdk/src/tool.ts) | [跨协议取图与重建](../spike/src/sdk.test.ts)、[协议](../spike/src/sdk-protocol.test.ts)、[工具](../spike/src/sdk-tool.test.ts) |

## 一次请求经过哪些模块

1. 宿主启动 [MCP 服务](../plugin/src/plugin-server.ts)。根据 `CAM_HOST` 加载 [Codex](../plugin/src/mcp-codex.ts)、[Claude](../plugin/src/mcp-claude.ts) 或[无面板处理器](../plugin/src/mcp-core.ts)。服务负责监督本机共享引擎。MCP 提供工具，模型请求由本机代理或宿主扩展处理。
2. [代理](../plugin/src/proxy.ts)辨认平台、协议和[绑定线路](../plugin/src/core/routes.ts)，交给平台适配器。上游地址与请求格式分开判断。自定义地址也要走对应平台的改写，不能按域名猜协议或把失效路由转到默认服务。
3. 适配器根据可核验的请求历史建立索引，读取当前选择，判断能否取回。核心计算哪些位置保留、占位或折叠副本。协议翻译器把动作写回请求副本，维护工具调用配对、消息次序和签名约束。
4. [上游转发](../plugin/src/core/engine/upstream.ts)将结果送到原服务。宿主照常记录回复。后续取图是新的工具调用，必须重新检查会话和权限。用户勾选通过面板单独写入。

**依赖方向。** `plugin/src/` 顶层负责组装，`core/` 不依赖平台，`panel/` 只依赖核心，`adapters/protocols/` 可依赖核心与其他协议模块。平台适配器可依赖自己的模块、协议、核心及面板，不能横向导入其他平台。共同行为优先放核心，宿主身份、文件格式和工具能力保留在适配器。边界由[分层测试](../spike/src/layers.test.ts)执行。

## 选择、历史与原图

桌面端按出现位置保存选择，用内容指纹校验图片。显示编号只在所属会话有意义。自动固定与手动取消分别存储，默认值和用户显式设置分开。[Codex 继承](../plugin/src/adapters/codex/selection.ts)与 [Claude 继承](../plugin/src/adapters/claude/selection.ts)各自处理分叉或前序会话。

- [session.ts](../plugin/src/core/session.ts) 的 `autoChoice` 计算候选及待补特征的例外，`inTurnOut` 处理同轮工具图。分组边界来自协议历史。省略范围恰好落在组尾时，下一组完整保留。落在组内时要检查整组退出后是否仍保留足够的图。验证时跑[两端完整请求用例](../spike/src/in-turn.test.ts)，只按张数构造的用例覆盖不到并行分组。
- [plan.ts](../plugin/src/core/plan.ts) 按出现位置一次分类，区分原图、仍有相同内容在发的重复项、取回副本。仅在需要查重时建立仍在发送的内容索引和分尺寸的像素索引，按需读取，字节或像素匹配均指向最早的合格原图。自动模式避免引用只在本轮暂时出现的同图。[长历史用例](../spike/src/plan-scale.test.ts)核对描述读取、像素核对次数和重复位置的顺序。
- [words.ts](../plugin/src/core/words.ts) 生成提示，[notes.ts](../plugin/src/core/notes.ts) 从模型回复解析特征、更正和评价。面板、旧占位和压缩清单可能需要不同时间点的记录。对照[特征行测试](../spike/src/notes.test.ts)与[改写快照](../spike/src/rewrite-golden.test.ts)，不能只看最新面板。

### Codex

[改写入口](../plugin/src/adapters/codex/engine.ts)通过任务和轮次选择历史。[请求索引](../plugin/src/adapters/codex/request-index.ts)用消息顺序、标识与压缩边界定位本次请求对应的前缀。面板读取完整时间线，普通取图在能定位时截止于对应调用或轮次。分叉时要验证父记录前缀，重试时不能直接使用磁盘上最新的整条时间线。大图按需要读取，避免为比较位置而序列化全部内容。

[子代理取图](../plugin/src/mcp-codex.ts)以宿主的 `thread_id` 定位子线程。`session_id` 可指向根会话，此时要用子线程本地的 `session_meta` 核对所属会话、`thread_spawn` 来源和父线程。嵌套子代理的直接父线程可能与根会话不同。选择和历史截止位置始终按子线程核验。见[历史与取图回归](../spike/src/codex-verified-history.test.ts)。

[旁聊](../plugin/src/adapters/codex/side-chat.ts)没有独立的完整历史。首个请求按连续消息或唯一压缩标记确定继承范围，在选择目录下的 `side-chats/` 仅记录截止位置和索引摘要，空范围也固定。后续请求和 MCP 重新核验同一前缀及当前授权。缺少可核实的范围就拒绝按来源编号取图。见[旁聊测试](../spike/src/codex-side-chat.test.ts)。

自动主任务在首次上传前或第一个含图的完整工具组后插入一条记录与取图说明。四张起的已验证开场上传保留专用文案。共用说明时占位不再逐张重复工具指令。仅在占位中已有相同完整特征、且能核对相邻回复开头的原始记录时，才在出站副本去掉重复行。手动和历史不明路径保留独立说明。HTTP、WebSocket 增量与重建使用同一工具组边界，试验性的生成图回放仍有独立位置控制。

`inTurnTriggers` 复用同轮分批规则，按第一次达到省略条件的结果限制旧占位可读的记录。只用于显示，不参与授权。压缩后改读边界快照。[截图前缀](../spike/src/codex-screenshot-prefix.test.ts)覆盖晚写、更正、缺失回复及重试。[压缩清单](../spike/src/compact-ratings.test.ts)在每图最近三条之前另给较早评价共 1,024 个 UTF-16 代码单元，含标题、换行和遗漏提示。逐图轮流从近到远挑完整记录，再按轮次展示。遇到不安全字段或后续记录截断就停止补该图的更早条目。原位上传、重发原图和 Claude 清单不扩展。

[取回记录](../plugin/src/adapters/codex/recalled.ts)归并可验证的副本和旧编号别名。[Responses 改写](../plugin/src/adapters/protocols/openai-responses/rewrite.ts)配合[截图分组](../plugin/src/adapters/codex/screenshot-groups.ts)补回被压缩的原件或清单，相关回归包括[重新取图](../spike/src/screenshot-refetch.test.ts)和[相似版本](../spike/src/revision-match.test.ts)。模型取图核验宿主给出的任务身份，不能沿用面板切换目标。[生成图省略](../plugin/src/adapters/codex/generated.ts)还需要嵌入宿主提供当轮能力证据。普通代理没有这个实验授权。

<a id="transport"></a>
### HTTP、WebSocket 与大请求

[连续截图](../plugin/src/adapters/protocols/openai-responses/screenshot-runs.ts)按已见的调用和结果识别相邻单图操作。连续且编号相邻的无名工具图可缩短标题，仍写明编号、状态、来源、轮次和尺寸。只有同一显式编号范围、同一条完整界面特征且没有评价时才可引用前一条完整特征。后续记录不能把已经发过的占位改成另一组。[回归](../spike/src/codex-feature-runs.test.ts)检查警告前后、迟写、更正、压缩和原图取回。

符合条件的 ChatGPT 官方主任务开启自动选图后可由 CAM 管理一轮 WebSocket。首个完整请求建立前缀，[后续增量](../plugin/src/adapters/codex/ws-input.ts)要与已完成响应、轮次、选择和历史一致。[图片保护](../plugin/src/adapters/codex/ws-images.ts)可以在完整工具组之间插入空消息，不拆并行结果，不缩放原图。同组同尺寸异图或无法核验时改走完整请求。

需要改写而无法管理的握手可用 426 促使客户端走 HTTP，未托管连接也可透传。中途失配走[恢复与冷却](../plugin/src/adapters/codex/ws-recovery.ts)，特定换批允许一次核验过的完整重连。排查时区分完整请求、增量、重连和 HTTP 回退。离线复现见[传输验证](../eval/validation/transport/README_CN.md)。

`WsPrefix.replayBytes` 从首次完整请求累计可见的增量，`fixedBytes` 从实际出站请求扣除可换批截图的 Base64，随后计入新工具文字、固定图和当轮取回的副本。二者仅用于预判是否主动换连接。最后五组、必带内容或未改写历史已经很大时继续发增量。核对整批是否已省略时，按 `inTurnOut` 给出的压缩前后完整顺序逐一核对出现位置。已经补发原图的位置不计入省略。每个增量仍须验证已完成的响应、选择、来源和工具组。连接状态不保留正文、图片或能在新连接复用的上游响应编号。

[完整请求改写](../plugin/src/adapters/codex/engine.ts)在截图暂留、日志与副本折叠、容量应急之间共用自动主任务轮次核验。每个候选使用相同的选择和图片位置，日志试算仅在原位换入纯文字。原始请求和索引中均无图片、取图副本或压缩记录的普通自动任务可跳过图片渲染，仍保留日志处理、用量计数和后续交接。工具结果中实际出现图片才解析图片名称。

[完整重放保护](../plugin/src/adapters/codex/replay.ts)只在已核实的 Codex 自动主任务中工作。入口解码、改写后的完整 JSON 和传输压缩帧分别计量。缓冲 HTTP 和 WS 普通请求先应用已确认的省略。若原文能放下而新增标签使出站超限，从原始输入重新定价一次。压缩补发必须从第一次试算就计入。所有候选都在本机计算，只有选定的结果可以出站。

[重放预算](../plugin/src/adapters/codex/history-budget.ts)依次试算截图、已完成的纯文本日志和过期取图副本。每次按同一个图片渲染器和最终 JSON 复算，只提交胜出方案。日志限独立、顺序完成的指定命令或测试、布局工具，至少 4 KiB。Code Mode 只接受单次透传的受限格式。调用、参数、结果文本及包装形式须与当前可见的本地记录一致，必须已出现下一次完整动作或进入新用户轮次。按旧到新替换，错误提示靠后，常规预留最多 8 KiB 给回读。已有确认且候选达到六份时，参考最近五份的中位净节省，最多多留目标的三分之一。未知上限按拒收情况另算。

[日志回读](../plugin/src/adapters/codex/tool-logs.ts)要求工具声明可核实。延迟加载时核对执行入口和本地 MCP 存活标记，并从最后一份完整清单起比对请求和原始记录中的开发者通知。启动较晚的工具可以通过新增通知加入，移除、未知变更、缺少完整清单、记录不匹配或超过 64 项通知时不沿用权限。回执按任务和自动选择时点隔离，写入前检查可用性及 4 MiB 上限，只含位置、标识和摘要。确认时点同图片。读取时重新核对主任务、启用状态、调用位置和磁盘上的原文。每次至多 100 行，序列化内容不超过 8 KiB。长行按返回的 `next` 续读，偏移以 UTF-16 计。搜索按字面匹配，续读不重复传搜索词。若磁盘写入在确认时失败或原件后续改变，回读会拒绝。

常规日志缩短后，截图有可能已经能按整批省略。在进一步摘录错误日志前，存在这种可能时额外试算一次完整请求。满足当前目标即保留报错原文，只确认最后采用的方案。

[取图副本](../plugin/src/adapters/codex/copy-policy.ts)只处理同轮可再次读取的单张工具截图。根据后续完整动作数保护近期和重复取图。优先折叠有替代的副本，再尽量避免把缓存改写点前移。按累计大小扩大试算范围，首次合适后缩小范围复算。每次重放都要核验当前读图能力，即使已有回执或原图已进入压缩清单。重新取回和显式固定仍有效。见[日志协议回放](../eval/benchmarks/v20-log-wire_CN.md)和[副本策略对照](../eval/benchmarks/v20-copy-policy_CN.md)。

[截图暂留](../plugin/src/adapters/codex/screen-continuity.ts)只读当前请求已有原件。HTTP 完整转发成功或 WS 确认完成后，最多为 128 个任务保存一组顺序摘要、自动选择时点摘要、原轮次、位置和固定状态。闲置达到 30 分钟、期间发生用户中断或时钟倒退均不再沿用，重启后不恢复。只能延续同一轮中完整发过的 1–14 张工具截图，不能部分恢复已省略的组。上一组退场后可以单独跟踪新一组。暂留图不作其他图片的重复指向。

[复用估算](../plugin/src/adapters/codex/screen-cache.ts)比较模型、说明、工具声明及请求中用户和开发者消息、工具文字的顺序摘要。最多保存 64 个工具文字检查点，只计至第一个变化前的共有记录，扣除第一张候选图之前的部分。WS 首包开始记录，后续输入增量沿用省略的设置。相同连接上已确认且保持该组可见的文字增量也会更新活跃时间。传输标签、连接切换和回执编号不作为失效证据。此处只估计能免于重算的部分文字，无法重建提供方完整的缓存键。

用空闲时长与参考时长的比值 t 计算复用权重 `p = 1/(1+t²)`。普通写作取两分钟，近期视觉核对取五分钟。以普通输入 20、命中输入 1 计价，仅当 `19 × p × 可复用文字估算量` 大于 `(20 − 19 × p) × 额外视觉估算量` 时，才为保护文字前缀保留原图。参考时长属于离线选定的策略参数，不代表上游有效期。明确回看小组截图可以独立获得暂留，连续指代参考上一次已确认的视觉追问。其余资格和容量保护照常生效。详见[多档停顿、重连和反例](../eval/benchmarks/v20-idle-wire_CN.md)。

在普通重放预算的 60% 和 4 MiB 中取小值作为暂留上限，整组 Base64 至多 2 MiB，未固定截图估算至多 8,192 个视觉 token。首张可能改变的图片之后，旧工具文字达到 8 KiB 且估计足以抵消多发图片时可延续。明确出现回看线索时放宽到至多三张且共 384 KiB、1,560 个估算视觉 token 的小组。容量不足、拒收、明确撤图或失去资格时回到普通策略。连续写作不按固定轮数清空。见[成本与反例](../eval/benchmarks/v20-switch-wire_CN.md)。

[纯文字跨轮](../plugin/src/adapters/codex/ws-input.ts)只对从首轮开始、已确认单条最终文字、无图无工具调用的前缀生效。保留请求设置与回答摘要，核对相邻结束和启动事件、新一轮上下文、用户原文与选择。不同轮次的响应编号不能跨连接使用。附件、交接和不明顺序回退完整请求。见[客户端回环](../eval/benchmarks/v20-declarations-host_CN.md)及[增量回归](../spike/src/codex-ws-text.test.ts)。

### 正常响应的缓存反馈

[计量读取器](../plugin/src/core/engine/response-usage.ts)分别核对 Responses 和 Messages 的计数口径。Responses 的输入已含缓存读取。Messages 的总输入由普通输入、缓存读取、新建缓存三项相加。只对已接入的直接主任务请求启用。HTTP 在首个无重试成功响应完整转发后才提交，检查 JSON 或 SSE 的成功终态。编码不受支持、缺项、重复终态、截断或畸形计量均不能作为一次未命中。单个未压缩 JSON 或 SSE 事件至多 512 KiB，SSE 总计最多 8 MiB。超出即停止旁路读取，原响应继续转发。WS 使用与当前请求绑定的完成事件。没有额外服务请求。

[会话内校准](../plugin/src/core/cache-feedback.ts)按本机目录、平台、传输和任务隔离，模型及相关请求设置改变时重建比较链。最多 128 个会话分区，每个保留前一次可比输入的摘要、输入量及至多六条带时间的结论。空闲 30 分钟、时钟回退或缺少数据时不再给出旧判断。不写入磁盘。只使用已经完成的请求，旧回执不能覆盖新位置。

上一次输入至少 2,048 token，已确认前缀完整保留，本次有新增内容且总输入未减小时，使用本次缓存读取量除以上次输入量。比例至少 80% 记为高，至多 20% 记为低。中间值不推动调整。方向反转时先撤销旧判断，两次间隔可比的同向观察才重新启用。短间隔的高命中不能外推到长暂停，长间隔的低命中不能直接用到紧接的请求。比例是局部比较信号，不能替代累计命中率或服务端账单。

[Codex](../plugin/src/adapters/codex/cache-samples.ts)按实际改写后的输入顺序计算摘要，最多 4,096 项、4 MiB。WS 增量更新比较位置，不能单独提供下一次完整重发的冷热证据。高命中可提高暂留权重，低命中可以提早退出，均不能覆盖已省略记录、明确撤图、固定项或预算。首次追问和明确回看时，不会因低命中提前撤图。对少量截图，近期连续回看或预估一次冷回读相当于至少十次重复发送时也保留原判断。见[校准回放与反例](../eval/benchmarks/v20-feedback-wire_CN.md)。

[Claude Code](../plugin/src/adapters/claude/engine.ts)复用现有消息摘要，要求真实缓存创建量为正，原来的末块在新请求相同位置有相同 TTL 的显式标记。只有位置不足时，才允许新增且不兼作准备点的历史读标记让位给宿主最后一个写标记。手动选择、交接、缺少写入证据和签名重试保持原路径。见[缓存位置回归](../spike/src/claude-cache-feedback.test.ts)和[代理回归](../spike/src/proxy-cache-feedback.test.ts)。

### 同一任务的阶段切换

[截图记录](../plugin/src/adapters/codex/screen-continuity.ts)区分当前暂留组和增量连接上还未退出的上一组。只额外保留一批的轮次摘要、数量、固定状态、内容摘要与已省文字量。完整重发时逐批复核来源、开启时点、内容、固定与中断状态。两组合计仍受 14 张、2 MiB Base64、8,192 个估算视觉 token 及请求余量约束。旧组的取图副本和已处理的历史日志不再永久阻止新组建立自己的凭据。已省略的图片仍按正常权限按需取回。连续指代更新最近一次视觉追问的位置。

[前缀计量](../plugin/src/adapters/codex/screen-cache.ts)按同一顺序计算工具输出和对话文字的摘要，保留两类累计字节，各至多 64 个检查点。完整重发时在扫描中比对上次确认的末端，避免长会话追加一条消息就失去尾部证据。WS 完成事件的助手进度消息只给下一次增量请求继承。计量最多处理 4,096 个项目和 4 MiB 文字，不能用它授权省略。图前内容、刚加入的文字和图片编码不计为改写后可保护的文字。源码和用户文稿不需要按内容类别单独判断。

所有候选都按最早改写位置比较。以命中概率 p 估算，本轮保留一个 token 的费用为 `20 − 19p`，改写后一个仍须发送的 token 可能损失 `19p`。持续写作时最多再计四轮命中输入。明确回看时将一次可能的取图计入候选。若两组图片仍共存，先估价两组之间可保护的文字，再以完整后缀核算是否值得同时摘录日志并只释放旧组。不能回读时工具文字的可省量为零。省量用原文 UTF-8 字节，传输容量单独用序列化大小。

**兼顾整轮峰值。** [会话计量](../plugin/src/core/cache-feedback.ts)在同一分区内累计成功响应的缓存读和普通输入。改写前缀会中断复用证据，已经计入的费用仍保留。缺报、失效和变更分区重置计量。首图前的 HTTP 文字请求仅计数，不建立图片复用证明。最多查看与暂留轮数相同的近期样本，要求至少两次可比高命中，且其中一次间隔达到写作参考时长两分钟。

当没有日志回读能力，且只有一批已验证的暂留图时，[估价函数](../plugin/src/adapters/codex/screen-cache.ts)比较两种可能。若现在结束，提前释放最多浪费一次图后重算减去节省的携带费。若后续工具轮再次达到上次工作量，等待可能将同一次重算叠加到那轮。按当前新输入与已观察到的工具输出和图片估算两轮差额，只把其中不超过一次重算的部分计入峰值风险。比较的是决策风险，账本始终按实际请求计费。

只在已确认前缀后的普通文字开头考虑提前释放，跳过近期取图、明确看图、已有工具调用、限制工具选择和不完整记录。按本批起点或最近一次识别到的看图轮中较晚的一次重算文字轮数，至少经过两个轮次。正文不匹配、容量紧张、明确撤图等情况仍走原路径。

**为提前结束和立即回看留余量。** [输入差额](../plugin/src/adapters/codex/cache-samples.ts)比较同一请求在改写前后的工具原图和文字，扣除新增说明，取图副本不赚图片额度。仅在确认完整请求按原前缀追加、输入量未缩短时，按连续两次都存在的减少量计入节省，每单位按命中价 1 计。首次改写、重试、连接内增量和回读请求均不赚额度。一般缓存命中只参与已付输入估算。账目只存计数，不存正文。

按普通输入 20、缓存读 1、输出 100 估价。额外开销包括新增输入、可归因于改写的失去复用量乘 19，以及已识别回读的输入和每个回读请求预估 50 个输出 token。先从已付输入中扣除额外开销，最低为零。取余额的五分之一，加上正净节省的一半，合计最多为余额的三分之一，再减去此前已占用额度。预计重算与一次立即取图的合计须同时装入可用额度和前次输入全冷价的一半。只在胜出方案确实撤下目标图且收到有效回执后记入占用。额度仅限制主动提前释放，不能阻止容量应急或授权回读。

上述差额是本地保守估计，无法观察同一时刻未装插件的账单。用[逐轮核价](../spike/src/eval-v20-session-peaks.ts)检查每个停止点，再以[同历史分支](../spike/src/eval-v20-session-forks.ts)实际重放立即回看，检查额外请求和原图内容。

要一起处理的工具文字须位于**本次实际改写的首张合格图片之后**，在已确认共同工具文字范围内，并且早于当前用户轮。仅在普通完整请求、有可用的日志工具且实际改写成功时走此路径。[测量行检查](../plugin/src/adapters/codex/log-rows.ts)只接受有稳定键值列、以数字变化为主的重复输出。保留首尾、少数异形行和近似等差列中的罕见跳变。行数、行长、列数或摘录过多、错误线索、权限冲突或原文不符时放弃主动精简。摘录不保证列出所有异常。

[历史预算](../plugin/src/adapters/codex/history-budget.ts)逐项核对原调用、原始回执、发送位置与文本，按最终可省字节计价。单份至少省 4 KiB，合计至少省 8 KiB。记录只在发送确认后生效，在已有回执上增加摘录方式标志。相同编号按相同方式重放。本次核验可共用一份解压页，不能跨请求复用。首发、容量应急处理和原文读取继续分别校验。

单批截图在连续写作时主动提前退出，要求已有至少两轮未再看图，且当前没有回看信号。首次改写后剩余的工具文字、图后用户文字、助手文稿与调用都进入比较，再预留一次含图片、日志和剩余输入的回读费用。已省的后缀不重复计价。此前已支付的费用不计入未来节省。估算使用固定相对价格，见[协议对照和价格敏感性](../eval/benchmarks/v20-session-wire_CN.md)。

### 完整重发与容量保护

完整请求先核对记录、调用和结果组、图片出现键、内容、类型与可回读性。固定项、错误结果、取回副本和混合媒体都能锁住一组。常规计划保留原始计数和换批指纹。先按原顺序试算最近五组之前的旧截图。仍放不下时，最多枚举其余四组的 15 种非空省略组合，保留最新完整动作。排序先看已有助手记录中的评价或警告和前一状态，再看不同原件数量、组数和新近顺序。记录只影响排序。没有记录时也能执行。图片相同按 MIME 和原始内容摘要判断，不合并编号。预热链接、说明、工具间隔、转义和压缩补图都计入大小。交接材料在普通渲染后加入，仍有可能超过目标。

在本地数据目录的 `selection/replay/` 按任务、轮次与自动选择时点分文件追加首次省略位置、有序动作摘要及可选的压缩边界。不存正文、图片、响应 ID 或工具参数。WS 在 `response.completed` 后确认，HTTP 在 2xx 响应完整转发后确认，后者只代表 HTTP 层完成。新出现的不完整调用不撤销已核实前缀的记录，也不能授权新的省略。核实压缩边界、原调用和图片后，先尝试只调整压缩后的新组。仍放不下时才考虑本轮由 CAM 补回的历史截图。较早的请求不会读到压缩后才作出的决定。已完成轮次的记录只用于复现占位文字，后写的特征和更正仍留在助手回复。回复缺失或已压缩时按可见历史重建。

官方主任务收到上游 HTTP 413 后，`ReplayPressure` 可在 60 秒内给同一轮后续完整 HTTP 请求一个临时大小参考。最多保存 128 个选择摘要及对应的弱引用、位置和数值。旧位置、换轮、选择改变和失效的记录不能继承新限额。同一位置首次被拒后尝试小于上次的请求，第二次在必发图片以外折半预留，第三次及以后尝试只保留必发内容。达到最小组合后继续保留该组合。引擎不发起重试。客户端不再重试、记录失效或最小组合过大仍可失败。见[强制拒收及未知限额回环](../eval/benchmarks/v20-tight-wire_CN.md)。

WS 入口在默认预算下可暂收 32–64 MiB 的完整历史，复用 [HTTP 延迟读取和省略核验](../plugin/src/adapters/codex/request-reader.ts)。每段最多 64 KiB，只有已完整匹配的字段先获得暂时余量。出站前重新核对出现键、调用、部件位置、类型、原件可读和实际替换，扣除压缩后新补发原件。守住 32 MiB 出站上限。显式 `CAM_MAX_BODY_MIB`、预热和增量不使用历史余量。

[原图保留计算器](../plugin/src/core/retention.ts)只给出候选组和成本分解。普通 HTTP、WS 与 MCP 均不传入实验的 `replayUploads`。[隔离回放](../spike/src/eval-v20-upload.ts)从上一次成功发送的上传位置和内容指纹生成候选，按消息整体评估。手动、旁聊、历史不明、压缩和实验生成图路径不启用。临时保留不能作为重复指向，仍参与版本冲突核对。见[参数和局限](../eval/benchmarks/v20-retention_CN.md)。

[请求体读取](../plugin/src/core/engine/request-body.ts)按解码字节计量。可流式处理的 Codex 和 Antigravity Gemini 路径超过 4 MiB 转分块读取，普通预算 256 MiB。其他受管请求以及 Antigravity 分离内联媒体后剩余的 JSON 默认上限均为 128 MiB。配置和限制见[大请求说明](../INSTALL.md#long-screenshot-sessions)。只有仍持有完整原件的缓冲路径才能在改写不安全时回退原字节。超限在本地返回 413，流式处理失败返回 400，不能转发半个请求。

Codex HTTP 主任务只在没有显式上限时多给一份 256 MiB 的历史预算。压缩输入另允许 1 MiB 封装开销。超过 16 MiB 内联图片后，[流式读取器](../plugin/src/adapters/codex/request-reader.ts)对已经读完、可从本地记录按内容回读的字段临时记账，每次先消耗已有空间。整个请求解析后，按本次已核实的历史前缀复查字段位置、出现键、编号、内容摘要、MIME 和原件。只有正常自动省略确实移除的 Base64 可抵扣，包含同轮已整批退出的工具截图。压缩后重新补回的同图不能抵扣，额外补发量也须预留。超额路径不追加交接素材，核验成功后才采集原请求统计。实际出站序列化后再次检查 256 MiB 上限。见[入口、增量和重连实验](../eval/benchmarks/v20-continuity_CN.md)。

<a id="pdf"></a>
### Claude Code 与 PDF

[Claude Mod](../hooks/register.js)登记本进程和会话，配置本机路由。取图前由 `PreToolUse` 尊重现有权限判断，用发起者、工具调用 ID 和参数摘要建立[短时一次性绑定](../plugin/src/adapters/claude/fetch-binding.ts)。[MCP](../plugin/src/mcp-claude.ts)消费绑定后才能取图。清空或切换会话后，启动时的环境变量和模型参数都不能单独证明当前身份。

[Claude 引擎](../plugin/src/adapters/claude/engine.ts)结合记录与请求处理续接和压缩。先核对保留片段，避免给已保留的图再次编号。[缓存标记](../plugin/src/adapters/protocols/anthropic-messages/cache.ts)要计入消息外的标记。只有特定[思考签名错误](../plugin/src/adapters/protocols/anthropic-messages/thinking.ts)触发相应重试，最终可能回到原请求。测试见[签名](../spike/src/claude-thinking.test.ts)与[缓存](../spike/src/claude-cache.test.ts)。

[请求对齐](../plugin/src/adapters/claude/claude-rewrite.ts)按顺序匹配助手文本块和工具标识，遇到失配即停止推进特征记录。核实末条用户输入时限制旧请求的轮次及粘贴图范围，延后统计只传截止位置。文件名依据图片出现时或压缩边界前已知的同图记录，面板可用完整历史。摘要必须匹配开头且能区分压缩边界。同轮截图冻结特征，沿用 Claude 自己的说明位置与标题。见[请求回归](../spike/src/claude-rewrite.test.ts)与[压缩回归](../spike/src/claude-compaction.test.ts)。

区分原始 PDF 和取回页。自动选图可以省略早先读入的原件。两种模式下，只要请求仍包含配对的取页调用和结果标记，[文档改写](../plugin/src/adapters/protocols/anthropic-messages/documents.ts)就会在原结果位置重新注入页面。[页面提取](../plugin/src/core/pdf.ts)失败时由 [Claude PDF 适配器](../plugin/src/adapters/claude/claude-pdfs.ts)回退整份。排查时比较取页当轮和追问时实际发给上游的文档内容。

### 无面板代理、宿主扩展与 SDK

[通用入口](../plugin/src/adapters/protocols/any.ts)检查协议、工具声明及是否允许调用。[核心请求索引](../plugin/src/core/request-index.ts)按平台和会话隔离，按内容编号，取图使用完整引用或可信绑定。它与 Codex 的同名文件职责不同。Antigravity 的[媒体处理](../plugin/src/adapters/protocols/gemini/antigravity-media.ts)单独匹配原生工具调用、完整结果、回复与下一轮提问。路径只供匹配，不由代理读取。

[DeepSeek Harness](../plugin/src/adapters/dsh/) 和 [Hermes](../plugin/src/adapters/hermes/) 使用宿主扩展。自建模型循环走 [SDK](../sdk/README.md)，宿主提供可信的租户、项目、会话和完整历史。管理器过期或重启后用原始记录重建。SDK 的 `handoff()` 提供摘要，与下述桌面交接独立。普通 Chat Completions 缺少通用的图片工具结果格式，兼容网关须由宿主显式启用并实现返回方式。

## 跨客户端交接

[顶层协调](../plugin/src/handoff.ts)核实平台配对、物理项目与本地身份，[原生记录读取](../plugin/src/handoff-native.ts)取得可核验的历史。[核心模块](../plugin/src/core/handoff/)管理引用、匹配、摘要与回执。[通用协议](../plugin/src/adapters/protocols/handoff.ts)和 [Gemini](../plugin/src/adapters/protocols/gemini/handoff.ts)分别处理请求。查不到唯一有效匹配时跳过。发送摘要和发送原图是两步，后者还要验证当轮工具回执。

`cam handoff status` 与 `cam status` 的 `handoffEnabled` 只查全局开关。在实际项目目录用启动器完整路径运行 `handoff status --project` 检查该目录的有效状态。全局关闭优先。关闭项目 A 后，如果客户端单独以 `A/designs` 为工作目录，子目录有独立设置。只打开子目录内的图片不会切换项目。

开关开启后仍要核对两端引擎、身份、实际项目、匹配与回执。旧[交接原型](../spike/prototypes/handoff.ts)不能代表插件行为。现行验证看 `visual-*.test.ts` 和[交接记录](../eval/README_CN.md)。

<a id="updates"></a>
## 安装、更新与本机状态

- [Codex 安装](../plugin/src/adapters/codex/install.ts)管理插件缓存，[setup.ts](../plugin/src/adapters/codex/setup.ts)负责路由与配置。启用后切换供应商会触发有限次重接。更新时[Codex 适配器](../plugin/src/adapters/codex/update.ts)将本项目 GitHub 市场的 `ref` 固定到发布提交，失败时先检查该值是否仍由 CAM 管理。[Claude 适配器](../plugin/src/adapters/claude/update.ts)通过 Claude 插件命令更新，市场引用发布标签。不能把两端的规则互换。
- [路径](../plugin/src/core/paths.ts)统一解析 CAM 数据目录。桌面选择与原始记录分开。无面板代理可在 `platforms/` 下缓存会话索引、原图和引用。[缓存清理](../plugin/src/core/disk-cache.ts)的像素指纹预算不适用于仍有引用的原图。交接索引在 `state/handoff/`，保存本地密钥、开关和核验引用，不复制整份对话或素材库。
- [用量](../plugin/src/core/usage.ts)按本地日记录最近 30 天的汇总。[诊断日志](../plugin/src/core/diagnostic-log.ts)单独轮转。[doctor](../plugin/src/doctor.ts)用于排查安装与运行状态。统计缺失不能当作零，面板估算不能代替实测。
