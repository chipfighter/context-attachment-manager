# HTTP 准备时间与连接诊断 · Request preparation and connection diagnostics

## 阅读本机日志

处理受管 HTTP 请求并开始向上游发送时，代理日志可包含 `preparation`。耗时单位为毫秒，使用单调时钟。没有某字段时表示未测得，不能当作零。拒绝、取消、直通请求可能没有此对象。保持原有的 `workerMs`、`rewriteMs` 与字节计数口径。

| 字段 | 测量区间 |
| --- | --- |
| `readyMs` | HTTP 请求回调开始到第一次调用上游发送函数之前，含本地重试和等待 |
| `ingressMs` | 同一起点到 Node 将请求体全部交给本地处理代码，包括背压暂停 |
| `pauses`、`pausedMs` | 主线程等待工作线程释放传输窗口的次数与累计暂停时间 |
| `dispatchMs`、`eofDeliveryMs` | 分别为发布任务到工作线程开始执行、发送输入结束通知到工作线程收到通知 |
| `readMs`、`readTailMs` | 接收与解析总耗时、接到输入结束通知后到解析完成的尾段 |
| `inflateMs`、`parseMs` | 解压调用及等待、消费解码块及最终解析。解压回调内部会执行部分解析工作 |
| `encodes`、`encodeMs` | 首次发送前重编码的尝试次数与累计等待时间，包含失败尝试 |

各项重叠，不能相加，也不能直接作为 CPU 时间或用户等待。工作线程的细分计时仅覆盖成功的一次尝试。入口计时包括宿主交付和 CAM 的反压，无法据此单独划分两者的责任。首次发送后的连接、上传、模型响应、工具或用户返工仍需另算。

WebSocket 记录用 `engineId` 和 `id` 关联同一连接。`managed` 表示 CAM 是否处理该连接的帧。拒绝升级或某些帧回退可带 `wsReason`，例如 `metadata-fork`、`rollout-fork`、`frame-fork` 分别表示从握手、本地历史、帧发现分叉。只记录首先阻止处理的条件。相邻 HTTP 请求和 WebSocket 连接不能仅按时间配对。工具授权、分叉限制、原有图片选择和 HTTP 大小校验仍然生效。

## 离线复核

使用支持 TypeScript 和 Zstd 的 Node.js 24.14 或兼容版本，在源码根目录运行。测试会在临时目录创建合成数据，HTTP 集成测试仅使用本机回环和模拟上游。

```sh
node --test --test-concurrency=1 test/*.test.mjs
node scripts/measure-http-preparation.mjs <baseline-directory> 7
node scripts/measure-http-preparation.mjs <baseline-directory> 7 --small
node scripts/measure-http-preparation.mjs <baseline-directory> --history
node scripts/measure-http-preparation.mjs <baseline-directory> --history --baseline-first
```

基准目录需包含可信版本的 `plugin/src` 与 `plugin/package.json`。脚本会执行两个目录的代码，交替输入同一批合成请求，预热一对后开始统计。参数为大请求重复次数，小请求重复十倍再加一。`--small` 只运行纯文本、本轮小图和单张历史小图。`ratio` 为基准中位数除以候选中位数，`pairedDeltaMs` 为逐对候选减基准的中位数。生成的随机字节仅模拟内联数据体积。脚本核对改写数量、完整输出摘要、本轮文字和图片数据。

`--history` 单独运行一个逐轮追加的合成会话，每轮比较一对请求，含冷启动。48 轮中穿插文字、新图片、工具返回图片及再次提供早期图片。在第 25、41 轮之前插入预设的压缩替换记录。检查压缩标记、本轮图文、历史图片移除数量及完整结果是否一致。`--baseline-first` 反转每轮执行顺序。不同次运行重新生成数据，只有同一对内输入完全相同。压缩和重新提供旧图由脚本安排，不能用于评判模型能否自主找回素材。

计时边界是内存流进入 `HttpRewriters.prepare` 到其返回，包含工作线程处理，不含实际客户端、网络、最终重编码和模型推理。结果只适于比较这段实现。单机耗时会随系统负载变化。语义选对率、原生缓存、完成同一任务的总消耗和真实等待需要独立的宿主对照。

## English

Managed HTTP requests that reach their first upstream dispatch may log a numeric `preparation` object. Durations use a monotonic clock in milliseconds. Missing values are unknown. Existing byte counters, `workerMs` and `rewriteMs` keep their previous meaning.

- `readyMs` runs from the HTTP callback to just before first dispatch. `ingressMs` ends when Node delivers the complete input, including backpressure.
- `pauses` and `pausedMs` count worker window stalls and their total duration. `dispatchMs` and `eofDeliveryMs` measure task and end marker delivery to the worker.
- `readMs` covers reading and parsing. `readTailMs` covers the final portion after the end marker. `inflateMs` includes decoder waits and callbacks. `parseMs` includes chunk consumption and final parsing. `encodes` and `encodeMs` cover encoding attempts before first dispatch.
- Intervals overlap. Worker details cover only the successful attempt. No field isolates host overhead, CPU time or end-to-end latency.

Group WebSocket events by `engineId` and `id`. The `managed` flag identifies frame handling. When available, `wsReason` names the first blocking condition. For example, `metadata-fork`, `rollout-fork` and `frame-fork` identify fork evidence from the upgrade, history or frame. Time proximity alone cannot link a later HTTP request to a declined upgrade.

Use the commands above with Node.js 24.14 or compatible. Tests use temporary data and a loopback fake upstream. The comparison executes trusted source from both trees. Supply a baseline containing `plugin/src` and `plugin/package.json`. Each case alternates identical synthetic inputs, skips a warm-up pair and checks replacement counts, decoded output digests, current text and current image data. Small cases use ten times the requested repetition count plus one. Use `--small` to run only those cases. The ratio divides the baseline median by the candidate median. The paired delta is the median of candidate minus baseline per pair.

The separate `--history` mode starts cold, appends to one synthetic session for 48 turns and compares one pair per turn. It interleaves text, current images, simulated tool images and explicit reuse of an early image. It inserts predefined compaction markers before turns 25 and 41 and checks them on subsequent requests. Use `--baseline-first` to reverse the order within each pair. Only paired inputs are identical. Scripted reuse cannot measure autonomous retrieval.

Only the in-memory stream through `HttpRewriters.prepare` is timed. Synthetic bytes stand in for inline media. Final encoding, real host transport, model behavior, prompt caching, task cost and user wait require separate evaluation.
