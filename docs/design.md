# CAM 技术设计

[产品规格](spec.md)定义要保护的行为。这里按请求经过的模块说明实现。链接指向当前工作树。核对发布版可用 `git show <标签>:<路径>` 直接查看对应文件，无需切换分支。下文的测试文件从仓库根目录用 `node --test <文件路径>` 单独运行，完整验证见[测试指南](../spike/README.md)。

## 从问题找到代码

| 从哪里开始排查 | 先看实现 | 最小回归入口 |
| --- | --- | --- |
| 重复读取、正常比较被误判 | [同轮重复读取](#read-loops)、[共用判断](../plugin/src/core/read-loop.ts) | [Codex](../spike/src/read-loop.test.ts)、[Claude](../spike/src/claude-read-loop.test.ts)、[Chat](../spike/src/platform-image-loop.test.ts) |
| 旧音频重复发送、压缩后无法回听 | [对话音频](../plugin/src/adapters/codex/native-audio.ts)、[工具发现](../plugin/src/adapters/codex/history-readers.ts)、[压缩记录](../plugin/src/adapters/codex/native-boundary.ts) | [重放与回听](../spike/src/native-audio.test.ts)、[原件索引](../spike/src/native-audio-index.test.ts) |
| 项目 WAV 和 MP4 的授权、版本与回读 | [项目范围](../plugin/src/adapters/codex/media-scope.ts)、[发送与回执](../plugin/src/adapters/codex/audio-relay.ts) | [项目音频](../spike/src/media-relay.test.ts)、[视频版本](../spike/src/media-video-cycle.test.ts) |
| 预计发送量与完整请求差异过大 | [面板状态](../plugin/src/panel/panel-state.ts)、[历史预算](../plugin/src/adapters/codex/history-budget.ts)、[实际重放](../plugin/src/adapters/codex/replay.ts) | [面板估算](../spike/src/panel-state.test.ts)、[完整 HTTP 请求](../spike/src/native-audio-http.test.ts) |
| 引擎没起来、MCP 找错宿主 | [plugin-server.ts](../plugin/src/plugin-server.ts)、[engine.ts](../plugin/src/engine.ts) | [服务分派](../spike/src/plugin-server.test.ts)、[引擎生命周期](../spike/src/engine.test.ts) |
| 手动取消、固定、同轮截图数量不对 | [selection.ts](../plugin/src/core/selection.ts)、[session.ts](../plugin/src/core/session.ts)、[plan.ts](../plugin/src/core/plan.ts) | [选择](../spike/src/selection.test.ts)、[同轮分组](../spike/src/in-turn.test.ts) |
| Codex 压缩后错图、重试看到后续内容 | [thread-index.ts](../plugin/src/adapters/codex/thread-index.ts)、[request-index.ts](../plugin/src/adapters/codex/request-index.ts)、[recalled.ts](../plugin/src/adapters/codex/recalled.ts) | [请求截断](../spike/src/codex-request-index.test.ts)、[嵌套分叉](../spike/src/codex-nested-forks.test.ts)、[压缩](../spike/src/codex-compaction.test.ts)、[副本与别名](../spike/src/codex-recalled.test.ts) |
| 大图内存、断线或传输退回 HTTP | [proxy.ts](../plugin/src/proxy.ts)、[Codex 请求读取](../plugin/src/adapters/codex/request-reader.ts)、[ws.ts](../plugin/src/adapters/codex/ws.ts) | [大图](../spike/src/codex-large-images.test.ts)、[增量](../spike/src/codex-ws.test.ts)、[帧](../spike/src/ws-frames.test.ts) |
| Claude 续接、取图 | [Claude 索引](../plugin/src/adapters/claude/claude-index.ts)、[会话绑定](../plugin/src/adapters/claude/fetch-binding.ts) | [续接](../spike/src/claude-compaction.test.ts)、[绑定](../spike/src/claude-fetch-binding.test.ts)、[取图](../spike/src/claude-fetch-session.test.ts) |
| Claude 追问时 PDF 页面消失 | [文档改写](../plugin/src/adapters/protocols/anthropic-messages/documents.ts)、[原件与切页](../plugin/src/adapters/claude/claude-pdfs.ts) | [跨轮取页](../spike/src/claude-pdf.test.ts)、[切页](../spike/src/pdf.test.ts) |
| Antigravity 重复上传媒体 | [工具与分组](../plugin/src/adapters/protocols/gemini/antigravity-parts.ts)、[Gemini 媒体](../plugin/src/adapters/protocols/gemini/antigravity-media.ts)、[分块读取](../plugin/src/adapters/protocols/gemini/request-reader.ts) | [媒体规则](../spike/src/antigravity-media.test.ts)、[大请求](../spike/src/antigravity-stream.test.ts)、[身份](../spike/src/antigravity-a1-identity.test.ts)、[24 版对照](../spike/transport/a1-replay.test.ts) |
| 交接开关、项目范围或关闭后清理 | [命令行](../plugin/src/cam.ts)、[目录与开关](../plugin/src/core/handoff/store.ts) | [命令状态](../spike/src/visual-cli.test.ts)、[两对引用](../spike/src/visual-pair-store.test.ts) |
| 跨客户端选稿或回执错误 | [handoff.ts](../plugin/src/handoff.ts)、[范围](../plugin/src/handoff-scope.ts)、[匹配](../plugin/src/core/handoff/match.ts) | [交接](../spike/src/visual-handoff.test.ts)、[回执](../spike/src/visual-receipt.test.ts)、[Gemini](../spike/src/visual-ag-transfer.test.ts) |
| 新会话没接上、选错稿或误判完成 | [同端续接](#review)、[历史重放](../plugin/src/core/review/history.ts) | [原话解析](../spike/src/review-intent.test.ts)、[选稿和反馈](../spike/src/review-reduce.test.ts) |
| 跨端进度不一致、授权或撤回问题 | [项目库](#project-catalog)、[共享协调](../plugin/src/review-sharing.ts) | [四端续接](../spike/src/review-sharing.test.ts)、[并发修改](../spike/src/review-sharing-merge.test.ts)、[SDK](../spike/src/review-sdk.test.ts) |
| 开发安装、换版后旧 MCP 报错 | [安装与引擎](#updates)、[本地市场](../plugin/src/adapters/codex/local-marketplace.ts) | [快照与回滚](../spike/src/local-marketplace.test.ts)、[缓存移除](../spike/src/plugin-server-lifetime.test.ts) |
| 面板找不到图、任务串绑、语言 | [面板状态](../plugin/src/panel/panel-state.ts)、[Codex 绑定](../plugin/src/adapters/codex/binding.ts)、[页面](../plugin/src/panel/panel.html) | [状态](../spike/src/panel-state.test.ts)、[绑定](../spike/src/binding.test.ts)、[语言](../spike/src/panel-language.test.ts) |
| 安装、更新、卸载和统计 | [CLI](../plugin/src/cam.ts)、[Codex 接入](../plugin/src/adapters/codex/setup.ts)、[更新](../plugin/src/core/update.ts)、[用量](../plugin/src/core/usage.ts) | [配置](../spike/src/setup.test.ts)、[更新](../spike/src/update.test.ts)、[恢复](../spike/src/uninstall-upstream.test.ts)、[统计](../spike/src/usage.test.ts) |
| 新平台、协议适配 | [平台注册](../plugin/src/platforms.ts)、[协议翻译](../plugin/src/adapters/protocols/) | [依赖方向](../spike/src/layers.test.ts)、[协议契约](../spike/src/contract.test.ts) |
| 自建宿主切换模型、租户隔离或重启 | [SDK 会话](../sdk/src/index.ts)、[历史解析](../sdk/src/protocol.ts)、[取图结果](../sdk/src/tool.ts) | [跨协议取图与重建](../spike/src/sdk.test.ts)、[协议](../spike/src/sdk-protocol.test.ts)、[工具](../spike/src/sdk-tool.test.ts) |

## 一次请求经过哪些模块

1. 宿主启动 [MCP 服务](../plugin/src/plugin-server.ts)。根据 `CAM_HOST` 加载 [Codex](../plugin/src/mcp-codex.ts)、[Claude](../plugin/src/mcp-claude.ts) 或[无面板处理器](../plugin/src/mcp-core.ts)。服务负责监督本机共享引擎。MCP 提供工具，模型请求由本机代理或宿主扩展处理。
2. [代理](../plugin/src/proxy.ts)辨认平台、协议和[绑定线路](../plugin/src/core/routes.ts)，交给平台适配器。上游地址与请求格式分开判断。自定义地址也要走对应平台的改写，不能按域名猜协议或把失效路由转到默认服务。
3. 适配器根据可核验的请求历史建立索引，读取当前选择，判断能否取回。核心计算哪些位置保留、占位或折叠副本。协议翻译器把动作写回请求副本，维护工具调用配对、消息次序和签名约束。
4. [上游转发](../plugin/src/core/engine/upstream.ts)将结果送到原服务。宿主照常记录回复。后续取图是新的工具调用，必须重新检查会话和权限。用户勾选通过面板单独写入。

<a id="transport"></a>

**共享连接与故障恢复。** HTTP/2 写队列占用整条连接的内存额度。每个请求只提交一个至多 64 KiB 的切片，写完再提交下一片。完整拒绝响应提前结束时可停止剩余上传，断流检查仍然生效。长请求继续使用 PING。见[拥塞、提前拒绝和取消回归](../spike/src/upstream-flow.test.ts)。

**多会话并发。** 常规 Codex HTTP 改写由[工作线程池](../plugin/src/adapters/codex/http-pool.ts)分配，最多两个线程，空闲两分钟后释放。每个请求有独立的消息通道，未确认的正文分块达到 1 MiB 时暂停读取，降到一半以下再继续。只传正文切片和处理所需的本地标识，不传网络凭据。主线程继续管理连接、上传、响应和健康检查。相同会话优先复用已有索引，等待响应头或持有 413 提示时保持分配。两个线程同时忙于计算时，后来的改写仍可能排队。

[工作线程](../plugin/src/adapters/codex/http-worker.ts)负责解压和读取，和主线程共用[流式正文改写](../plugin/src/adapters/codex/http-stream.ts)。历史抵扣核验、选图、序列化和最终硬限检查在同一执行路径完成。流式处理失败时禁止回退原件。主线程复查恢复条件，并只在成功响应转发完成时提交本次选中的[回执](../plugin/src/adapters/codex/replay.ts)。工作线程不持有交接和项目媒体授权。需要这些授权回调的请求、诊断转储和 WebSocket 沿用原处理路径。见[主线程和工作线程对照](../spike/src/codex-http-stream.test.ts)、[并发与 413 隔离测试](../spike/src/codex-http-isolation.test.ts)和[取消及正文边界测试](../spike/src/codex-http-pool.test.ts)。

工作线程首次处理时，网络线程按 64 KiB 分块暂存已读的传输字节，每个请求最多 8 MiB，合计 16 MiB。超过任一预算立即放弃该请求的副本。线程退出或端口意外断开时，若已读前缀完整，优先用另一个现有线程重放前缀再继续读入，最多一次。明确的解析错误、超限、取消和关闭不重做。处理完成后立即释放副本。

扩充线程池失败时复用健康线程。没有可用线程且两次构造都失败时，仅当未开始任何交换、上传流仍完整可读、请求未取消且线程池未关闭，才在主线程按正常流程处理。已经开始交换的请求即使读入零字节也不能走这条路径。无法恢复时返回 503 和 `Retry-After`，不会向上游发送残缺请求。

编码失败时，[代理](../plugin/src/proxy.ts)保留选图后的完整正文，再核对授权和大小，移除压缩头并重算长度。Antigravity 的 Gemini 请求在图片索引读写失败时保留原图，独立核实后仍可省略已读的旧音视频。此时标记 `imagesSkipped`，跳过交接和项目媒体。旧引擎仍持有写入权时保留原请求。缺少内联数据、流式解析失败或大小不合规时拒绝。见[流式回归](../spike/src/antigravity-stream.test.ts)和[项目媒体回归](../spike/src/project-ag-replay.test.ts)。

Codex 读取选择文件、目录、分段页和原件遇到短暂占用或读盘中断时重读一次。旧目录缓存遗漏会话时，按既有限频规则重新查找。分段冲突、原件变动和权限不明时不沿用旧结论。若选择文件无法核实，托管握手转向完整 HTTP。仍无法核实选择或无法安全执行手动排除时返回 `503 cam_selection_unavailable`。见[读取故障回归](../spike/src/codex-verified-history.test.ts)。

[历史索引](../plugin/src/adapters/codex/thread-index.ts)按请求复用已解析的文件页，每次查找仍核验文件状态、分支和严格读取要求。重复的长事件字段按需从原行校验回读。文件追加时检查首尾样本并从完整行边界继续，截断或换文件后重新解析。索引依赖宿主的追加写入约定，首尾抽样无法识别所有中间改写。取图、音频和工具日志仍各自核验原件。每个 JavaScript 运行环境内的可重建缓存共用 256 MiB 估算预算，超预算的文件可保留最多 192 MiB 的完整前缀。此预算不代表进程总内存上限。见[缓存、追加和失效测试](../spike/src/codex-history-cache.test.ts)。

排查停顿时，对照代理日志里的网络线程定时器最大延迟 `loopDelayMs`、处理总时长 `workerMs`（含收包和排队）、解析请求体后的改写时长 `rewriteMs` 和单次写入最长等待 `uploadMaxWaitMs`。连接和流编号仅在当前引擎和对应连接内有效。`uploadWrittenBytes` 统计本机写入回调已完成的字节，不能证明远端已接收。收到响应头前失败也能记录已知的协议、连接复用、上传进度和关闭信息。只看到 HTTP/2 错误码时，重置来源记为 `unknown`。

[Codex 恢复状态](../plugin/src/adapters/codex/recovery.ts)仅用于官方 ChatGPT 主对话的完整 HTTP Responses 请求。连接选择按主对话、目的地和出站代理隔离。响应头前的 HTTP/2 协议重置触发下一次自然请求使用新连接。探测单占，其他并发请求使用独立 HTTP/1.1，旧请求迟到不改变探测结果。新连接再次协议重置或在探测时收到来源不明的取消，暂用独立 HTTP/1.1。正常转发完成后等 30 秒才允许试回新 HTTP/2，复探失败后逐次延至 60、120 秒。备用连接自身断流时最多等 5 秒再试。一次隔离最多五分钟，试用成功后五分钟内仅复用该连接或更新的连接。试用期间保持附件处理。探测不会改写共享协议缓存，完整收到首个响应后才允许其他会话复用新连接。池满时只替换空闲的较早连接。见[上游连接回归](../spike/src/upstream-flow.test.ts)。

其他响应头前的传输失败仍按主对话计数。内部建连重试不另计，取消不计，有效 HTTP 响应打断连续失败。五分钟内连续三次失败后，两分钟内由客户端提交的新请求使用独立 HTTP/1.1 连接。受管 WebSocket 后续输入退回完整 HTTP，正在接收的输出不受影响。恢复分支各自最多记住 128 项。无法确认是否已处理的 POST 不自动重发。

HTTP/2 响应已开始且检测到上游截断时，沿用协议重置后的连接切换。只影响宿主的后续请求，不补写成功结尾。引擎交接的十分钟超时从最近一次 HTTP 正文传输或忙碌的托管 WebSocket 活动算起。见[断流、取消及升级回归](../spike/src/proxy-recovery.test.ts)。托管 WebSocket 建连失败，或在首个上游响应字节和首个任务帧之前失去连接时，向仍在等待的客户端返回 426，启动本会话 60 秒冷却。收到部分响应后不再合成 426，完整握手前仍处理客户端取消。真实上游的拒绝响应仍转发，透明连接行为不变。见[握手回归](../spike/src/proxy-http.test.ts)与[关闭回归](../spike/src/codex-ws-drain.test.ts)。

连接隔离只影响发出请求时的线路选择。先完成选图、取回说明和历史核验，再读取当前隔离状态，避免长时间上传期间状态过期。连接变化记录在本机日志，模型输入与普通请求一致。见[状态回归](../spike/src/codex-recovery.test.ts)与[代理回归](../spike/src/proxy-recovery.test.ts)。

**依赖方向。** `plugin/src/` 顶层负责组装，`core/` 不依赖平台，`panel/` 只依赖核心和同层模块，`adapters/protocols/` 可依赖核心与其他协议模块。平台适配器可依赖自己的模块、协议、核心及面板，不能横向导入其他平台。共同行为优先放核心，宿主身份、文件格式和工具能力保留在适配器。边界由[分层测试](../spike/src/layers.test.ts)执行。

## 选择、历史与原图

桌面端按出现位置保存选择，用内容指纹校验图片。显示编号只在所属会话有意义。自动固定与手动取消分别存储，默认值和用户显式设置分开。[选择文件](../plugin/src/core/selection.ts)通过独立临时文件原子替换。每次核对都读取当前文件，因为连续两次设置可能有相同的大小和修改时间。[Codex 继承](../plugin/src/adapters/codex/selection.ts)与 [Claude 继承](../plugin/src/adapters/claude/selection.ts)各自处理分叉或前序会话。

- [session.ts](../plugin/src/core/session.ts) 的 `autoChoice` 计算候选及待补特征的例外，`inTurnOut` 处理同轮工具图。分组边界来自协议历史。省略范围恰好落在组尾时，下一组完整保留。落在组内时要检查整组退出后是否仍保留足够的图。验证时跑[两端完整请求用例](../spike/src/in-turn.test.ts)，只按张数构造的用例覆盖不到并行分组。
- 宿主已压缩移出的图另用 `canArchiveCompacted` 判断是否只列清单。各端先核对取图声明和当前请求可见的最后一次模型动作。共享规则只接受动作之前、同轮、可替换、未固定的内联图。无需存储“上次发送”的全局状态，重试根据当时的历史前缀重新判断。
- [plan.ts](../plugin/src/core/plan.ts) 按出现位置一次分类，区分原图、仍有相同内容在发的重复项、取回副本。仅在需要查重时建立仍在发送的内容索引和分尺寸的像素索引，按需读取，字节或像素匹配均指向最早的合格原图。自动模式避免引用只在本轮暂时出现的同图。[长历史用例](../spike/src/plan-scale.test.ts)核对描述读取、像素核对次数和重复位置的顺序。
- [words.ts](../plugin/src/core/words.ts) 生成提示，[notes.ts](../plugin/src/core/notes.ts) 从模型回复解析特征、更正和评价。面板、旧占位和压缩清单可能需要不同时间点的记录。对照[特征行测试](../spike/src/notes.test.ts)与[改写快照](../spike/src/rewrite-golden.test.ts)，不能只看最新面板。

### Codex

**取图与分批。** [本地图片计划](../plugin/src/adapters/codex/image-batch.ts)使用索引中的 Base64 长度、实际标签、缺项和 MIME 类型计算响应大小。[标准输入输出服务](../plugin/src/plugin-server.ts)按 JSON-RPC 编号和 UTF-8 换行扣除封装开销，发送前再检查整行。超过 16 MiB 时整次只发有序 `steps`，每步为一组 `ids` 或一项 `tooLarge`。计划本身过长时用 `splitAt` 指出拆分位置。Code Mode 需转发文字和图片，按计划发起新调用。每次都重新检查绑定、选择和原件，分批通知不算交付或比较完成。见[标准输入输出和边界测试](../spike/src/codex-image-batch.test.ts)。

**面板缩略图。** [视区调度](../plugin/src/panel/panel.html)先加载可见行，再预取上下各 200 像素，网格最多三个在途请求。预览优先。宿主误报隐藏时只为实际交互补载可见行。按会话、图片版本与每次预览的对象身份丢弃迟到结果，切换视图后重新计算待取项。临时错误延迟重试一次。缩略图与模型取原图相互独立。[Codex 面板](../plugin/src/adapters/codex/panel.ts)每次复查当前记录，仅在同一线程的每条已解析记录仍为原对象时复用最近的索引，原件仍需回读。网格可缩小 PNG 和[单扫描基线 JPEG](../plugin/src/core/jpeg-thumbnail.ts)。带方向信息、渐进式或不支持的格式经浏览器显示原图。见[网格交互](../spike/src/panel-state.test.ts)和[JPEG 验证](../spike/src/jpeg-thumbnail.test.ts)。

[改写入口](../plugin/src/adapters/codex/engine.ts)通过任务和轮次选择历史。[请求索引](../plugin/src/adapters/codex/request-index.ts)用消息顺序、标识与压缩边界定位本次请求对应的前缀。面板读取完整时间线，普通取图在能定位时截止于对应调用或轮次。分叉时要验证父记录前缀，重试时不能直接使用磁盘上最新的整条时间线。大图按需要读取，避免为比较位置而序列化全部内容。

[子代理取图](../plugin/src/mcp-codex.ts)以宿主的 `thread_id` 定位子线程。`session_id` 可指向根会话，此时要用子线程本地的 `session_meta` 核对所属会话、`thread_spawn` 来源和父线程。嵌套子代理的直接父线程可能与根会话不同。选择和历史截止位置始终按子线程核验。见[历史与取图回归](../spike/src/codex-verified-history.test.ts)。

[旁聊](../plugin/src/adapters/codex/side-chat.ts)没有独立的完整历史。首个请求按连续消息或唯一压缩标记确定继承范围，在选择目录下的 `side-chats/` 仅记录截止位置和索引摘要，空范围也固定。后续请求和 MCP 重新核验同一前缀及当前授权。缺少可核实的范围就拒绝按来源编号取图。见[旁聊测试](../spike/src/codex-side-chat.test.ts)。

自动主任务在首次上传前或第一个含图的完整工具组后插入一条记录与取图说明。四张起的已验证开场上传保留专用文案。共用说明时占位不再逐张重复工具指令。仅在占位中已有相同完整特征、且能核对相邻回复开头的原始记录时，才在出站副本去掉重复行。手动和历史不明路径保留独立说明。HTTP、WebSocket 增量与重建使用同一工具组边界，试验性的生成图回放仍有独立位置控制。

`inTurnTriggers` 复用同轮分批规则，按第一次达到省略条件的结果限制旧占位可读的记录。只用于显示，不参与授权。压缩后改读边界快照。[截图前缀](../spike/src/codex-screenshot-prefix.test.ts)覆盖晚写、更正、缺失回复及重试。[压缩清单](../spike/src/compact-ratings.test.ts)在每图最近三条之前另给较早评价共 1,024 个 UTF-16 代码单元，含标题、换行和遗漏提示。逐图轮流从近到远挑完整记录，再按轮次展示。遇到不安全字段或后续记录截断就停止补该图的更早条目。原位上传、重发原图和 Claude 清单不扩展。

[取回记录](../plugin/src/adapters/codex/recalled.ts)归并可验证的副本和旧编号别名。[Responses 改写](../plugin/src/adapters/protocols/openai-responses/rewrite.ts)配合[截图分组](../plugin/src/adapters/codex/screenshot-groups.ts)补回被压缩的原件或清单，相关回归包括[重新取图](../spike/src/screenshot-refetch.test.ts)和[相似版本](../spike/src/revision-match.test.ts)。模型取图核验宿主给出的任务身份，不能沿用面板切换目标。[生成图省略](../plugin/src/adapters/codex/generated.ts)还需要嵌入宿主提供当轮能力证据。普通代理没有这个实验授权。

[压缩后补图](../plugin/src/adapters/codex/compacted-history.ts)在常规选图之后、容量试算之前按请求计算一次。注册的 Responses 端点、官方 HTTP 和托管 WS 完整输入共用同一判断。索引排除本地生成摘要的助手消息，压缩后的动作还要与实际输入相符。旧图和取回副本各按自己的出现位置判断。仍待交付的副本可以让原图补回。已常规省略的截图无需再次读盘。统计中的 `compacted.resent` 是实际补回的编号，`archivedImages` 记录本次依赖取图能力转为清单或占位的图数。WS 前缀记录工具声明摘要，明确失去取图能力时要求重放。见[完整请求](../spike/src/codex-compaction-resend.test.ts)与[增量重连](../spike/src/codex-ws-compaction-resend.test.ts)。

[取图能力](../plugin/src/adapters/codex/history-readers.ts)检查函数参数或 Code Mode 声明。延迟发现要求能输出图片、有本机读图进程，并且请求里的开发者工具通知链与本次替换历史及其后续记录一致。重建的摘要前通知可以缺少轮次字段，冲突的字段不予采信。只公开命名空间的宿主若另行屏蔽单个函数，代理无法仅凭命名空间识别这一限制。详见[能力回归](../spike/src/codex-compaction-reader.test.ts)。

<a id="transport"></a>
### HTTP、WebSocket 与大请求

[连续截图](../plugin/src/adapters/protocols/openai-responses/screenshot-runs.ts)按已见的调用和结果识别相邻单图操作。连续且编号相邻的无名工具图可缩短标题，仍写明编号、状态、来源、轮次和尺寸。只有同一显式编号范围、同一条完整界面特征且没有评价时才可引用前一条完整特征。后续记录不能把已经发过的占位改成另一组。[回归](../spike/src/codex-feature-runs.test.ts)检查警告前后、迟写、更正、压缩和原图取回。

符合条件的 ChatGPT 官方主任务开启自动选图后可由 CAM 管理一轮 WebSocket。首个完整请求建立前缀，[后续增量](../plugin/src/adapters/codex/ws-input.ts)要与已完成响应、轮次、选择和历史一致。[图片保护](../plugin/src/adapters/codex/ws-images.ts)可以在完整工具组之间插入空消息，不拆并行结果，不缩放原图。同组同尺寸异图或无法核验时改走完整请求。

官方自动主任务的完整 HTTP 请求在身份、轮次、启用状态及历史可核实时，按同一规则重建工具截图组之间的空消息，避免冷启动后丢掉已提交的分组。遇到原生音画等必须走 HTTP 的结果、未知尺寸或同组冲突时停止追加，保留此前的完整组。预算试算计入这些消息，接近硬限时优先保留位置较早的分隔。估算故障时仍可在普通选图的结果上恢复分组。不会把旧连接的响应编号带到新连接上。见[冷启动及大小边界对照](../spike/src/codex-replay.test.ts)和[跨进程回放](../spike/src/engine-guard.test.ts)。

需要改写而无法管理的握手可用 426 促使客户端走 HTTP，未托管连接也可透传。中途失配走[恢复与冷却](../plugin/src/adapters/codex/ws-recovery.ts)，特定换批允许一次核验过的完整重连。排查时区分完整请求、增量、重连和 HTTP 回退。离线复现见[传输验证](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/transport/README_CN.md)。

完整请求和 WS 增量共用[截图换批条件](../plugin/src/adapters/codex/screenshot-groups.ts)。原生视频帧、只有文件编号的引用、单张就装不进取图工具回复的截图不推进换批。仅本次调度使用的索引保持数组、键及别名指向同一出现位置，压缩后仍须按原件校验。重建历史占位的说明截止点时，按每一轮当时能参与换批的图计数。该计算不改变跨轮选择和手动排除。见[超大截图补发](../spike/src/codex-history-replay.test.ts)、[增量边界](../spike/src/codex-ws-input.test.ts)和[跨轮前缀](../spike/src/codex-screenshot-prefix.test.ts)。

`WsPrefix.replayBytes` 从首次完整请求累计可见的增量，`fixedBytes` 从实际出站请求扣除可换批截图的 Base64，随后计入新工具文字、固定图和当轮取回的副本。二者仅用于预判是否主动换连接。最后五组、必带内容或未改写历史已经很大时继续发增量。核对整批是否已省略时，按 `inTurnOut` 给出的压缩前后完整顺序逐一核对出现位置。已经补发原图的位置不计入省略。每个增量仍须验证已完成的响应、选择、来源和工具组。连接状态不保留正文、图片或能在新连接复用的上游响应编号。

[完整请求改写](../plugin/src/adapters/codex/engine.ts)在常规选图、日志与副本折叠、容量应急之间共用自动主任务轮次核验。每个候选使用相同的选择和图片位置，日志试算仅在原位换入纯文字。原始请求和索引中均无图片、取图副本或压缩记录的普通自动任务可跳过图片渲染，仍保留日志处理、用量计数和后续交接。工具结果中实际出现图片才解析图片名称。

[完整重放保护](../plugin/src/adapters/codex/replay.ts)只在已核实的 Codex 自动主任务中工作。入口解码、改写后的完整 JSON 和传输压缩帧分别计量。缓冲 HTTP 和 WS 普通请求先应用已确认的省略。若原文能放下而新增标签使出站超限，从原始输入重新计算大小。压缩补发必须从第一次试算就计入。所有候选都在本机计算，只有选定的结果可以出站。

[重放预算](../plugin/src/adapters/codex/history-budget.ts)依次试算截图、已完成的纯文本日志和过期取图副本。每次按同一个图片渲染器和最终 JSON 复算，只提交胜出方案。日志限独立、顺序完成的指定命令或测试、布局工具，至少 4 KiB。Code Mode 只接受单次透传的受限格式。调用、参数、结果文本及包装形式须与当前可见的本地记录一致，必须已出现下一次完整动作或进入新用户轮次。按本次实际缺口从旧到新替换，错误提示靠后。确认过的日志仍按原编号核验和回读。未知上限按拒收情况另算。

[日志回读](../plugin/src/adapters/codex/tool-logs.ts)、取图与原生音频共用[工具发现与历史隔离](../plugin/src/adapters/codex/history-readers.ts)。每个工具单独检查参数声明。延迟加载时核对执行入口和本地 MCP 存活标记，并从最后一份完整清单起比对请求和原始记录中的开发者通知。启动较晚的工具可以通过新增通知加入，移除、未知变更、缺少完整清单、记录不匹配或超过 64 项通知时不沿用权限。回执按任务和自动选择时点隔离，写入前检查可用性及 4 MiB 上限，只含位置、标识和摘要。确认时点同图片。读取时重新核对主任务、启用状态、调用位置和磁盘上的原文。若磁盘写入在确认时失败或原件后续改变，回读会拒绝。

Code Mode 的日志声明须包含 `id`、`start`、`count` 及可选的 `offset`、`find`，解析时保留取值范围注释中的逗号。每页至多 100 行，按 JSON 转义后的字节数截取，避免切断 UTF-16 代理对。首个命中超出长行的当前页时，向前保留最多 256 个代码单元的上下文，更新起始偏移，续读从实际页尾开始。见[声明、未命中与长行重组测试](../spike/src/codex-log-security.test.ts)。

常规日志缩短后，截图有可能已经能按整批省略。在进一步摘录错误日志前，存在这种可能时额外试算一次完整请求。满足当前目标即保留报错原文，只确认最后采用的方案。

[比较组](../plugin/src/adapters/codex/copy-groups.ts)在原始记录与当前输入之间逐项比对调用、文本、图片位置和内容。直接调用须与有序编号相符，Code Mode 只接受可核对标签的结果或已认定的完整原样转发。相邻取图之间不足五次可核实的其他动作时合成一组，按组末计龄。完整的截图或文字工具动作可以推进，取图、分批通知、并行或不完整的调用不推进。一般满五次才可折叠，组内任一编号反复取回则需十五次。压缩后尚待交付的连续批次一并补发。回执绑定组内所有出现位置和原件摘要，保留旧单张回执的格式。见[分批、撤权与重试](../spike/src/codex-history-replay.test.ts)。

[取图副本排序](../plugin/src/adapters/codex/copy-policy.ts)优先折叠有替代的副本，再按填补本次缺口所需的字节数比较会失去多少不同的原图。收益相同时优先折叠较早取回的组。按累计大小扩大试算范围，首次合适后缩小范围复算。每次重放都要核验当前读图能力，即使已有回执或原图已进入压缩清单。重试旧请求时，同轮后续禁用记录能撤销读取权限，不能据后续记录新授予读取权限。重新取回和显式固定仍有效。见[日志协议回放](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-log-wire_CN.md)和[副本策略对照](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-copy-policy_CN.md)。

[通用选图](../plugin/src/core/session.ts)按轮次、固定项、完整动作组和实际容量作决定。新一轮需要旧图时按编号取回。追问措辞、停顿时长和缓存用量不参与选图。后续文本只按实际大小计入容量。需要缩小历史时，先在普通选择基础上验证每个候选的可回读性，日志只参与容量不足时的试算。旧版本已确认的省略仍按回执处理。

[纯文字跨轮](../plugin/src/adapters/codex/ws-input.ts)只对从首轮开始、已确认单条最终文字、无图无工具调用的前缀生效。保留请求设置与回答摘要，核对相邻结束和启动事件、新一轮上下文、用户原文与选择。不同轮次的响应编号不能跨连接使用。附件、交接和不明顺序回退完整请求。见[客户端回环](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-declarations-host_CN.md)及[增量回归](../spike/src/codex-ws-text.test.ts)。

### 响应计量与 Claude Code 的缓存标记

[转发线路](../plugin/src/proxy-routing.ts)区分旧直连、已核验的官方注册根地址和其他中继。Claude Code 的标记历史按线路、身份、模型和相关设置划分。只在完整交付后发布提示，按发送顺序保留最近四次，较早请求晚完成时不覆盖新的断点。同一消息的后半部分改变时仍可核对先前标记覆盖的内容块。严格签名路径不参考或更新低读取校准。见[完成顺序](../spike/src/proxy-cache-order.test.ts)和[线路回环](../spike/src/proxy-provider-http.test.ts)。

[交付观察](../plugin/src/proxy-cache.ts)在响应确认后一次性读取计量，通用协议仅记本地 `platform-usage`。日志中的平台指适配器，不能推断底层供应商。Gemini 读取直接响应或 App 的 response 封装，使用明确报告的提示、缓存和候选文本计数。候选用量不含另列的思考或工具提示。一个响应内编号矛盾、内容块不配对、缺少必要终态或计数超限时放弃采样。见[模拟上游对照](../spike/src/proxy-platform-usage.test.ts)。

[通用协议轮次](../plugin/src/adapters/protocols/turns.ts)、[工具限制](../plugin/src/adapters/protocols/tool-choice.ts)及[截图分组](../plugin/src/adapters/protocols/screenshots.ts)在代理和 SDK 之间共用。完整调用和结果证明动作组后，交给通用会话模块计算换批位置。首次换批使用明确的轮次编号，后续换轮无需改写原有占位的时间。Gemini 和 Chat 的说明放在首次实际替换处。Hermes 在 Python 端保留显式缓存标记，冻结最后一个签名思考块之前的内容。见[跨协议换批](../spike/src/platform-screenshots.test.ts)、[拆分上传](../spike/src/platform-turns.test.ts)及[进程内插件](../spike/src/hermes.test.ts)。

[历史余量](../plugin/src/request-history.ts)在普通入口预算处筛选已收全的图片字段。最终核验匹配当前会话、原件和可读工具声明，以已收全、实际替换、输出中净减少的出现次数三者的最小值抵扣。相同图片后来再次取回时仍须保留新位置。越限请求仅在核验成功后为后续请求登记新图，签名重试逐个核验，原样转发不能绕过硬限制。见[入站与重试测试](../spike/src/request-history.test.ts)。

普通受管 Codex 主请求可在现有轮转日志留下 `codex-usage` 行。用 `engineId` 和 `id` 对应一次 HTTP 请求或一条连接，WebSocket 另用 `inputSeq` 对应连接内的输入。引擎重启后不能单凭 `id` 关联。只记录可核验的 `inputTokens`、`cachedTokens` 和 `outputTokens` 数值，不记录响应正文或响应编号。HTTP 要求未重试的 200 响应完整转发，WS 核对已发输入及完成事件。计量不改压缩协商，不单独解压响应。预热、缺项、不支持的编码、超限事件及异常请求可能没有样本。只有明确返回零才算零命中。见[计量与选图隔离](../spike/src/proxy-cache-feedback.test.ts)及[响应校验](../spike/src/response-usage.test.ts)。

[计量读取器](../plugin/src/core/engine/response-usage.ts)分别核对 Responses 和 Messages 的计数口径。Responses 的输入已含缓存读取。Messages 的总输入由普通输入、缓存读取、新建缓存三项相加。Claude Code 使用可核实的直接会话响应调整缓存标记。Codex 音频回执可单独记录用量，不用于选图。HTTP 在首个无重试成功响应完整转发后才提交，检查 JSON 或 SSE 的成功终态。编码不受支持、缺项、重复终态、截断或畸形计量均不能作为一次未命中。单个未压缩 JSON 或 SSE 事件至多 512 KiB，SSE 总计最多 8 MiB。超出即停止旁路读取，原响应继续转发。WS 使用与当前请求绑定的完成事件。没有额外服务请求。

[会话内校准](../plugin/src/core/cache-feedback.ts)按本机目录、平台、传输和任务隔离，模型及相关请求设置改变时重建比较链。最多 128 个会话分区，每个保留前一次可比输入的摘要、输入量及至多六条带时间的结论。空闲 30 分钟、时钟回退或缺少数据时不再给出旧判断。不写入磁盘。只使用已经完成的请求，旧回执不能覆盖新位置。

上一次输入至少 2,048 token，已确认前缀完整保留，本次有新增内容且总输入未减小时，使用本次缓存读取量除以上次输入量。比例至少 80% 记为高，至多 20% 记为低。中间值不推动调整。方向反转时先撤销旧判断，两次间隔可比的同向观察才重新启用。短间隔的高命中不能外推到长暂停，长间隔的低命中不能直接用到紧接的请求。比例是局部比较信号，不能替代累计命中率或服务端账单。

[Claude Code](../plugin/src/adapters/claude/engine.ts)复用现有消息摘要，要求真实缓存创建量为正，原来的末块在新请求相同位置有相同 TTL 的显式标记。只有位置不足时，才允许新增且不兼作准备点的历史读标记让位给宿主最后一个写标记。手动选择、交接、缺少写入证据和签名重试保持原路径。见[缓存位置回归](../spike/src/claude-cache-feedback.test.ts)。

### 完整重发与容量保护

完整请求先核对记录、调用和结果组、图片出现键、内容、类型与可回读性。固定项、错误结果、取回副本和混合媒体都能锁住一组。常规计划保留原始计数和换批指纹。先按原顺序试算最近五组之前的旧截图。仍放不下时，[共享排序函数](../plugin/src/core/session.ts)最多枚举其余四组的 15 种非空省略组合，保留最新完整动作。排序先看已有助手记录中的评价或警告和前一状态，再看不同原件数量、组数和新近顺序。记录只影响排序。没有记录时也能执行。图片相同按 MIME 和原始内容摘要判断，不合并编号。预热链接、说明、工具间隔、转义和压缩补图都计入大小。交接材料在普通渲染后加入，仍有可能超过目标。

在本地数据目录的 `selection/replay/` 按任务、轮次与自动选择时点分文件追加首次省略位置、有序动作摘要及可选的压缩边界。不存正文、图片、响应 ID 或工具参数。WS 在 `response.completed` 后确认，HTTP 在 2xx 响应完整转发后确认，后者只代表 HTTP 层完成。新出现的不完整调用不撤销已核实前缀的记录，也不能授权新的省略。核实压缩边界、原调用和图片后，先尝试只调整压缩后的新组。仍放不下时才考虑本轮由 CAM 补回的历史截图。较早的请求不会读到压缩后才作出的决定。已完成轮次的记录只用于复现占位文字，后写的特征和更正仍留在助手回复。回复缺失或已压缩时按可见历史重建。

官方主任务收到上游 HTTP 413 后，`ReplayPressure` 可在 60 秒内给同一轮后续完整 HTTP 请求一个临时大小参考。最多保存 128 个选择摘要及对应的弱引用、位置和数值。旧位置、换轮、选择改变和失效的记录不能继承新限额。同一位置首次被拒后尝试小于上次的请求，第二次在必发图片以外折半预留，第三次及以后尝试只保留必发内容。若目标无解，仅在同一位置有拒收记录时，可采用比本次常规方案更小且满足 HTTP 硬上限的最小可核实组合。外层元数据略增时仍能保留精简结果。引擎不发起重试。客户端不再重试、记录失效或最小组合过大仍可失败。见[压力回归](../spike/src/codex-replay-pressure.test.ts)和[强制拒收及未知限额回环](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-tight-wire_CN.md)。

WS 入口在默认预算下可暂收 32–64 MiB 的完整历史，复用 [HTTP 延迟读取和省略核验](../plugin/src/adapters/codex/request-reader.ts)。每段最多 64 KiB，只有已完整匹配的字段先获得暂时余量。出站前重新核对出现键、调用、部件位置、类型、原件可读和实际替换，扣除压缩后新补发原件。守住 32 MiB 出站上限。显式 `CAM_MAX_BODY_MIB`、预热和增量不使用历史余量。

[原图保留计算器](../spike/src/eval-v20-retention.ts)只给出候选组和成本分解。普通 HTTP、WS 与 MCP 均不传入实验的 `replayUploads`。[隔离回放](../spike/src/eval-v20-upload.ts)从上一次成功发送的上传位置和内容指纹生成候选，按消息整体评估。手动、旁聊、历史不明、压缩和实验生成图路径不启用。临时保留不能作为重复指向，仍参与版本冲突核对。见[参数和局限](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-retention_CN.md)。

[请求体读取](../plugin/src/core/engine/request-body.ts)按解码字节计量。可流式处理的 Codex 和 Antigravity Gemini 路径超过 4 MiB 转分块读取，普通预算 256 MiB。其他受管请求以及 Antigravity 分离内联媒体后剩余的 JSON 默认上限均为 128 MiB。配置和限制见[大请求说明](../INSTALL.md#long-screenshot-sessions)。Codex HTTP 通过 JSON 解析器提供的原始数字文本保留超出安全范围的整数，缓冲路径只在发现大整数时重新解析。可选重放规划失败时可按普通选图重做，历史抵扣仍须完整核验。只有仍持有完整原件且无需手动排除的缓冲路径才能回退原字节。超限在本地返回 413，流式正文无法安全解析时返回 400，不能转发半个请求。

Codex 超出普通入口预算时，可在核验过的音频位置替换已使用且支持回听的片段。只有净节省为正时才采用。清单先预留大小，在图片位置核验后插入。每次候选试算同时检查最终大小和已核实图片的抵扣额。仅最终核验能批准请求，音频节省不参与抵扣。见[跨预算音频回归](../spike/src/codex-large-audio.test.ts)。

Codex HTTP 主任务只在没有显式上限时多给一份 256 MiB 的历史预算。压缩输入另允许 1 MiB 封装开销。超过 16 MiB 内联图片后，[流式读取器](../plugin/src/adapters/codex/request-reader.ts)对已经读完、可从本地记录按内容回读的字段临时记账，每次先消耗已有空间。整个请求解析后，按本次已核实的历史前缀复查字段位置、出现键、编号、内容摘要、MIME 和原件。只有正常自动省略确实移除的 Base64 可抵扣，包含同轮已整批退出的工具截图。压缩后重新补回的同图不能抵扣，额外补发量也须预留。超额路径不追加交接素材，核验成功后才采集原请求统计。实际出站序列化后再次检查 256 MiB 上限。见[入口、增量和重连实验](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/benchmarks/v20-continuity_CN.md)。

[图片改写](../plugin/src/adapters/codex/engine.ts)在筛选独立图片前保留完整的图片列表和历史索引。入口试算和最终核验都用完整列表核对已记账的字段。原生视频及音画混合结果中的画面参与核对，但不提供抵扣。[重放规划](../plugin/src/adapters/codex/replay.ts)用完整记录逐项匹配工具调用和结果，锁定含受保护画面的并行动作组。仅含受保护画面的动作不推进截图窗口。见[混合结果与独立截图回归](../spike/src/codex-large-audio.test.ts)和[抵扣边界测试](../spike/src/codex-ingress.test.ts)。

首次查历史时也核对之前缓冲的图片摘要，保留其内存原字节。完整 HTTP 请求的正常重放目标若无法容纳必发内容，只有已通过匹配但实际抵扣不足的候选才可在 HTTP 上限内重新规划一次。沿用同一份历史、用户选择和原件校验。其他核验错误直接拒绝。无需抵扣的主请求在重放优化异常时可按常规选图重做。只有最终候选的回执能进入发送流程。见[候选回退测试](../spike/src/codex-replay.test.ts)。

<a id="pdf"></a>
### Claude Code 与 PDF

[Claude Mod](../hooks/register.js)登记本进程和会话，配置本机路由。取图前由 `PreToolUse` 尊重现有权限判断，用发起者、工具调用 ID 和参数摘要建立[短时一次性绑定](../plugin/src/adapters/claude/fetch-binding.ts)。[MCP](../plugin/src/mcp-claude.ts)消费绑定后才能取图。清空或切换会话后，启动时的环境变量和模型参数都不能单独证明当前身份。

[Claude 引擎](../plugin/src/adapters/claude/engine.ts)结合记录与请求处理续接和压缩。先核对保留片段，避免给已保留的图再次编号。[缓存标记](../plugin/src/adapters/protocols/anthropic-messages/cache.ts)要计入消息外的标记。只有特定[思考签名错误](../plugin/src/adapters/protocols/anthropic-messages/thinking.ts)触发相应重试，最终可能回到原请求。测试见[签名](../spike/src/claude-thinking.test.ts)与[缓存](../spike/src/claude-cache.test.ts)。

[请求对齐](../plugin/src/adapters/claude/claude-rewrite.ts)按顺序匹配助手文本块和工具标识，遇到失配即停止推进特征记录。核实末条用户输入时限制旧请求的轮次及粘贴图范围，延后统计只传截止位置。文件名依据图片出现时或压缩边界前已知的同图记录，面板可用完整历史。摘要必须匹配开头且能区分压缩边界。同轮截图冻结特征，沿用 Claude 自己的说明位置与标题。见[请求回归](../spike/src/claude-rewrite.test.ts)与[压缩回归](../spike/src/claude-compaction.test.ts)。

[Claude 记录](../plugin/src/adapters/claude/claude-index.ts)按助手消息 ID 识别同一回复的并行调用。只有匹配到的后续模型动作才能让已移出的原图退出。重试仅有摘要及宿主提醒的请求时，使用摘要所在轮次。延迟读图还需可直接使用的 ToolSearch。若本轮刚取回上轮原图就发生压缩，须核对调用、参数、成功结果、编号、媒体类型与内容摘要才能补发该图。

区分原始 PDF 和取回页。自动选图可以省略早先读入的原件。两种模式下，只要请求仍包含配对的取页调用和结果标记，[文档改写](../plugin/src/adapters/protocols/anthropic-messages/documents.ts)就会在原结果位置重新注入页面。[页面提取](../plugin/src/core/pdf.ts)失败时由 [Claude PDF 适配器](../plugin/src/adapters/claude/claude-pdfs.ts)回退整份。排查时比较取页当轮和追问时实际发给上游的文档内容。

### 无面板代理、宿主扩展与 SDK

[通用入口](../plugin/src/adapters/protocols/any.ts)检查协议、工具声明及是否允许调用。[核心请求索引](../plugin/src/core/request-index.ts)按平台和会话隔离，按内容编号，取图使用完整引用或可信绑定。它与 Codex 的同名文件职责不同。Antigravity 的[媒体处理](../plugin/src/adapters/protocols/gemini/antigravity-media.ts)单独匹配原生工具调用、完整结果、回复与下一轮提问。路径只供匹配，不由代理读取。

[DeepSeek Harness](../plugin/src/adapters/dsh/) 和 [Hermes](../plugin/src/adapters/hermes/) 使用宿主扩展。自建模型循环走 [SDK](../sdk/README.md)，宿主提供可信的租户、项目、会话和完整历史。管理器过期或重启后用原始记录重建。SDK 的 `handoff()` 提供摘要，与下述桌面交接独立。普通 Chat Completions 缺少通用的图片工具结果格式，兼容网关须由宿主显式启用并实现返回方式。

### Antigravity App 原生媒体

图片和 `read_file` 分别核对声明、调用模式及允许名单。已知调用外层的签名原样传递。带签名、范围、未结束或包含多种媒体的工具结果保留原样，普通图片索引和临时取图恢复都执行这项检查。受保护的图片不计入普通受管图片数量。已验证的跨端 PNG 回执仍走独立流程。缓冲请求在准备交接及普通改写前检查重复 JSON 键，分块入口在解析时验证。未知调用或结果的字段拼法可能改变配对和轮次，跳过该请求的处理。

同轮保留全部 MP3 和 MP4。完成回复后出现新提问，才检查历史中的完整读取。只用路径匹配本次历史中的调用，比较 MIME、内容和视频处理层。重读失败、同名换版或多个路径参数冲突时保留相关原件。命中分块标记还需要读取器持有对应的原始负载。原生媒体省略不创建新版本，也不授予跨端访问。见 [A1 的实际恢复来源](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/retrieval/antigravity-a1_CN.md)。

<a id="read-loops"></a>
## 同轮重复读取

[共用判断](../plugin/src/core/read-loop.ts)只比较候选组与前面最多六组的顺序，触发条件见[规格](spec.md#read-loops)。各入口分别核验实际结果，不能拿其他宿主的记录、相同路径或一次请求重试凑次数。

- **Codex 对话内读取**。[请求索引](../plugin/src/adapters/codex/request-index.ts)定位本轮调用，遇到用户或助手消息、压缩时更新边界。[MCP](../plugin/src/mcp-codex.ts)先核验原件和权限，再由[读取记录](../plugin/src/adapters/codex/read-guard.ts)按调用和参数摘要区分重试。跨执行时核对 Code Mode 脚本、调用顺序和完整结果。图片允许只按序转发全部原图。缺项、夹带其他观察或丢弃结果都不能证明已返回整组。同一脚本的后续参数可能动态变化，只逐项处理与此前序列相同的前缀。单次执行内部的独立保护从第七次子调用起判断。进程内只留有限的摘要，重启或淘汰后不沿用计数。
- **同一段的不同编号**。整段回听产生的新编号只有在来源唯一、实际结果与原调用可核对时才沿用原来的计数。两个静音区间即使字节相同，也保留各自的区间身份。
- **Codex 项目片段**。[引擎](../plugin/src/adapters/codex/media-loop.ts)核对同一租约范围内的宿主动作、回执位置和成功发送记录，只有已确认交付的组参与判断。工作线程核验当前文件或历史版本后，音频按实际采样区间比较，命中则在写入回执前回滚。视频按实际页范围、帧数、音轨、下一页偏移和游标比较，命中时跳过画面和音轨的渲染。同路径覆盖后可读取新版。继续请求同一循环内的片段仍可返回重复状态。见[发送确认与换版测试](../spike/src/media-relay.test.ts)和[视频翻页测试](../spike/src/media-video-cycle.test.ts)。
- **Claude Code**。[发送前检查](../plugin/src/adapters/claude/read-loop.ts)在正常选图和 PDF 展开后逐对匹配串行调用及结果。图片核对本轮副本、编号、类型和内容，PDF 核对取页标记、页码参数和实际文档字节。只替换仍有相同内容在场的重复副本，保留缓存标记并更新发送统计。
- **通用 Chat Completions**。[取图检查](../plugin/src/adapters/protocols/openai-chat/image-loop.ts)逐段处理连续、未经改写的单次调用和结果对。无关动作只重置后续比较，已核验的折叠结果保持原位。核实工具声明、唯一调用 ID、完整引用、标签及本地原图字节。客户端去重后补回的图不作交付证据。[通用入口](../plugin/src/adapters/protocols/any.ts)另行修正旧轮 Chat 去重提示和 Antigravity 的外置图片提示，避免让模型误以为本次已附图。见[平台回归](../spike/src/platforms.test.ts)。

## 对话音频的省略和回听

HTTP、完整 WebSocket 请求和 MCP 回听共用[主任务身份检查](../plugin/src/adapters/codex/native-boundary.ts)。普通输入、编辑消息和恢复中断任务分别对应 `composer`、`edit_user_message` 与 `resume_interrupted_task`。旧客户端缺少该字段时仍按其余身份信息核验，其他明确的触发类型不启用。见 [HTTP 回放](../spike/src/native-audio-http.test.ts)、[压缩后恢复](../spike/src/native-audio.test.ts)和[回听权限](../spike/src/native-reader.test.ts)。

恢复首个请求可能没有用户消息。此时用本轮启动时的开发者消息和配置更新核对请求末尾，确认该轮已启用 CAM。工具声明只补入回听能力核验所用的临时视图。启动记录不推进音频位置，也不能证明最新结果已经发过。缺少匹配记录时保留原声。

[原件校验与按帧截取](../plugin/src/core/media/native-source.ts)和[引用规划](../plugin/src/core/media/native-replay.ts)不依赖供应商、模型名或缓存价格。适配器负责说明本次工具能力、哪些片段仍在输入里，以及是否已推进到下一次模型动作。首次出现、同一输入重试和重新回听保留声音。有可靠回读来源后才允许退出。原件不另建副本。WAV 支持 PCM 和浮点，允许管道写出的双未知长度标记。完整返回保留原始字节，区间按采样时间取左闭右开范围。MP3 校验帧链，仅整段返回。

[Codex 适配器](../plugin/src/adapters/codex/native-audio.ts)按原始消息、工具调用和结果位置对齐同一组的文字与音频。完整请求先核对同一任务内的后续模型动作，才替换仍在请求中的旧音频。历史继续不保证模型听懂。签名、混合组、重复调用键或无法核对的内容不拆分。编号绑定自动选择时期、原始行位置、片段位置、所属记录、类型及内容摘要。取回时限制到当前调用之前，按原始行重新核验，不从输入参数取路径。

同轮末尾连续返回的音频按工具结果分组。每段都能按规范化 MIME 和原始字节摘要匹配到此前核验过的音频，才算整组重复回听。内容匹配不合并编号，也不授予回读权限。新片段、非音频结果、无法核验的调用或结果、用户或助手消息都会中断比较。比较不跨轮或跨压缩边界。

从最新结果向前选，较早组只要有一段与已选内容相同就整组跳过。[音频请求改写](../plugin/src/adapters/codex/native-wire.ts)先给出只保留必需原声的输入。[引擎](../plugin/src/adapters/codex/engine.ts)计入音频清单、图片和日志后，只用剩余预算额外保留最多两组，合计不超过 8 MiB 原始音频字节。空间不足时先放弃较早组。只在请求原位置保留音频，不补回已移出的片段。占位和清单按最终输入标注是否附有相同原声，清单序号只用于指明重复项。其他工具返回的原声也参与内容比对，不计为 CAM 回听调用。

[压缩位置](../plugin/src/adapters/protocols/openai-responses/compaction.ts)由两类显式标记或请求索引核实的本地摘要确定。音频清单的 JSON 字节和分隔符在试算图片、日志前预留，实际清单在完成位置核验后插入。[音频历史](../plugin/src/adapters/codex/native-boundary.ts)区分摘要标记和宿主仅裁掉部分音频的历史。后者核对保留序列和原始记录末项。压缩重建的工具声明与对应的替换历史核对，编号始终沿用原始记录。单独的压缩任务缺少本轮设置时，只在可验证上一轮已完成且允许回读、当前工具仍然可用时缩短输入。原生音频进入受管 WS 时沿用完整 HTTP 回退。已只剩清单的完整 WS 请求可以附上编号，增量不重发清单。

适配器能力决定范围。Codex 原生回听只处理现有对话内的内联内容。Gemini 的原生文件重读依赖宿主路径和版本检查，沿用上文规则。其他宿主须能提供自己的原件、任务隔离、回读工具和内容编码，才可复用省略策略。见[合成验证](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/retrieval/native-audio_CN.md)。

## Codex 项目音频的本地准备

[本机控制入口](../plugin/src/adapters/codex/media-control.ts)使用[会话证据](../plugin/src/adapters/codex/media-scope.ts)核对主任务、配置目录和账号，只有交互确认可建立授权。读取前要求上一份可信请求提供的授权代次、当前主线程和唯一调用项一致。[准备接口](../plugin/src/adapters/codex/media.ts)将当前轮次、历史截止、内外调用 ID、模型、路线和引擎代次与回执一起绑定，在事务提交前再次核对宿主记录。适配器不接受模型提供身份。后续的代理展开仍须独立检查结果位置、当前权限和发送能力。

[来源](../plugin/src/core/media/source.ts)固定物理项目，Windows 通过[本机句柄](../plugin/src/core/media/windows-reader.ts)逐级打开相对路径，核对真实路径、卷、文件身份及链接数，拒绝共享写入。优先使用系统盘标准安装位置的 PowerShell 7 编译同一读取器。该位置没有安装时使用 Windows PowerShell。两者均不从 PATH 查找，编译或读取失败时停止本次读取。仅在明确读取当前文件时走此路径。[WAV](../plugin/src/core/media/wav.ts)按 PCM 采样帧解析半开区间，整份安全原件保留字节，非必要块不随片段发送。内部保存的整份原件仍可能含原文件元数据。

[版本库](../plugin/src/core/media/store.ts)使用[独立 SQLite 数据库](../plugin/src/core/media/database.ts)，按授权、主任务和历史分支隔离。读取不持有写锁。新内容、版本、组内出现和回执在一次事务内发布。内容按摘要去重，连续 A → B → A 对应三个修订和两份内容。版本和回执都校验其对应记录，旧版缺失时不打开现路径补位。清理先单独提交撤权，再删除记录。原件配额与请求发送窗口互相独立。[跨媒体图片视图实验](../spike/src/media-images.ts)只从既有请求索引派生，不写入音频库。

[同名覆盖、恢复与故障验证](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/retrieval/codex-c2_CN.md)。

### 受控试听的实际发送

有有效项目授权时，Codex MCP 在列出工具时注册 `cam_listen`。发现记录和短期密钥由[当前 MCP 进程](../plugin/src/adapters/codex/audio-announcement.ts)保管。引擎仅在官方 Astra 主线程、自动模式、可用的工具声明、有效项目和音频需求都能核实时加入试听指引。其他已授权项目的工具清单不构成当前项目的文件权限。

[本机 RPC](../plugin/src/audio-rpc.ts)用两次同连接请求验证进程、时效和请求身份。引擎在[单独的工作线程](../plugin/src/adapters/codex/audio-worker.ts)准备 WAV。工具返回带修订顺序的文字回执，明确本身没有声音。[代理](../plugin/src/adapters/codex/audio-relay.ts)只持有当前轮已签发的组，按宿主记录、原请求和改写后的请求三方[核对调用与输出](../plugin/src/adapters/codex/media-wire.ts)。完整与分块 HTTP 共用此步骤。容量按照原图和日志处理完成后的正文核算，编码后再次核验在途请求、权限和历史。作用域变化时丢弃音频展开。

受管 WS 在写入需要试听的首个输入或增量前触发线程级拒绝，沿用原 426 恢复路径。C3 不对 WS 直接注入音频。换轮后保留文字，重新请求时核对授权并在新结果位置读取。见[真实创作实测](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/retrieval/codex-c3_CN.md)。

首个请求尚无回执时也要检查改写前后的输入。已有冲突的音频、视频或文件时，不添加受控读取指引，不启用新的读取权限。HTTP 可在能核实的原回执位置说明本次未交付，WS 实验跳过这次展开。见[冲突与回执测试](../spike/src/media-wire.test.ts)。

调用端检查参数组合，工作线程只通过[限定的反馈码](../plugin/src/core/media/feedback.ts)传递可纠正的范围、音轨或分页问题。RPC 校验反馈后返回对应提示，不传递底层异常原文。准备时限分别为音频 20 秒、视频 55 秒，调用端另留握手时间。见[音频 RPC](../spike/src/media-rpc.test.ts)和[视频 RPC](../spike/src/media-video-rpc.test.ts)。

### 同轮重放与确认

[试听计划](../plugin/src/adapters/codex/media-wire.ts)先核对原始、已改写及宿主记录的工具位置，按真实 WAV 长度、JSON 包装和采样量给每个完整组定价。图片、日志和交接先执行原有规则。音频仅用剩余容量。HTTP 重放目标约束可退出的旧组，首发和受保护组仍受实际请求上限及本地 64 MiB 解码预算限制。比较组不拆分。即使某个分组本身无法容纳也不替换成降质试听。

[保留规则](../plugin/src/core/media/window.ts)默认满 10 留 2，另保留有效的多片段对比。容量不足优先退出早期可恢复组。只有新结果到达才推进常规批次，普通文字步骤和同一结果重试不递增。首次退出重验快照。旧位置标明先前确实附过音频，回听只在新位置追加。过期票不确认，也不阻塞后续有效组。按线程、轮次、项目、授权代次和历史分支隔离，批次状态只保存在引擎内存里。

发送前核对租约，随后由[响应观察器](../plugin/src/core/engine/audio-completion.ts)独立检查终态。HTTP 200、完整成功事件和客户端转发完成共同确认。缺少 Content-Type 时只接受有相同响应 ID 的开始及成功结束事件流。损坏、失败、迟到和中断都不能推进计划。无法确认时保守重复。缓存用量可缺失，试听结果不训练图片缓存策略。见[C4 对照及局限](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/retrieval/codex-c4_CN.md)。

### WebSocket 音频增量实验

默认仍让 Codex 通过完整 HTTP 传送受控音频。[C5](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/retrieval/codex-c5_CN.md)用隔离进程验证实际 [WS 桥](../plugin/src/adapters/codex/ws.ts)。[增量展开](../plugin/src/adapters/codex/audio-ws.ts)和完整 HTTP 共用回执位置校验、授权与 WAV 快照。预热无任务数据。首次完整请求带一次指引。后续增量匹配上一响应、工具调用摘要、当前结果及可信历史，仅在新结果位置附本次原声。常规 10 组边界不打断有效增量。新比较中指定重听的旧版仍是必需片段。

[引擎租约](../plugin/src/adapters/codex/audio-relay.ts)区分历史已交付与当前连接仍在场。应用已有线程、选择、图像、工具顺序及历史边界校验，再核对模型和请求设置、工具清单、授权代次与前缀摘要。重新建立连接或切回 HTTP 时只接收独立完整请求，以当下可验证的授权和原始操作重算。原生音视频、跨轮继承和不明确的比较不走该实验路径。

每帧检查实际 JSON 与编码负载，累计计算在场音频的解码预算。仅在成功终态帧已写给客户端后发布音频继承记录。取消、冲突或写入失败使旧计划失效。使用量仅记录可核实的输入及缓存读取数，缺测保留为空。无论缓存信号如何，均不改变明示回听、图片选择或授权。

### 视频与面板

[视频库](../plugin/src/core/media/video-store.ts)复用本地项目句柄核验，采用独立授权、版本和配额。按内容复用同线程的原片字节，同一文件内容未变时沿用修订号。面板按实际主任务身份和本地历史界限取数，不接受请求参数提供的线程或授权。[本地预览](../plugin/src/adapters/codex/video-panel.ts)在工作线程运行，仅向应用返回数据，不把片名、原片、预览或版本清单写入模型消息。

[原生结构识别](../plugin/src/adapters/codex/video-native.ts)按类型、工具名、结果配对和媒体结构阻止自动拆分。旧图号和用户明确排除保持可用。普通图片和声音的独立调用只有在记录和输出顺序均可核对时沿用原有策略。没有视频权限时不据文件名或引用推断可读性。

[Codex 面板](../plugin/src/adapters/codex/panel.ts)复用历史索引中的 `nativeVideoKeys`，按图片出现位置区分组内帧和内容相同的独立截图。[面板状态](../plugin/src/panel/panel-state.ts)只在自动模式将仍在场的组内帧计为不可单独替换，不写入固定项。估算以上次完整输入的解码字节为基准，加减新增和移出的图片数据，再扣除预计可省略的部分。仅在下次请求中出现的分组信息、按需取回和其他正文变化无法提前计入。见[面板回归](../spike/src/panel-state.test.ts)。

[离线片段试验](../plugin/src/adapters/codex/video-group.ts)通过独立工具发布与认证域接入已有请求调度。按[容器和时间轴](../plugin/src/core/media/video-decode.ts)确定连续帧、方向、音轨开始位置与半开采样区间。游标绑定版本、区间、模式、轨道与下一帧偏移。原片保存在库中，面向模型的帧与音频只在当前租约内暂存。每次比较作为完整组计费，除字节和音频量外还核算帧数、像素及 WS 已继承内容。失去有效权限或剩余预算不足时不自动替换为低清代理、静音画面或不同版本。见[C6 对照与边界](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/retrieval/codex-c6_CN.md)。

视频比较先按显式指定的每页帧数上限预留实际可读的帧，再为其余含画面的片段各留一帧。整组最多 64 帧、6400 万像素，剩余容量按顺序逐轮分配给未指定上限的片段，每段最多 8 帧。放不下时返回页面过大的提示。按下一帧的实际时间切分原声。原请求省略的字段在续页时继续省略，不能用页面显示的舍入时间或自动选中的音轨补填。见[预算分配](../spike/src/media-video-decode.test.ts)与[变帧率和 4K 对比](../spike/src/media-video-cycle.test.ts)。

<a id="review"></a>
## 同端续接改稿

[桌面协调](../plugin/src/review.ts)在自动选图和交接开启时处理主会话。新轮次需要完整请求，增量或重试不能自行寻找另一个来源。先核对原生记录中的用户轮次、正文和上传顺序，再按实际项目、客户端配置目录和账号确定身份。模型不能指定要打开的旧会话。

1. **建立图片顺序。** [Codex](../plugin/src/adapters/codex/review-source.ts)核对[原生事件](../plugin/src/adapters/codex/review-rollout.ts)、工具回执和完成标志。[Claude 与 Gemini](../plugin/src/review-native.ts)核对上传、原生读取和对应的用户步骤。不可用的图保留序号，取回副本不另编号。见 [Codex 来源](../spike/src/review-codex-source.test.ts)和[其他两端](../spike/src/review-native.test.ts)。
2. **选择作品。** [路由](../plugin/src/core/review/route.ts)区分本轮接话、跨会话追问、另起任务和私密边界。新会话不能只凭“第二个”或“还剩什么”搜索其他会话。切换话题后要有明确的画面线索，跨会话匹配还要能确定具体作品。[意图解析](../plugin/src/core/review/intent.ts)分开处理用户原话和助手报告。
3. **重放变更。** [索引](../plugin/src/core/review/index.ts)在 `state/handoff/<项目标识>.review.json` 中保存签名、轮次定位、修订和各会话见过的修订号，不写入原话、路径和像素。每项目最多保留 32 组，每组最多 80 条轮次引用。最后一次记录变更后七天失效，查询和关联接收会话不延长期限。[重放](../plugin/src/core/review/history.ts)逐条复核原记录，发现遗漏的后续改选时放弃旧结论。过期修订上的编辑标记冲突，不能覆盖已知决定。
4. **还原进度。** [选稿](../plugin/src/core/review/reduce.ts)区分明确选择 `choice` 和当前讨论对象 `focus`。[反馈](../plugin/src/core/review/reconcile.ts)按来源版次和条目追踪未处理、待核对、用户确认和撤回。[评价与保留要求](../plugin/src/core/review/remarks.ts)作为 `remarks` 单列。用户只报告完成数量时，`reported` 记录该稿的数量，未撤回条目标为 `unknown`。这两类补充信息仅用于同端摘要。
5. **生成摘要。** [摘要](../plugin/src/core/review/brief.ts)上限 8 KiB，先省去已确认或撤回项，仍超限则跳过。需要核对时只为选稿、讨论对象和未结反馈涉及的图片提供当轮引用，最多 8 张。

**新会话首句只报进度时**，若未指明作品且没有上传、提问或选稿，`progressReport()` 要求按内容说明哪些已完成、哪些仍未完成，两类都要有。`matchesReport()` 要求每条分别命中同一选定稿上不同的有效条目，讨论对象仍是该稿。只能续记唯一匹配且没有共享修订记录的稿件。此路径更新同端索引，不触发取图或发布。

## 跨客户端交接

[顶层协调](../plugin/src/handoff.ts)核实平台配对、物理项目与本地身份，[原生记录读取](../plugin/src/handoff-native.ts)取得可核验的历史。[核心模块](../plugin/src/core/handoff/)管理引用、匹配、摘要与回执。[通用协议](../plugin/src/adapters/protocols/handoff.ts)和 [Gemini](../plugin/src/adapters/protocols/gemini/handoff.ts)分别处理请求。查不到唯一有效匹配时跳过。发送摘要和发送原图是两步，后者还要验证当轮工具回执。

`cam handoff status` 与 `cam status` 的 `handoffEnabled` 只查全局开关。在实际项目目录用启动器完整路径运行 `handoff status --project` 检查该目录的有效状态。全局关闭优先。关闭项目 A 后，如果客户端单独以 `A/designs` 为工作目录，子目录有独立设置。只打开子目录内的图片不会切换项目。

**同轮只选一个来源。** `Handoff.combine()` 让改稿续接与原有 PNG 交接分别核对同一份未改写请求。两者都有结果时，已匹配的项目共享摘要优先于 PNG 交接，PNG 交接优先于同端摘要。这样对端回传的改选可以覆盖源会话原来的选择。丢弃未采用路径的当轮授权，避免重试时串用回执。共享摘要中的取图依据是项目版本 ID，须另走项目工具。

同端及两对 PNG 交接都通过 `cam_view_image` 取图。取图前重新校验身份、来源、当前修订和工具回执。[引用读取](../plugin/src/core/handoff/reads.ts)按成功交付的引用组判断同轮重复，同一调用的相同回执可重试。项目或全局关闭时，[开关](../plugin/src/core/handoff/store.ts)清除相应两对引用和同端索引，项目库授权由独立入口管理。回归看 `visual-*.test.ts` 和[四端续接](../spike/src/review-sharing.test.ts)。

<a id="project-catalog"></a>
## 本机项目协作

[使用与撤销](projects_CN.md) · [实际交付记录](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/handoff/projects_CN.md)

**先区分数据来源。** 同端续接和跨端 PNG 交接凭索引重读原生历史。项目工具只读取已另行保存、当前可见的项目内容。首次建库后，已经缓存工具列表的客户端要重启，才能发现 `cam_project_list`、`cam_project_read`、`cam_project_decide` 和 `cam_project_publish`。

**Codex 主会话。** [历史索引](../plugin/src/adapters/codex/thread-index.ts)和[会话核验](../plugin/src/adapters/codex/session-chain.ts)共用[段名、继承位置和末段判定](../plugin/src/adapters/codex/segments.ts)。授权入口要求唯一的活动主会话，逐页核对创建者、账号、目录和来源。即使图片索引能从分叉、归档、压缩记录或多个末段中恢复图片，授权入口仍拒绝这些来源。面板和路由只需核对有界的页头、链接、换行边界和文件身份。最多 32 段，单个页头最多 4 MiB，合计最多 16 MiB。

[项目和媒体调用](../plugin/src/adapters/codex/scope-history.ts)按前段的字节截点取有效前缀，核对可用的累计行号。只在段首消费已验证的会话头。经核实的代理通信事件不更改调用位置。其余记录按顺序交给同一次[轮次核验](../plugin/src/adapters/codex/media-scope.ts)，跨段检查重号、取消、结果与插件启用状态。大结果的精简记录按原行摘要复用，每次重新读取原始字节。授权和调用结果不参与缓存。

[项目工具工作线程](../plugin/src/adapters/codex/project-worker.ts)按会话串行，同时最多处理两个会话，排队和核验共用 5 秒。返回前复核代理观察到的账号。项目工具与视频面板各自最多扫描 2 GiB 有效历史，单行最多 32 MiB，整链最多 10 万行。同步媒体发送核验仍限 256 MiB。媒体版本按会话文件身份和继承边界隔离，续段会建立新的媒体窗口。PNG 交接与自动续接按原有 64 MiB 和 512 MiB 预算预检全部有效前缀，原图按所属段和偏移重新核对。

回归覆盖[项目面板与调用](../spike/src/project-codex-route.test.ts)、[并发和账号冲突](../spike/src/project-codex-worker.test.ts)、[音视频历史](../spike/src/media-scope.test.ts)、[原图交接](../spike/src/handoff-segments.test.ts)和[跨段选稿](../spike/src/review-segments.test.ts)。

| 核对点 | 实现 | 回归 |
| --- | --- | --- |
| 发起者与项目目录从哪里来 | [身份绑定](../plugin/src/project-identity.ts)与[本机 RPC](../plugin/src/project-identity-rpc.ts)核对受支持的官方请求、原生主会话及工作目录。身份、目录和权限都不能由模型传入。[SDK 桥](../plugin/src/project-bridge.ts)只接收可信宿主建立的独立连接。 | [身份](../spike/src/project-identity.test.ts)、[Codex 路由](../spike/src/project-codex-route.test.ts)、[SDK](../spike/src/project-sdk.test.ts) |
| 谁能查看或更改哪个版本 | [参与者](../plugin/src/core/project/participants.ts)区分待批、已批、到期与撤销。[权限规则](../plugin/src/core/project/policy.ts)取身份授权与该版本可见范围的交集。[版本与决定](../plugin/src/core/project/versions.ts)在事务内检查目标、修订号和限额。 | [授权](../spike/src/project-policy.test.ts)、[四种客户端](../spike/src/project-four-clients.test.ts) |
| 重启后如何核对原件 | [资料库](../plugin/src/core/project/database.ts)在 CAM 数据目录的 `state/projects/v1` 下按实际项目隔离 SQLite。素材编号跨版本不变，版本编号绑定一份内容。[快照](../plugin/src/core/project/blobs.ts)流式写入、按内容去重，读取前校验。文件与数据库提交分别处理，失去引用的暂存内容可回收。 | [快照](../spike/src/project-blobs.test.ts)、[改选与冲突](../spike/src/project-workflow.test.ts) |
| 如何收录指定文件 | [扫描器](../plugin/src/core/project/watch-scan.ts)只检查已启用的收件箱。引擎和独立面板复用[工作线程](../plugin/src/project-watcher.ts)，按轮询确认文件稳定，提交时复核收件箱与共享设置。 | [重启与并发](../spike/src/project-watch.test.ts) |
| 实际发出什么 | [读取](../plugin/src/core/project/views.ts)在渲染前后复核授权，按调用方和用户轮次检查重复。按[类型解码](../plugin/src/core/project/render.ts)后由[工具层](../plugin/src/project-tools.ts)返回有序结果。Claude Code 的本地 WAV 引用与 Antigravity 的[音频回执](../plugin/src/project-app-audio.ts)分别处理。 | [范围与解码](../spike/src/project-render.test.ts)、[App 回放](../spike/src/project-ag-replay.test.ts) |
| 管理链接是否对模型可见 | [本机入口](../plugin/src/project-control.ts)只在独立终端或经核验的面板打开[回环服务](../plugin/src/project-panel.ts)。链接带管理能力，不能写入模型返回值、常规日志或共享记录。[界面](../plugin/src/panel/project.js)与[预览](../plugin/src/panel/project-preview.js)分开。 | [管理服务](../spike/src/project-web.test.ts)、[宿主面板](../spike/src/project-host-panel.test.ts)、[浏览器](../spike/src/project-panel.test.ts) |

**排障顺序。** 工具未出现时先核对安装副本、数据目录与首次建库后的工具刷新。返回 `identity` 时查主会话和宿主的身份绑定。返回 `access` 时按指纹、到期时间、类型和版本逐层检查。预览失败时再看文件格式、范围与本机解码器。查到版本、收到文件引用、提供商接收音视频和模型答对是不同的检查点。

### 选稿共享与 SDK

- [桌面共享](../plugin/src/review-sharing.ts)只查询已有项目的有效授权，自动查询不登记新身份。查看需要 `review`、图片目录和读取权限，写入另需 `decide`。只有具备图片发布权，才可在明确选稿后自动保存用户上传的 PNG。向已有共享稿应用本次反馈时核对接收方实际见过的修订，不能顺带发布旧私密反馈。新稿无法发布时跳过共享更新，保留同端记录。见[合并与撤回](../spike/src/review-sharing-merge.test.ts)。
- [交换事务](../plugin/src/core/project/review-exchange.ts)核对图片和整组反馈，将暂存的图片版本和共享修订一起提交。自动副本的普通接收端列表为空，只有通过[选稿权限检查](../plugin/src/core/project/review-access.ts)才能看到。手动共享的版本仍受原范围约束。读时检查所有写入方的授权代次、期限和必要权限。撤回时保留键和修订号，防止延迟重试重建旧稿。见[授权、重试与失效](../spike/src/review-exchange.test.ts)和[面板](../spike/src/review-panel.test.ts)。
- [SDK 连接](../sdk/src/project.ts)由可信宿主用应用、租户和 32 字节密钥派生身份，经[本机桥](../plugin/src/project-bridge.ts)访问同一项目。首次 `turn.list()` 可申请授权。`turn.review({ user, pictures, reply, previous })` 仅要求用户原话，图片数组按展示顺序传已有共享版本 ID。[连接内状态](../plugin/src/core/review/sdk.ts)保留展示顺序及最近见过的修订。重连后可重新查询或传 `previous: { key, base }`，换稿时重新提供顺序。遇到 `conflict` 先刷新，不自动重放旧编辑。
- `turn.read(id)` 返回内容供宿主处理。无限制且有权读取的版本可导出完整原件，`turn.original(id)` 逐块复核授权，失败时宿主应丢弃未完成的输出。接入和回归见 [SDK 示例](../sdk/README.md#follow-a-design-review)、[项目桥](../spike/src/project-sdk.test.ts)和[选稿](../spike/src/review-sdk.test.ts)。

<a id="updates"></a>
## 安装、更新与本机状态

### Codex 本地安装

[`cam install`](../plugin/src/cam.ts)先查 Codex CLI 和路由配置，再按安装来源处理。即使复用已有缓存，仍须对缓存副本做 MCP 自检并核对运行引擎。

- **Git 工作树。** [开发安装](../plugin/src/adapters/codex/local-marketplace.ts)只把市场清单和 `plugin/` 复制到 CAM 数据目录下的 `codex-marketplaces/`，按仓库路径和内容摘要隔离。核对暂存内容后才登记快照。已有同一工作树的登记可在配置锁内迁移，只改市场来源并核对解析后的完整配置。插件已启用且缓存逐文件相符时，无需调用 CLI 重装。其他来源、更高版本、`local` 覆盖目录或异常快照会阻止安装。测试旧版请使用隔离的 `CODEX_HOME`。见[快照与迁移](../spike/src/local-marketplace.test.ts)。
- **解压发行包。** 沿用本地市场目录。Windows 上还会核对已启用状态、来源、Codex 报告的版本和整个插件内容，全部匹配才复用。查询版本只查 CAM 市场。缺失、多余或改动的文件均不能复用。
- **失败保护。** CLI 查询也可能刷新缓存。[缓存保护](../plugin/src/adapters/codex/plugin-cache.ts)在可能改动副本的 CLI 操作前备份已有版本，成功后恢复旧版本文件，失败时也恢复原目标版本文件。开发安装若已切换原有来源，重装或内容核对失败时先确认来源未被他人更改，再尝试切回。后续自检和引擎激活在此保护范围之外。见[缓存回归](../spike/src/plugin-cache.test.ts)和[真实 CLI 隔离安装脚本](../spike/src/plugin-smoke.ts)。

### 引擎与旧 MCP

- [Codex 监督](../plugin/src/engine-codex.ts)将配置维护与请求收发分开。只有数据目录、Codex 主目录、进程号和启动时间一致的本机登记能启动配置维护。守护拉起的引擎可以继续接收请求，配置维护仍需新登记。
- [进程守护](../plugin/src/engine-guard.ts)随登记且启用了受管线路的引擎运行。它监听独立的本机进程通信通道，不监听网络端口，不接收对话。通道断开后先确认原进程退出，再核对原线路、安装状态、构建、守护记录和监听端口。启动锁内再次核验。守护不会替换已在服务的引擎，不会切换到直连。正常退役或空闲退出先撤销守护，手动 `--stay`、强制 HTTP 及诊断转储不启用这一机制。
- 各 MCP 与守护共用[自动启动记录](../plugin/src/engine-restarts.ts)和启动锁。一次异常退出可以立即恢复，短期反复失败逐步延迟。自动启动按端口和构建记录最近一分钟的有限次数。已发请求的正文、认证和响应编号不进入守护记录。新引擎继续等待尚未排空的旧写入者，后者退出后清除等待标记。见[连续崩溃、并发争用和停用测试](../spike/src/engine-guard.test.ts)与[配置登记隔离](../spike/src/engine-scope.test.ts)。

- [引擎启动](../plugin/src/engine.ts)的就绪等待默认 8 秒。WSL 从 `/mnt/<盘符>/` 加载 Windows 上的插件时为 20 秒。收到可用状态立即继续。此项不延长模型请求或媒体读取的时限。引擎健康后才重新检查并应用路由配置。
- 已知构建相同时沿用运行引擎。常规监督允许不同构建的更高版本接替，也兼容缺少构建标识的旧引擎。`cam install` 自检成功后内部传 `force: true`，允许同版本不同构建接替。普通监督和 `cam setup` 不强制切换。见[引擎回归](../spike/src/engine.test.ts)。
- [MCP 服务](../plugin/src/plugin-server.ts)每三秒监督一次，同一时间只做一次检查。旧缓存的 `proxy.ts` 消失后不从缺失目录启动或替换健康引擎。Codex 可用启动时已加载的目录解析函数向新引擎登记。探测异常留待下次重试，单个请求异常不结束标准输入输出会话。项目工具延迟加载失败时仍列出已加载的宿主工具，模块加载和文件系统错误只报告类别。见[旧进程与新引擎](../spike/src/plugin-server-lifetime.test.ts)。

### 更新与本机数据

- [Codex 安装](../plugin/src/adapters/codex/install.ts)管理插件缓存，[setup.ts](../plugin/src/adapters/codex/setup.ts)负责路由与配置。启用后切换供应商会触发有限次重接。更新时[Codex 适配器](../plugin/src/adapters/codex/update.ts)将本项目 GitHub 市场的 `ref` 固定到发布提交，失败时先检查该值是否仍由 CAM 管理。[Claude 适配器](../plugin/src/adapters/claude/update.ts)通过 Claude 插件命令更新，市场引用发布标签。不能把两端的规则互换。
- [路径](../plugin/src/core/paths.ts)统一解析 CAM 数据目录。桌面选择与原始记录分开。无面板代理可在 `platforms/` 下缓存会话索引、原图和引用。[缓存清理](../plugin/src/core/disk-cache.ts)的像素指纹预算不适用于仍有引用的原图。交接索引在 `state/handoff/`，保存本地密钥、开关和核验引用，不复制整份对话或素材库。
- [用量](../plugin/src/core/usage.ts)按本地日记录最近 30 天的汇总。[诊断日志](../plugin/src/core/diagnostic-log.ts)单独轮转。[doctor](../plugin/src/doctor.ts)用于排查安装与运行状态。统计缺失不能当作零，面板估算不能代替实测。

## Codex 生成图的完整重放

[生成记录匹配](../plugin/src/adapters/codex/generated.ts)按调用与返回的实际顺序核对整个并行组。宿主提供可用性证明的实验路径仍使用独立的检查点。[生图预算](../plugin/src/adapters/codex/generated-budget.ts)只在官方主任务的完整回放路径运行，核对单次直接生成、保存提示、图片摘要、可取回大小与原件。不会按提示打开文件。

从每一组加入时的剩余字节数重建首次超额的位置，每批保留最近两组和固定项。先前省略的图不再重复计入下一次超额，不用墙钟时间或进程内计数。所有大小试算共用一次计划。前序轮次只可提供已显示的说明位置，不能批准本轮省图。后补的特征若仍在原回复中，保留原处，避免改写之前的占位。

[取图检查](../plugin/src/adapters/codex/history-readers.ts)核验工具声明和参数，动态发现另需会话记录与出站命名空间通知相符且服务仍在线。HTTP 重试会检查已匹配历史之后的撤权。WS 完整帧记录工具指纹，增量与排队发送时再次核验，失去依据则交由完整请求重新处理。

回归覆盖[连续 65 张与并行结果](../spike/src/codex-generated-budget.test.ts)、[真实本机 HTTP 和按编号取回](../spike/src/proxy-http.test.ts)以及[增量与撤权](../spike/src/codex-generated-ws.test.ts)。
