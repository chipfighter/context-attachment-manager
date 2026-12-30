# 本机直连对照与增量传输 · Direct transport comparison

## 行为边界

CAM 沿用宿主发起的传输。HTTP 已经发出的完整正文仍需接收、解压并验证。分块计算图片内容摘要可以减少构造大字符串的开销。它不会消除从宿主到 CAM 的上传，也不会把原件、摘要或先前的选图结果当成下次发送的授权。

- 处理 HTTP 时优先复用空闲工作线程。需要改写且已返回 426 时，可提前启动一个工作线程。没收到后续请求时，空闲线程会按原有两分钟规则退出。
- 工作线程还没就绪时，符合条件的短开场可以先执行原有的本地处理流程。探测限于长度已知、不超过 128 KiB 的原始或 Zstd 请求，初步解码上限 192 KiB。必须能核对单个不超过 256 KiB 的活动会话文件及有序消息，最多 16 条。允许本轮一张小 PNG，限制边长 256、总像素 32,768。工具、压缩记录、历史图片、分叉和不明确的情况保留工作线程路径。探测失败后按原规则处理完整字节，包括原有大小限制。新字段 `preparation.probeMs` 包含探测期间接收请求的时间，不能与 `ingressMs` 相加。
- 追加写入的活动会话页可在同一工作线程或连接中短时复用只读句柄。每次核对路径与句柄的文件标识、大小和时间，以及原有的头尾边界。每个执行环境最多 8 个句柄，闲置 15 秒释放。保留原有追加写入假设，无法识别所有伪装成追加的文件中段修改。继承截点和读取原件仍需分别验证。
- 仅对 Codex 的受管连接，在近期同一分叉的完整 HTTP 请求已成功改写且旧图全部移除时，允许尝试宿主发起的 WS 增量。提示最多保留五分钟和 128 个会话，不保存正文。上次请求解码后超过 24 MiB 不尝试。当前父子文件必须各一页、均为未压缩文件，总大小不超过 24 MiB，且具有明确继承截点和当前用户回合。侧聊、子代理、嵌套或出现压缩的分叉不适用。
- 分叉要求自动选择、无固定或排除、完整输入与本地记录匹配、改写后无剩余图片。只接续同连接、同轮、已完成响应之后的纯文字工具结果。每次核对响应链、工具参数和结果、当前选择及历史区间。未知帧、意外媒体、边界变化或校验失败时拒绝该增量，由宿主决定是否完整重试。分叉路径不授予原生读取、项目、音频或交接权限。其他宿主沿用各自的协议与身份检查。

## 复核

从仓库根目录使用兼容 Node.js 24.14 的环境。基准目录必须包含可信的旧版 `plugin/src` 和 `plugin/package.json`。脚本会运行其中的代码。默认仅使用合成数据及随机本机回环端口，WS 比较完全在内存中完成。

```sh
node --test --test-concurrency=1 test/*.test.mjs
node scripts/compare-direct-http.mjs <baseline-directory> --smoke
node scripts/compare-direct-http.mjs <baseline-directory>
node scripts/compare-direct-http.mjs <baseline-directory> --large
node scripts/compare-fork-stream.mjs
```

HTTP 默认比较直连、旧版和当前版，轮换三条路径的六种先后顺序。冷启动的前三个请求在每条路径上连续执行，再重复第三个请求。历史任务逐步写入合成记录，仅在选定回合发起请求。每次使用新 TCP 连接，计时从提交预编码 Zstd 正文到固定响应结束，代理进程启动另列。直连必须逐字节收到原始输入。两版 CAM 改写后的解码结果必须一致并保留当前内容。只带新问题的参考请求没有服务端状态，不能替代原生增量对照。

`--large` 会创建两个约 202 MB 的临时会话和一份约 151 MB 的 Zstd 正文。使用 16 张合成 PNG 构造 144 个历史位置，重复三次相同的第 49 轮请求，包含从文件读取压缩输入的耗时。它只验证同一大型历史重复送入时的开销。不同日期、会话、真实上传或持续变化的历史可能有不同表现。

WS 两路都用相同的首帧和五次原生增量。通过内存双工流对比直接转发与 CAM 处理，计到模拟上游完成解包和 JSON 解析。计时不含连接协商、传输提示获取、回包和实际网络。脚本主动提供分叉探测机会来验证合格分支，无法估算真实用户命中该路径的概率。

这些对照只能判断本机额外耗时、流量和内容一致性。无插件的真实客户端表现、选图准确率、缓存、计费和全任务等待仍需在相同客户端、任务和默认传输条件下独立测量。参见[分阶段计时](request-preparation.md)。

## English

CAM retains the transport initiated by the host. A full HTTP request still crosses the local connection and must be decoded and validated. Large image strings can be hashed in pieces. Idle workers are reused and a declined managed upgrade can prewarm a worker. While workers start, small verified opening messages can use the existing local rewrite path. The probe is bounded separately on the wire, after decoding and in the active transcript. It also allows a single small PNG with a checked pixel budget. The optional probe time overlaps ingress.

A bounded number of read-only handles can be reused briefly for appends. File identity, size, timestamps and the existing head and tail checks still apply. This assumes append-only host logs and cannot detect every in-place change to the middle of a file.

Only the Codex adapter can try a managed WS continuation for an eligible fork. A recent successful HTTP rewrite of at most 24 MiB with all historical images omitted is a hint. Every actual connection must independently verify the two uncompressed pages, their combined size (at most 24 MiB), ancestry cut, full input and selection. No compactions, pins, exclusions, remaining images or extra privileges are allowed. Only text tool results linked to the completed response on the same connection and turn can extend it. Failure leaves the retry to the host.

The commands above compare synthetic loopback HTTP and in-memory WS. Use a trusted baseline checkout. HTTP times pre-encoded submissions through a fixed reply on fresh TCP connections, rotating all six orders. The first three requests run consecutively per arm. The optional large case streams three identical uploads with 144 image positions from disk. WS preserves native deltas on both sides and times delivery through mock upstream parsing. Neither comparison runs a real AI client or measures model quality, prompt caching, quota usage or full task latency.
