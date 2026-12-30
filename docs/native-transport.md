# 本机直连对照与增量传输 · Direct transport comparison

## 行为边界

CAM 沿用宿主发起的传输。HTTP 已经发出的完整正文仍需接收、解压并验证。分块计算图片内容摘要可以减少构造大字符串的开销。它不会消除从宿主到 CAM 的上传，也不会把原件、摘要或先前的选图结果当成下次发送的授权。

- 处理 HTTP 时优先复用空闲工作线程。需要改写且已返回 426 时，可提前启动一个工作线程。启用重放额度的成功请求从响应流结束起计算两分钟闲置期。期间工作线程可接收其他请求，413 立即反馈。历史大字段优先直接从原始字节计算摘要。同一音频位置可复用已经核验的片段描述，每次仍重新读取原记录并核对原件。
- 工作线程还没就绪时，符合条件的短开场可以先执行原有的本地处理流程。探测限于长度已知、不超过 128 KiB 的原始或 Zstd 请求，初步解码上限 192 KiB。必须能核对单个不超过 256 KiB 的活动会话文件及有序消息，最多 16 条。最多允许一张与用户消息逐项匹配的小 PNG，限制边长 256、总像素 32,768。末尾可以是当前轮完整、有序、请求与记录一致的文字工具调用及回执对。重复调用编号、复杂工具、压缩记录、多图、分叉和不确定的情况保留工作线程路径。探测失败后按原规则处理完整字节，包括原有大小限制。新字段 `preparation.probeMs` 包含探测期间接收请求的时间，不能与 `ingressMs` 相加。
- 首次扫描至少 4 MiB 的普通活动页时即可保留只读句柄。追加读取、核对省略位置和解析当前请求里完全匹配的图片 URL 时，可复用同一文件句柄。每次先核对文件身份、字节长度和时间，省略核验仍读原记录，图片 URL 仍匹配完整摘要。显式取回独立打开，继承截点独立验证。主会话短时间重连可重新领取同一目录和会话的大文件句柄，领取后再核对路径和文件标识。每个执行环境最多 8 个句柄。一般句柄闲置 15 秒释放。专用工作线程只为最近一次扫描保留一个活动页句柄，最多闲置 120 秒，线程退出时一并关闭。普通追加索引仍依赖宿主的追加写入约定，不能发现所有伪装成追加的中段修改。
- Codex 受管连接接受空预热，或带一个明确标记的模型基础指令的空回合预热。预热不授予访问素材的权限。只有同一连接上已完成、可核对的纯文字答复才能接续下一轮单条文字。首次上传一张图时重新执行选图并确认原图仍在，发图后结束跨轮复用。同一组内不同图片尺寸相同而触发 HTTP 回退时可提前启动空闲工作线程。
- 主会话完整重放后，如果所有旧图均为上传且已经自动省略，后续纯文字可以沿用已核对的前缀。逐次核对会话页、答复、用户原文、设置、选图状态和新增记录。先前没有素材记录行时，只检查新增答复是否引入记录行。发生压缩、出现新标注、切换语言或禁用插件时放弃沿用。发送前再次核对，重试由宿主发起。
- Codex 分叉有三个入口。宿主可以发起 `warm_fork` 或 `cold_fork` 空回合预热。显式分叉重连也可从带绝对截点的完整回合开始，须先验证压缩边界。第三种入口是近期同一分叉一次成功改写的 HTTP 请求，解码后不超过 24 MiB 且旧图全部移除。该提示最多保留五分钟和 128 个会话，不保存正文。每次重新验证分叉身份、继承截点和实际请求。
- 直属分叉最多 16 页、16,384 条记录，同步扫描上限 24 MiB。后台最多读取 2 GiB，单行限 16 MiB。含可延迟加载媒体的压缩记录可到 48 MiB。索引估算上限 64 MiB，另有 JSON 结构和深度限制。媒体缓冲区另计。每一页核对线程、字节、绝对序号和文件身份，增长后重核旧前缀的完整摘要。
- 压缩后后台重建可读取普通 JSONL 归档父页，严格止于分叉点。若父页另有一张直接续页，须确认其页首指向严格晚于分叉点的位置。该续页不提供素材。同线程续接只有在前页末尾完全由可证实已中止的独立文字回合组成时才允许截短，最多 64 KiB、32 行。缺失上下文、含撤销或工具变化、重新使用回合编号、图片、调用和未完成回合均拒绝。其他路径仍要求完整承接。
- 分叉 WS 的空回合预热或压缩后重连可以触发后台核验。仅已核验的分叉完整首帧可在工作线程内扩大到 256 MiB，额外部分必须由已核对的省略项覆盖。出站和后续增量仍限 32 MiB。升级前检查容量和历史，发送前再查页集合、文件标记和选择状态。最多两条后台连接，断开后为同一目录及父子线程保留空闲工作线程 15 秒。重连必须重新核验并重建上游响应链。
- 大帧中保留了历史取回副本的分叉，只允许同轮文字工具续传。逐项比对压缩后的完整历史、编号、原件、调用、回执和供模型使用的内容。历史工具音频须原样保留。需要发送图片、当轮新音频或无法验证时回到宿主处理。跨轮复用只适用于更严格的原有条件，要求历史副本及对应原件均已压缩移出，或符合既有的纯文字和已省略上传条件。
- 默认 HTTP 流式请求超过 256 MiB 时，工作线程可以对未压缩的直属分叉核算历史图片额度。需要独立匹配整个输入、每个旧上传位置和实际原件，全部旧图均已按自动选择省略，无当前图片、手动选择、借用或取回副本。仅可计入确实被省略且有本地原件的字节。额外额度最多 256 MiB，最终正文仍须符合原上限。显式配置 `CAM_MAX_BODY_MIB` 禁用额外额度。发送及网络重试前均复查，失败不转发未改写的整包。此路径只处理宿主主动发出的 HTTP 请求。
- 压缩后分叉的超限 HTTP 也必须匹配原件和有序历史。只有已省略的历史原图可贡献额外额度。当轮原图按序保留并核对完整摘要。失败后宿主明确恢复同一输入时，先独立核对当前权限，再确认没有新输入、上下文设置相同，才可保留上次的视觉选择。失败回合不授予访问权限。分叉要求自动选择且无固定或排除，不获得额外项目或交接权限。
- 每次压缩都使旧前缀失效。允许用最近一次明确匹配的不透明压缩标识、完整替换历史及其后消息重新建立前缀。只有确定无需重送的旧上传图和无歧义的纯文字历史才可接续下一轮文字。身份不明、同标识的重复裁剪、素材记录变化、需补发原件或禁用都终止该路径。已省略上传图的主会话可以在严格匹配调用参数、纯文字回执、模型设置与终答后继续文字追问。禁止因压缩恢复同轮禁用的旧原件或清单，保留手动排除。

- 若有明确的分叉预热、继承序号已知且子页尚未出现或为空，最多重读五次，等待预算 400 毫秒。没有通过校验前不连接上游。首次扫描中如有页面增长，可以重新验证一次，包括原可见区间的摘要。未知来源、冲突和禁用仍立即退出。
- 基础指令可在预热时单独出现，也可以随第一次完整输入出现。仅允许一个带宿主标签的文字指令。断线后再次出现须与此分叉已成功提交的指令摘要一致，包括消息 ID。在核对完整输入及历史工具时，调用与文字结果须有唯一编号、顺序正确、原文一致、所属回合已结束且未撤销。不能把任意开发者消息当作预热。
- 已核实的文字回合结束后，手动压缩可只发一条独立的 `compaction_trigger`。核对设置、上一轮答复、完成事件、下一轮开始、当前选择和文件状态。该控制帧没有新素材，不能触发交接、借用或原件读取。完成后结束该连接，新的输入仍须独立验证。
- Codex 与 Claude Code 只采用回复当时已经出现的编号。压缩时按当时的评价冻结清单。内容相同但描述不同的图片保留各自描述。重送原图可附同一编号最近一条完整的旧评价，并明确其为模型记录。评价过长时提示核对，不截成可能颠倒取舍的半句话。跨宿主交接在编码后及实际发送前重新检查来源和授权，HTTP 重试也要重新检查。

## 复核

从仓库根目录使用兼容 Node.js 24.14 的环境。基准目录必须包含可信的旧版 `plugin/src` 和 `plugin/package.json`。脚本会运行其中的代码。默认仅使用合成数据及随机本机回环端口，WS 比较完全在内存中完成。

```sh
node --test --test-concurrency=1 test/*.test.mjs
node scripts/compare-direct-http.mjs <baseline-directory> --smoke
node scripts/compare-direct-http.mjs <baseline-directory>
node scripts/compare-direct-http.mjs <baseline-directory> --large
node scripts/compare-fork-stream.mjs
node scripts/compare-uplink-http.mjs > http.jsonl
node scripts/compare-uplink-ws.mjs > ws.jsonl
node scripts/compare-uplink-ws.mjs --fallback http.jsonl > fallback.jsonl
node scripts/compare-history-stream.mjs 6 12 64 3 4 64
node scripts/compare-rebuilt-stream.mjs --smoke
node scripts/compare-large-fork.mjs --smoke --mixed
node scripts/compare-history-stream.mjs 0 0 32 6 1
node scripts/compare-history-stream.mjs 74 144 586 5 --fork --rates=500,100,1000,1000,100
```

HTTP 默认比较直连、旧版和当前版，轮换三条路径的六种先后顺序。冷启动的前三个请求在每条路径上连续执行，再重复第三个请求。历史任务逐步写入合成记录，仅在选定回合发起请求。每次使用新 TCP 连接，计时从提交预编码 Zstd 正文到固定响应结束，代理进程启动另列。直连必须逐字节收到原始输入。两版 CAM 改写后的解码结果必须一致并保留当前内容。只带新问题的参考请求没有服务端状态，不能替代原生增量对照。

`--large` 会创建两个约 202 MB 的临时会话和一份约 151 MB 的 Zstd 正文。使用 16 张合成 PNG 构造 144 个历史位置，重复三次相同的第 49 轮请求，包含从文件读取压缩输入的耗时。它只验证同一大型历史重复送入时的开销。不同日期、会话、真实上传或持续变化的历史可能有不同表现。

WS 两路都用相同的首帧和五次原生增量。通过内存双工流对比直接转发与 CAM 处理，计到模拟上游完成解包和 JSON 解析。计时不含连接协商、传输提示获取、回包和实际网络。脚本主动提供分叉探测机会来验证合格分支，无法估算真实用户命中该路径的概率。

上行对照只比较直连和当前版，按顺序运行，输出使用 UTF-8。只限制通往模拟上游的最后一段，接收完整正文后才能返回固定响应。计时含 CAM 处理，到发起方收完响应为止。可用 `--rates=10,20,50,100,200,500,1000` 指定 Mbps 档位。HTTP 每档共享一次直连，对比新进程就绪后第一次和第二次提交相同的 144 个历史图片位置。WS 在同样的 48 轮中使用缩小的 64 × 64 图片，分三组交替先后顺序。分开统计建连首帧和随后五次工具增量。两端每步都核对正文。大图条件对照用已核对的 HTTP 重复样本，配对模拟的已有上游状态和最小文字增量。原尺寸 WS 帧只验证超限拒绝，未测得自然切换频率。

连续 HTTP 对照按历史轮数、历史图片位置、历史图片边长、请求次数、当前图片数量和可选工具图边长传参。指定工具图边长时用并行工具结果交付当轮图片。每次追加一对文字工具调用和结果。直连和代理均校验上游正文摘要，摘要计算在计时内，图片编号和当轮原图核对在计时外。使用本机回环，不限速。重建对照可去掉 `--smoke`，使用数百 MB 量级的合成会话页，分开报告模拟宿主压缩后完整输入和 CAM 导致的额外重放。WS 时钟从已构造消息的提交到固定回复处理完毕，不含建连和压缩本身。实验数据使用 UTF-8 保存在仓库外或被忽略的本地目录。

`compare-large-fork.mjs` 可用 `--mb=264` 或 `--mb=460`。合成四页直属分叉，每个连接从升级前开始计时，首笔结果含预热与重建。随后逐笔核对工具回执、文字追问、响应编号和字节数。第二次连接增加一次宿主压缩。可选 `--mixed` 加入已被压缩移出的四次取回副本和四处音频字段，`--aged` 在提交前等待 16 秒。越界探针单列，不推算重试延迟。HTTP 脚本加 `--fork` 可生成具有合法截点且父页另有未继承内容的完整重发。连续重发脚本可用 `--rates` 逐笔设置上行 Mbps。列表长度应与请求数相等，每笔直连与 CAM 共用一个速率。大样本会在被忽略的目录临时写入数百 MB 文件。

这些对照只能判断本机额外耗时、流量和内容一致性。无插件的真实客户端表现、选图准确率、缓存、计费和全任务等待仍需在相同客户端、任务和默认传输条件下独立测量。参见[分阶段计时](request-preparation.md)。

## English

CAM retains the transport initiated by the host. A full HTTP request still crosses the local connection and must be decoded and validated. Large image strings can be hashed in pieces. Idle workers are reused and a declined managed upgrade can prewarm a worker. While workers start, small verified opening messages can use the existing local rewrite path. The probe is bounded separately on the wire, after decoding and in the active transcript. It allows one checked small PNG and a suffix of complete plain-text tool pairs matched to the active turn. The optional probe time overlaps ingress.

A bounded number of read-only handles can be reused briefly for initial large scans, appends and exact input verification. File identity, size, timestamps and the existing head and tail checks still apply. A reconnect may take over the descriptor of a large file only within the same session and directory. Always validate the descriptor against the current path. This assumes append-only host logs and cannot detect every in-place change to the middle of a file.

On a managed Codex socket a prewarm may contain a single tagged model instruction. A verified completed text answer can authorize another text turn or one initial upload whose original survives selection. A full replay with all earlier uploads automatically omitted can also continue with text. Changes to settings, image notes, ownership, compaction or selection invalidate reuse. A same-size conflict still requires HTTP and can start an idle worker during reconnect.

Only the Codex adapter can try a managed WS continuation for an eligible direct fork. A recent verified HTTP rewrite, an explicit empty-turn `warm_fork` or `cold_fork` prewarm, or a verified full reconnect after compaction can initiate it. Validate each uncompressed page and its ownership, exact cuts and ordinals, up to 16 pages, 16,384 records and 24 MiB on the synchronous path. Verify the old prefix on growth. Require automatic selection with no pins or exclusions, no extra capabilities and no remaining images. After verified text tool calls, a verified prewarm or compacted reconnect can cross a turn with unchanged settings and a matching terminal answer. Every compaction invalidates the old prefix. A new continuation needs an exact full snapshot at the latest unambiguous cut with no required resends. Revocation bars restoration of earlier images and manifests.

A compacted direct fork with an empty-turn prewarm or a full reconnect can be verified in a worker before upgrade. The worker can scan up to 2 GiB, with 16 MiB per record and a 64 MiB estimated index budget. Compaction rows containing deferred media can reach 48 MiB. The first full client frame can reach 256 MiB with verified omission credit. Upstream and subsequent requests stay within 32 MiB. Rebuilding with surviving fetch receipts permits only verified same-turn text tool results. A historical audio receipt must match in full. A fresh page check on the sending thread can veto the prepared input. At most two such workers may be live. An idle worker expires after 15 seconds.

The compacted replay verifier can accept plain archived parent pages and a single direct parent continuation strictly beyond the inherited cut. A same-owner continuation may supersede up to 32 records and 64 KiB of fully verified aborted text turns. A missing context, revocation, tool change, reused turn, media, open call or ambiguous cut blocks this exception. Raw page bytes remain bound to the file witness.

For successful HTTP requests with a replay budget the worker idle interval starts when the response stream ends. A compacted full HTTP retry can retain current originals after verifying the exact history and output. Only omitted originals count toward extra input capacity. A fresh recovery turn must independently prove access and unchanged settings before repeating an unchanged failed input.

For a full streamed HTTP replay of an uncompacted direct fork, the default 256 MiB limit can only be extended by verified omitted prior uploads, up to another 256 MiB. Check the complete ordered input and original occurrences. Check selection and file witnesses again before each send. An explicit body cap remains absolute. The synthetic HTTP comparison accepts `--fork`. The separate large fork WS comparison measures from admission through the mock reply and assumes a compacted host history.

A fork prewarm can precede the creation of its child page. Bound discovery retries to 400 ms. Check the inherited cut, owner, session, selection and active task again before using it. A combined first input can contain the tagged host instruction. After reconnect, require an exact digest match to the confirmed instruction and verify closed text-only tool exchanges against the ordered log. An independent manual compaction trigger can follow a verified answer. Its completion retires the old connection.

Codex and Claude Code bind annotations to image numbers available at the time of the reply. A restored original can carry its last complete unverified rating at the cut. Check cross-host decisions and grants again before actual delivery, including HTTP retries.

A dedicated worker retains its active descriptor for at most 120 seconds of inactivity, bounded by worker lifetime. A worker can report an ordinary user thread or a direct fork from the already parsed primary header so the proxy need not open the same large file for the panel. That hint is never used for access control.

The commands above compare synthetic loopback HTTP and in-memory WS. Use a trusted baseline checkout. HTTP times pre-encoded submissions through a fixed reply on fresh TCP connections, rotating all six orders. The first three requests run consecutively per arm. The optional large case streams three identical uploads with 144 image positions from disk. WS preserves native deltas on both sides and times delivery through mock upstream parsing. Neither comparison runs a real AI client or measures model quality, prompt caching, quota usage or full task latency.

Run the uplink comparisons serially. Only the final hop to a mock receiver is paced. Each request ends at receipt of a fixed reply. HTTP compares a shared direct POST to first and repeat CAM submissions. The WS comparison uses 64 × 64 images to keep the same 144 positions within admission limits and times the opening separately from five tool updates. The fallback comparison tests rejection of an oversized frame header and pairs a minimal delta with the measured warm POST. An existing server history is assumed. These forced routes do not measure how frequently a host will choose each transport.
