# Changelog

When a version is released, its section here becomes the GitHub release notes.

## [0.24.0] - 2026-12-30

CAM can reuse more of a long Codex conversation when you return to earlier images or continue work in a fork.

### New features

- **Long Codex conversations.** When Codex and CAM can verify the same history, eligible follow-up requests can send just the new text or tool results over the existing WebSocket. After a disconnect or compaction, CAM checks the history again. A large history can take time to reopen. Some requests still need a full HTTP upload.
- **Project handoff.** Run `cam project brief --slot "Opening shot"` in an enabled project to preview the selected version and range. Review the text before sharing it. The command does not send files or grant access. See the [handoff guide](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/docs/project-brief.md).

### Fixes

- **Large requests.** Codex can recover some oversized fork requests when CAM can verify which historical images it can safely omit. Required originals stay in the request. Explicit body limits still apply.
- **Image identity.** CAM rechecks selected versions and permissions before delivery. Claude Code keeps late uploads distinct from images in an earlier compacted history.
- **Disabled turns and retries.** When CAM is disabled for a Codex turn, it no longer restores media removed by compaction. Claude can retry its original request after a handoff is revoked without sending the withdrawn attachment.
- **Gemini CLI and Qwen Code.** CAM reads quoted URLs with trailing comments in single-line `.env` assignments. Disconnect restores the original line, including `export`, and preserves a comment added to CAM's assignment. Thanks to [@mdabydeen](https://github.com/mdabydeen) for [#45](https://github.com/chipfighter/context-attachment-manager/pull/45).

### After updating

[Update CAM](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/INSTALL.md#update) and restart your clients. Existing connections recorded without the original line can restore only the saved value. Check any quoting or shell exports you rely on.

更新后请完全退出并重新打开客户端。长会话首次加载仍可能较慢，分叉和压缩后能否增量发送取决于实际历史与客户端连接状态。旧版连接记录若没有保存原始配置行，只能恢复已记录的值。

### Verification

The [regression tests](https://github.com/chipfighter/context-attachment-manager/tree/v0.24.0/test) cover interrupted histories, image identity, selection changes and transport fallback. Release checks include Windows, macOS and Linux, SDK packaging, plugin startup and installer upgrades. Latency, cache reuse and quota consumption depend on the client, provider and task.

## [0.23.0] - 2026-12-29

CAM can now reduce repeated uploads of generated images in long Codex tasks and restart the local engine after a crash.

### New features

- **Generated images in Codex.** On the official service, a main task with Auto-select can replace older generated images with references when it resends the full history during the same turn. CAM checks that it can retrieve the originals before replacing a batch. Pinned images, at least the two newest generated images and results of uncertain origin stay inline. Thanks to PeachSu-34 for suggesting the budget and how to test it.
- **Long screenshot sessions.** The shared HTTP adapters and Hermes can replace older screenshot groups within a turn when the agent can retrieve them. Parallel results stay together. Claude Code keeps turn numbers and batch notes stable on follow-up requests.
- **[Node.js SDK 0.3.0](https://github.com/chipfighter/context-attachment-manager/releases/download/sdk-v0.3.0/context-attachment-manager-sdk-0.3.0.tgz)** lets custom agents use the same screenshot grouping. Keep the original history in your app. Image IDs last only for the current in-memory session. Chat Completions requires a compatible gateway that supports images in tool results.

### Fixes

- **Codex recovery.** CAM can reopen the same local port after an unexpected exit. Attachment selection stays active during connection recovery. A crash still ends open connections. Codex decides whether to retry the interrupted step.
- **Large requests.** After a size rejection, CAM can reduce older image history on a Codex retry even when required content alone exceeds the replay target. DeepSeek Harness retries only when it can move enough distinct images out of the request to meet an explicit image limit.
- **Panel changes.** CAM now picks up a new selection even if the settings file keeps the same size and timestamp.

### After updating

[Update CAM](https://github.com/chipfighter/context-attachment-manager/blob/v0.23.0/INSTALL.md#update) and fully restart your clients. The generated image budget is off by default. To try it, set `CAM_GENERATED_BUDGET_MB=6` in the environment that starts the engine before relaunching. This sets a target of 6,000,000 bytes. Protected images can exceed it.

同轮生成图预算默认关闭。要在 Codex 官方服务上试用，请在启动引擎的环境中设置 `CAM_GENERATED_BUDGET_MB=6`，重启客户端，并在主任务中开启自动选图。完整重放时，CAM 只成批替换能核实并取回原图的旧结果，保留固定图、最近至少两张生成图和来源不明的图片。

<details>
<summary>Limits and verification</summary>

Offline tests cover [engine recovery](https://github.com/chipfighter/context-attachment-manager/blob/v0.23.0/spike/src/engine-guard.test.ts), [request size limits](https://github.com/chipfighter/context-attachment-manager/blob/v0.23.0/spike/src/codex-replay-pressure.test.ts), [screenshot batches](https://github.com/chipfighter/context-attachment-manager/blob/v0.23.0/spike/src/platform-screenshots.test.ts) and [panel changes](https://github.com/chipfighter/context-attachment-manager/blob/v0.23.0/spike/src/selection.test.ts). Local replay tests can check which bytes CAM sends. Cache reuse depends on the provider.

</details>

## [0.22.5] - 2026-12-29

You can open the project manager and use shared project files in a long Codex chat after Codex splits its history across files.

### Fixes

- **Project access in long chats.** CAM follows the current conversation across files and leaves out discarded history. Project tools now handle larger chat histories and recognize records of communication with subagents.
- **Other chats stay responsive.** Project tools check history in background workers. A slow check in one chat leaves room for a request from another chat.
- **Media and design reviews.** CAM tracks original PNGs, design choices and media calls across file boundaries. The project and video panels both check which chat opened them.

### After updating

[Update CAM](https://github.com/chipfighter/context-attachment-manager/blob/v0.22.5/INSTALL.md#update), then fully quit and reopen Codex. Existing project grants still apply for the same verified account, profile and folder. You can keep your original chat.

<details>
<summary>Limits and verification</summary>

Project tools and the video panel can check up to 2 GiB of active history across 32 files, with a 100,000-record limit. The separate history budgets for sending local media, continuing a design review and handing off PNGs remain 256 MiB, 512 MiB and 64 MiB respectively. CAM refuses project access if it cannot establish a unique main conversation. Subagents receive no project access through their parent.

Offline tests covered [project access and cancellations](https://github.com/chipfighter/context-attachment-manager/blob/v0.22.5/spike/src/project-codex-route.test.ts), [concurrent chats](https://github.com/chipfighter/context-attachment-manager/blob/v0.22.5/spike/src/project-codex-worker.test.ts), [large histories](https://github.com/chipfighter/context-attachment-manager/blob/v0.22.5/spike/src/media-scope.test.ts), [PNG handoff](https://github.com/chipfighter/context-attachment-manager/blob/v0.22.5/spike/src/handoff-segments.test.ts) and [review continuity](https://github.com/chipfighter/context-attachment-manager/blob/v0.22.5/spike/src/review-segments.test.ts).

</details>

## [0.22.4] - 2026-12-29

Large Codex conversations can send less repeated media, recover from HTTP/2 resets sooner and load visible thumbnails first.

### Fixes

- **Retrieving several images.** If a local image reply would exceed the Codex message limit, CAM returns an ordered plan for separate calls. It identifies any image that cannot fit on its own. The caller needs to follow the plan to retrieve the originals.
- **Long comparisons.** CAM keeps consecutive batches together. When space is tight, older comparisons can leave the request as a group once the conversation has advanced and CAM can verify that the originals are still available.
- **Audio in large requests.** With Auto-select and audio playback available, CAM can now omit verified older audio even when a long image history requires extra size checks.
- **Connection recovery.** After an HTTP/2 protocol reset before response headers, CAM tries a fresh connection on the next request in that chat. If the problem repeats, it can temporarily switch to HTTP/1.1 while keeping attachment selection active.
- **Image panel.** Visible images load first. CAM makes smaller previews for supported JPEGs, retries temporary failures and discards late replies after you switch chats or reopen a preview.

### After updating

[Update CAM](https://github.com/chipfighter/context-attachment-manager/blob/v0.22.4/INSTALL.md#update), then fully quit and reopen Codex. No settings need to change.

<details>
<summary>How it works and what we tested</summary>

The 16 MiB limit applies to one local Codex image reply, including its JSON-RPC envelope. The full request to the model has a separate size budget. Images needed for a comparison can still exceed the replay target. CAM never counts audio savings toward the extra allowance for a verified image history.

Offline checks covered [batch boundaries](https://github.com/chipfighter/context-attachment-manager/blob/v0.22.4/spike/src/codex-image-batch.test.ts), [compaction and access changes](https://github.com/chipfighter/context-attachment-manager/blob/v0.22.4/spike/src/codex-history-replay.test.ts), [large audio requests](https://github.com/chipfighter/context-attachment-manager/blob/v0.22.4/spike/src/codex-large-audio.test.ts), [connection recovery](https://github.com/chipfighter/context-attachment-manager/blob/v0.22.4/spike/src/proxy-recovery.test.ts) and [thumbnail loading](https://github.com/chipfighter/context-attachment-manager/blob/v0.22.4/spike/src/panel-state.test.ts). The network tests used a local service. They cannot predict whether a provider or proxy will accept a particular upload.

</details>

## [0.22.2] - 2026-12-28

Large Codex conversations are less likely to stall uploads and short requests in other chats.

### Fixes

- **Concurrent chats.** CAM can keep sending an upload while it processes a long attachment history for another Codex chat.
- **Repeated history scans.** CAM reuses parsed records during a request and keeps more of a long conversation available for the next step. It still checks original files when retrieving an attachment.
- **Troubleshooting.** When a transfer fails before the first response headers arrive, the local log can show how far the upload progressed, whether the connection was reused and how long writes had to wait.

### After updating

[Update CAM](https://github.com/chipfighter/context-attachment-manager/blob/v0.22.2/INSTALL.md#update), then fully quit and reopen Codex. No settings need to change.

<details>
<summary>How it works and what we tested</summary>

Up to two workers process ordinary managed Codex HTTP requests. The network loop continues handling connections and responses. Additional work can queue when both workers are busy. WebSocket traffic and requests that need live handoff or project media permissions keep their existing processing paths.

The [local concurrency test](https://github.com/chipfighter/context-attachment-manager/blob/v0.22.2/spike/src/codex-http-isolation.test.ts) pauses a history read until a health check and a second chat complete. It also checks manual exclusions, an HTTP 413 response and the next client retry. [Transport tests](https://github.com/chipfighter/context-attachment-manager/blob/v0.22.2/spike/src/upstream-flow.test.ts) cover stalled uploads, cancellations and stream resets. A completed write measures local progress. It cannot establish how much data the provider received or which endpoint caused a reset.

</details>

## [0.22.1] - 2026-12-28

With Auto-select on, Codex and Claude Code can now keep earlier images available by ID without uploading them again at every step after a long turn is compacted.

### Fixes

- **Repeated uploads after compaction ([#40](https://github.com/chipfighter/context-attachment-manager/issues/40)).** When the client removes images from context, CAM checks whether the model has had a chance to see them and can fetch them again. Eligible images stay in the list by ID, even with just a few screenshots. This also works with registered custom Responses endpoints in Codex.
- **First delivery and retries.** Pinned originals stay attached. A tool result or a freshly retrieved image can still come back as an original if compaction interrupted delivery. Retrying an earlier request preserves what was available at that point. Manual selections still apply.

### After updating

[Update CAM](https://github.com/chipfighter/context-attachment-manager/blob/v0.22.1/INSTALL.md#update), fully quit your client and reopen it. Leave Auto-select on. No new setting is required. If CAM cannot verify that the image reader is available, it keeps the previous recovery behavior.

<details>
<summary>What we measured</summary>

We replayed 61 full HTTP requests in one turn through a local custom Responses endpoint with synthetic images and the image reader available. The turn had three uploads and eight tool screenshots before compaction. One new screenshot arrived afterward.

| Across 61 requests | v0.22.0 | v0.22.1 |
| --- | ---: | ---: |
| Request bodies before CAM | 31.26 MB | 31.26 MB |
| Request bodies sent upstream | 443.06 MB | 31.51 MB |
| Times a pre-compaction original was sent | 671 | 1 |

Upstream request bodies were **92.89% smaller** in this replay. CAM sent the last pending screenshot once and kept all 11 IDs available. With the reader removed, both versions sent all 11 originals on each request. The [replay script](https://github.com/chipfighter/context-attachment-manager/blob/v0.22.1/spike/src/eval-compaction-resend.ts) checks actual image bytes. This test did not measure provider latency, token usage or billing.

</details>

## [0.22.0] - 2026-12-28

Pick a draft, ask for edits and confirm what's done in chat. Open a new conversation in the same project and ask which version you chose and what still needs work. For a walkthrough, see [Continue a design review](https://github.com/chipfighter/context-attachment-manager/blob/v0.22.0/docs/projects.md#review) or [中文指南](https://github.com/chipfighter/context-attachment-manager/blob/v0.22.0/docs/projects_CN.md#review).

### Design reviews in chat

- CAM can recover explicit choices and feedback from supported English and Chinese conversations with verifiable PNGs. Use the same account, client and project folder with Auto-select and handoff enabled. You can do this without creating a project library.
- A newer upload does not replace the selection. Edits stay attached to their original draft. An assistant's report is marked for verification until the user confirms it. Specific choices can be changed, withdrawn or left undecided.
- The client receives a short recap first. Asking for a visual detail lets it retrieve the relevant original. Ambiguous matches can be left unanswered. The local review index expires after seven days without a change. `cam handoff off` disables automatic desktop reviews and the existing PNG handoff.
- Treat reviews as local reminders. They do not certify that a file was edited. A missing source, changed identity, unsupported upload or unfamiliar wording may prevent recovery.

### Same-machine projects

- Save versions in a local project and name the one you chose. A later upload leaves the decision intact. Compare versions in a browser or ask an approved agent to check the choice from a new session.
- Use `cam project` to open a project. Approve each client, set an expiry and share only the versions, pages, lines or time ranges it needs. Optionally collect stable files from `CAM-Inbox` on Windows and Linux. Use `cam project off` to revoke access and stop collection.
- Connect Codex, Claude Code, Gemini in Antigravity App and a custom Node.js agent. The [SDK 0.2.0 archive](https://github.com/chipfighter/context-attachment-manager/releases/download/v0.22.0/context-attachment-manager-sdk-0.2.0.tgz) includes `connectProject()` and `turn.review()`. The bridge runs with a local CAM installation. See the [SDK guide](https://github.com/chipfighter/context-attachment-manager/blob/v0.22.0/sdk/README.md).
- A separate, opt-in review permission controls which clients can receive feedback. Publishing an automatically selected PNG requires additional write and image publication permissions. Project access starts off. The existing automatic PNG handoff uses its own controls.
- Shared files and feedback may reach the approved client's model provider. Delivery varies by client. Claude Code can save a WAV locally without sending playable audio to the model. Revocation cannot recall copies already delivered.

### More reliable tools and installation

- Keep the MCP connection alive if an engine check fails or Codex removes a running plugin's cache. A missing optional module no longer takes the basic tools offline. Restart the client to replace a connection that was already closed.
- A Git checkout installed with `cam install` registers a snapshot, so switching branches in that checkout no longer changes the registered package. Existing development installs need to migrate with an explicit install.
- Repeated original-image reads in a single review or handoff turn use the same loop checks as other supported readers. Transport retries do not count as new requests. An explicit request to verify an original takes precedence over answering from notes.
- On Windows, `cam install` can reuse an enabled local plugin when Codex already has the requested version and every packaged file matches. This avoids replacing a locked directory and still runs the plugin self-test.
- Allow more time for the engine to start when WSL loads the plugin from a Windows drive under `/mnt`. Local request timeouts are unchanged.

## [0.21.3] - 2026-12-27

Codex can compare recently replayed clips together. If it gets stuck asking for the same material, CAM can stop sending extra copies and return a short status.

### Fixes

- **Repeated reads.** CAM checks for repeated or alternating groups of images, audio, project clips and log pages in the same Codex turn. A new user message, version, range or page can start a fresh comparison. Normal checks no longer get a warning. CAM controls its own results and cannot end a model turn.
- **Conversation audio.** Edited messages and resumed tasks can recover earlier recordings. After compaction, identical recordings point to their first entry in the list while keeping their individual IDs.
- **Images and documents.** Image instructions distinguish a label from an attached image. Claude Code and supported Chat Completions requests can omit excess copies when the same images or Claude PDF pages remain in the request.
- **Log search.** Searches distinguish a valid miss from an unavailable log and show the match even on long lines.
- **Project media.** Codex gets clearer feedback on invalid ranges and incompatible media. Experimental video playback sizes default pages to fit the pixel budget and supplies continuation parameters. It remains off by default.

### After updating

[Update CAM](https://github.com/chipfighter/context-attachment-manager/blob/v0.21.3/INSTALL.md#update), fully quit your client and reopen it to load the new tools. Existing grants and selections still apply.

<details>
<summary>Verification and scope</summary>

With a verified series of results, CAM can suppress the fourth identical read, the fifth in an alternating pair, or the seventh in a three-group cycle. Different intervals of silence can have identical audio bytes, so the reader also checks which interval was requested.

Offline checks use synthetic recordings, images, logs and video. A Codex CLI loopback verifies three full replays, two status results and a successful request for a different interval.

In [two controlled comparisons](https://github.com/chipfighter/context-attachment-manager/blob/v0.21.3/eval/validation/retrieval/native-audio_CN.md), Astra requested each of three synthetic recordings once and counted the tones correctly in both Chinese and English. The test allowed one recording per call. These examples do not establish a typical retry rate.

</details>

## [0.21.2] - 2026-12-27

Large uploads can now share a connection with short messages and model list requests without filling the HTTP/2 write queue.

### Fixes

- CAM sends large uploads in small chunks and accepts an early rejection even when the service stops reading the upload. This addresses a cause of repeated local 502 errors.
- After three consecutive forwarding failures in a Codex chat, CAM temporarily uses a separate connection for that chat. It pauses automatic attachment processing when the full input fits and there are no manual exclusions. During the pause, the service may receive more of the original attachments.
- CAM can ask the model to mention the interruption once in a normal reply. Other chats keep their settings. CAM does not replay a model request when its delivery is uncertain.

### After updating

[Update CAM](https://github.com/chipfighter/context-attachment-manager/blob/v0.21.2/INSTALL.md#update) and restart Codex. If you disabled CAM in the panel, enable it there before restarting to use the fix.

<details>
<summary>Verification</summary>

Loopback tests cover concurrent uploads exceeding the session memory budget, small requests on the same connection, early rejection, cancellation, recovery on a fresh connection, manual exclusions and notification delivery. They use synthetic requests and a local model service substitute.

</details>

## [0.21.1] - 2026-12-26

Resuming an interrupted Codex task could resend earlier audio clips on every request, making uploads unnecessarily large.

### Fix

Resumed main tasks now follow the same audio rules as ordinary messages. With Auto-select and the audio reader available, CAM replaces eligible earlier clips with references and lets Codex replay them on demand. New clips still go through in full.

### After updating

[Update CAM](https://github.com/chipfighter/context-attachment-manager/blob/v0.21.1/INSTALL.md#update), fully quit Codex, and reopen the original conversation. No configuration changes are needed.

<details>
<summary>Verification</summary>

Offline tests cover compressed HTTP uploads, WebSocket replay after compaction, and audio retrieval through MCP. They also check that prediction requests, subagents, and conflicting task identities cannot use the main task's audio reader.

</details>

## [0.21.0] - 2026-12-26

Codex can replay a clip from the conversation without sending every earlier recording with each request.

### New

- **Conversation audio.** With Auto-select and the audio reader available, Codex can replay earlier WAV and MP3 clips by ID in the same turn and after compaction. Ask for a WAV excerpt to hear just a section. The original must still be available in that thread’s local history.
- **Project files.** Supported Codex sessions can listen to authorized WAV files. The panel can save and compare local MP4 versions. Each feature requires a separate project grant. Project file access is available on Windows and experimental on Linux. Model access to project video and incremental project audio over WebSocket remain off by default.

### Fixes and changes

- The panel accounts for replayable audio when estimating request size. An estimate can still differ from the final transmitted request.
- Auto-select uses complete screenshot groups and available space. A follow-up no longer keeps an old screenshot in the request based on its wording or a provider’s cache statistics. Pin an image to keep it visible or ask to retrieve it by ID.
- Antigravity App and the SDK preserve earlier media when a later read is ambiguous or fails. Hermes keeps images when the allowed tools exclude image retrieval.

### After updating

Fully restart Codex so it discovers `cam_read_audio`. Replaying audio already in the conversation does not require access to a project folder. See the [audio and video guide](https://github.com/chipfighter/context-attachment-manager/blob/v0.21.0/INSTALL.md#conversation-audio).

<details>
<summary>Checks and limits</summary>

The [audio replay checks](https://github.com/chipfighter/context-attachment-manager/blob/v0.21.0/eval/validation/retrieval/native-audio_CN.md) cover same-turn playback, retries and compaction. Each playback is limited to 4 MiB. MP3 requires a complete clip. The [evaluation index](https://github.com/chipfighter/context-attachment-manager/blob/v0.21.0/eval/README.md) distinguishes offline simulations from live model checks.

</details>

## [0.20.1] - 2026-12-23

Fixes Codex automatic image omission stopping after context compaction on custom Responses endpoints.

### Fixes

- **Codex custom endpoint compaction ([#40](https://github.com/chipfighter/context-attachment-manager/issues/40)).** Custom Responses endpoints use Codex local compaction, which writes a `replacement_history` ending in a summary user message (`payload.message`) without an opaque `type: "compaction"` item. CAM now verifies and matches unique local compaction replacement prefixes (as well as `type: "context_compaction"` markers) in `requestIndex()` and side-chat inheritance, keeps indexing post-compaction tool-result screenshots so automatic omission continues working, and anchors pre-compaction manifests and pinned resends right after the matched summary item. Pre-compaction retries and ambiguous or repeated boundaries remain strictly isolated.

### After updating

[Update CAM](https://github.com/chipfighter/context-attachment-manager/blob/v0.20.1/INSTALL.md#update) and restart Codex. No configuration changes are needed.

### How we tested

Added offline regressions covering local compaction with `additional_tools` / `developer` messages, zero-image first post-compaction requests, continued same-turn automatic screenshot omission, sequential local compactions with retry isolation, ambiguous/reused summaries, `context_compaction` items, and side-chat inheritance, and verified the full offline test suite and release checks on Windows.

## [0.20.0] - 2026-12-21

Codex can keep working through longer runs of screenshots and tool output, then retrieve an earlier image or the exact log lines it needs.

### New

- **Long screenshot sessions.** When Codex needs to resend a large conversation, CAM can leave out older screenshots in complete groups and remember those choices across reconnects. Recent screens and pinned originals take priority.
- **Log retrieval.** In supported Codex tasks, CAM can replace eligible tool output with numbered excerpts. Codex can search the original or read specific lines without asking you to paste the log or rerun a command.
- **Follow-up questions.** Recent screenshots can stay visible while you compare images or switch to writing. CAM uses existing usage reports to guide these decisions without sending extra prediction requests.

### Fixes

- Codex subagents that share a session with their parent can retrieve their own authorized images after CAM verifies the relationship.
- After compaction, Codex checks which screenshots actually left the request before switching connections. A previous retrieval receipt no longer hides the only fetched copy when the retrieval tool becomes unavailable.
- CAM checks whether reducing ordinary logs and screenshots frees enough room to keep error details intact.
- Codex verifies inherited history in nested forks and defers loading large inline images. The updater also recognizes equivalent GitHub source URLs. Thanks to the contributors to [#37](https://github.com/chipfighter/context-attachment-manager/pull/37), [#38](https://github.com/chipfighter/context-attachment-manager/pull/38) and [#39](https://github.com/chipfighter/context-attachment-manager/pull/39).

### After updating

[Update CAM](https://github.com/chipfighter/context-attachment-manager/blob/v0.20.0/INSTALL.md#update) and restart Codex so it can discover the new log reader. Automatic selection handles eligible requests without a new setting. Required content can still exceed the limits of the client or provider.

### How we tested

In a [live ten-turn review](https://github.com/chipfighter/context-attachment-manager/blob/v0.20.0/eval/validation/retrieval/v20-pilot.md), Codex used CAM to recover the exact log line and original screenshot without hints. Stock Codex completed the task unattended. The CAM session reached the test controller's response limit after answer nine and completed the final handoff after a resume.

We also ran Windows regressions, checked installation and upgrades, tested the SDK package in an isolated project and connected the Codex CLI to a simulated provider.

<details>
<summary>Live usage and offline replay details</summary>

In the live GPT-6.2 Sol pair, total input fell 2.69% with CAM. Uncached input and output increased. At Standard rates the CAM run cost 1.1361 credits versus 0.9492 for stock Codex, a 19.69% increase including the resumed turn. These are usage-based equivalents for one task.

In a synthetic 105-step task with a 3 MiB request limit, CAM finished the run. Without CAM, the request carrying screenshot 11 was rejected. Both completed at 64 MiB. These are transport results. They do not measure a live model's ability to choose tools.

</details>

## [0.19.1] - 2026-12-18

Stops Codex on Windows from repeatedly trying to refresh CAM after it is already up to date, avoiding the startup `os error 5` cache backup warning.

### Fixes

- **Codex startup refresh warning on Windows ([#36](https://github.com/chipfighter/context-attachment-manager/issues/36)).** When installing or auto-updating CAM in Codex, CAM now pins the marketplace entry to the release's exact commit instead of an annotated tag name. Once installed, Codex recognizes that the local copy already matches and skips redundant refreshes on startup while keeping future automatic updates working.

### After updating

[Update CAM](https://github.com/chipfighter/context-attachment-manager/blob/v0.19.1/INSTALL.md#update) (or wait for Codex's automatic update to finish) and restart Codex. No manual edits to `config.toml` are needed.

### How we tested

On Windows, we reproduced the exact `os error 5` refresh failure against a local Git HTTP server and a real Codex CLI while the plugin cache directory was held open, verified that the updated auto-update flow moves cleanly to the next release and turns subsequent refreshes into zero-network no-ops, and ran the unit test suite, SDK pack check, and install/upgrade smoke tests.

<details>
<summary>Technical details</summary>

Codex compares the first SHA returned by `git ls-remote <source> <ref>` with `git rev-parse HEAD` stored in its marketplace metadata. For an annotated tag, the first line is the tag object SHA while `HEAD` is the peeled commit SHA, so Codex treated the marketplace as stale on every startup and failed to back up the running plugin cache on Windows (see [openai/codex#34128](https://github.com/openai/codex/issues/34128)).

CAM now resolves release tags to their peeled 40-character lowercase commit SHA via `git ls-remote --tags` (`refs/tags/<tag>^{}` with fallback to `refs/tags/<tag>`) in `plugin/src/adapters/codex/update.ts`, `scripts/install.ps1` and `scripts/install.sh`, and embeds the release commit hash into the release install scripts in `.github/workflows/release.yml`. The `v0.19.1` tag itself is also published as a lightweight tag so existing `v0.19.0` installations that auto-update before loading the new updater immediately stop triggering the mismatch on their first restart into `v0.19.1`.

The [Node.js SDK preview](https://github.com/chipfighter/context-attachment-manager/blob/v0.19.1/sdk/README.md) is unchanged.

</details>

## [0.19.0] - 2026-12-16

Open **Stats** in your existing Codex or Claude Code panel to see how often CAM left images out of requests and brought originals back when needed.

### What's new

- Switch between 7 and 30 days, then select any bar for that day's count. See how request sizes changed, how many originals came back after compaction and how many were sent across agents.
- From a source checkout, run `./cam stats` or `.\cam.cmd stats` in PowerShell. Add `--json` for daily totals. [See examples and counting rules](https://github.com/chipfighter/context-attachment-manager/blob/v0.19.0/INSTALL.md#usage-statistics).
- Run `./cam doctor` or `.\cam.cmd doctor` for a read-only check of the local engine and Codex connection settings. It suggests recovery steps without printing credentials or service addresses.

### Fixes

- Both standalone uninstall scripts now restore custom Codex provider addresses when the original CAM markers are intact. If you changed the address later, they keep your change. If the markers are damaged, they stop before removing the plugin.
- The installation guide now checks for the current agent without asking it to print your entire environment.

### After updating

[Update CAM](https://github.com/chipfighter/context-attachment-manager/blob/v0.19.0/INSTALL.md#update) and restart the clients you use. Stats start with this version and do not scan old conversations. On a narrow panel, look for the bar chart icon at the top.

If a previous uninstall left Codex pointing at CAM, run the [current uninstall command](https://github.com/chipfighter/context-attachment-manager/blob/v0.19.0/INSTALL.md#uninstall) again and restart Codex.

### How we tested

We checked installation, upgrades and recovery with a temporary Codex home on Windows. We opened both panel layouts in a browser with synthetic data, tested keyboard controls and verified that closing Stats kept the image search intact. Tests also cover partial image fetches, session isolation, concurrent writers and failed requests.

<details>
<summary>Technical details</summary>

The panel and CLI share local daily counters. No image, prompt, path or session identifier is stored in these counters. Counts cover the local engine and its image tools. Native DeepSeek Harness and Hermes plugins and the standalone SDK are outside this measurement.

Each image occurrence counts separately. The request body metric uses the signed difference in decoded bytes and includes attachment text and images added back. It does not estimate tokens, network usage or billing. An HTTP success means a completed transfer with a 2xx response. Managed WebSocket requests count on completion. Tool counts reflect images returned, regardless of how the model used them.

The [Node.js SDK preview](https://github.com/chipfighter/context-attachment-manager/blob/v0.19.0/sdk/README.md) is unchanged.

</details>

## [0.18.1] - 2026-12-16

Pick a design in Codex and review the same original in Gemini or Claude Code without uploading it again. This release also addresses the black console window on Windows and blocked image requests in Claude Code Auto Mode.

### New

- **Automatic visual handoff (preview).** Codex and Gemini in Antigravity App can pick up each other’s design choices. Codex and Claude Code can do the same. Open the same project folder and ask which version you chose. The receiving agent can answer from the selection record and fetch the original when you ask about a visual detail.
- **Similar screenshots.** When several screenshots show the same order, Codex can ask which batch you mean before fetching the matching original. It can also retrieve several screenshots in one call to compare them.
- **Node.js SDK (preview).** Give agents working on the same authorized task access to earlier images. [Download the SDK package](https://github.com/chipfighter/context-attachment-manager/releases/download/v0.18.1/context-attachment-manager-sdk-0.1.0.tgz) or [build it from source](https://github.com/chipfighter/context-attachment-manager/blob/v0.18.1/sdk/README.md).

### Fixes

- **Windows startup ([#24](https://github.com/chipfighter/context-attachment-manager/issues/24)).** CAM now handles long environment variables without losing the settings that keep the engine running in the background. This addresses a black `node.exe` window that could appear at startup.
- **Claude Code Auto Mode ([#35](https://github.com/chipfighter/context-attachment-manager/issues/35)).** CAM leaves reviewed tool input unchanged. After a clear, resume or fork, CAM checks which session requested the image. If it cannot verify the session, it declines the request.
- Long screenshot sessions in Codex can reuse earlier input more consistently when the active batch changes. The image index after compaction also contains less repeated text.
- If a new set of designs in Antigravity App exceeds the handoff limit, CAM can block an outdated selection for the same design.

### After updating

[Update CAM](https://github.com/chipfighter/context-attachment-manager/blob/v0.18.1/INSTALL.md#update) in each client you use. Fully quit and reopen Codex and Claude Desktop, restart any Claude Code CLI sessions, and launch Antigravity App through CAM. For handoff, use the same CAM release and local engine in both clients.

**Privacy.** With Auto-select on, handoff is automatic for eligible new PNG uploads. Descriptions, choices and requested originals can go to the other agent’s model provider. [Review the scope or turn off handoff](https://github.com/chipfighter/context-attachment-manager/blob/v0.18.1/INSTALL.md#visual-handoff) before working on confidential material.

### How we tested

On Windows 11, we verified that the engine started without a console and remained available for reuse. We tested Claude Code CLI in Auto Mode with simulated model responses and checked that the same image number returned the right original before and after clearing a session. The original Windows 10 setup and Claude Desktop’s cloud review still need confirmation.

Live Codex and Gemini models completed handoffs in both directions. In a separate test after compaction, Codex asked which version we meant and retrieved only the requested screenshot. [See the evaluations](https://github.com/chipfighter/context-attachment-manager/tree/v0.18.1/eval).

<details>
<summary>Technical details</summary>

This is the first published release in the 0.18 series. The earlier v0.18.0 tag remains available for reference.

Windows PowerShell now reads the launch data as a UTF-8 JSON document. The fixed command verifies the detached startup flags before process creation. Claude Code binds each fetch to the host tool call ID and current session through a one-time local record.

The two desktop pairs keep separate histories. Each handoff supports up to 20 PNGs. The local index expires seven days after the upload or a linked change of decision. [Claude Code integration](https://github.com/chipfighter/context-attachment-manager/blob/v0.18.1/eval/handoff/integration.md) · [Antigravity App integration](https://github.com/chipfighter/context-attachment-manager/blob/v0.18.1/eval/handoff/antigravity.md)

In three paired runs with 50 screenshots each, total input tokens fell by 40.4–42.0% versus stock Codex, including cached tokens. Uncached input increased across those runs. These results do not establish a cost reduction. [Measurements and limitations](https://github.com/chipfighter/context-attachment-manager/blob/v0.18.1/eval/production/cache.md#live-measurements)

The SDK preview is version 0.1.0. It requires Node.js 24+ and ESM. The host authorizes access, retains history and coordinates handoffs.

</details>

## [0.17.2] - 2026-12-15

This update fixes a duplicate setting that could stop Codex from starting, even when you used CAM only in Codex.

### Fixed

- CAM now recognizes its existing proxy settings when an editor changes the line endings in part of the file. It leaves the rest of the file as you wrote it.
- A separate CAM engine running for Antigravity or another app no longer takes over your Codex settings.
- CAM checks the proposed configuration before saving it and backs off if it detects another edit. The Windows recovery script can also remove both copies of the old proxy settings.

### After updating

Update any separate CAM installations, including Antigravity. Finish active tasks, fully quit the affected apps and reopen them. If Codex already stops with a duplicate key error, follow the [recovery steps](https://github.com/chipfighter/context-attachment-manager/blob/v0.17.2/INSTALL.md#recover-from-a-duplicate-proxy-setting) before reinstalling.

### How we tested

We reproduced the startup failure with one engine and with two. We checked that the repaired file matched the original byte for byte, tested separate and shared engines, and verified installation, upgrade and removal on Windows.

<details>
<summary>Technical details</summary>

The configuration editor preserves each line's LF or CRLF terminator. It can remove duplicate managed blocks for both `openai_base_url` and `features.respect_system_proxy`. CAM bundles the smol-toml parser to validate the proposed file locally without logging its contents.

Codex registers configuration maintenance for a specific engine instance and Codex home. CAM writers coordinate in that home, check for intervening edits and use an atomic rename for each replacement.

</details>

## [0.17.1] - 2026-12-14

Codex can keep sending just the new results in a long task when you change reasoning effort or more tools become available.

### Fixed

- Changing reasoning effort or loading more tools could make Codex start uploading earlier images again. CAM now recognizes these updates when they match the task history.
- Codex and Claude Code now show the installed CAM version when they connect to its tools.

### After updating

Wait for active tasks to finish, fully quit Codex, then reopen it and resume your task. This lets Codex try the faster connection again. If you also use Claude Code, update its plugin and restart it when convenient.

### How we tested

On Windows, we resumed a long Codex desktop task after a restart. Codex sent a test image once and left it out of the next five requests. We also checked that both plugins reported the correct version.

<details>
<summary>Technical details</summary>

CAM verifies reasoning updates and deferred tool notices against the Codex rollout before extending the WebSocket prefix. A full replay places the image note at the same point as incremental delivery. The HTTP fallback for multiple distinct images of the same dimensions in one tool result is unchanged.

In a separate 52-step test with the Codex CLI and a simulated upstream, CAM handled a reasoning effort change and two rounds of compaction. All five retrieved images matched their originals byte for byte. The MCP server now reads its version from the plugin manifest.

</details>

## [0.17.0] - 2026-12-14

Codex can now keep working with full-size images during a long task without uploading them again at every step.

### New

- With **Auto-select** on, CAM can use Codex's existing connection to send just the new tool results as a task progresses. This works in the main task when you sign in with ChatGPT and Codex uses its official WebSocket connection. There is no new setting.
- If a tool returns several different images of the same dimensions together, CAM lets Codex send the full request over HTTP so the model can compare them. Images can be uploaded again on that path.

### Fixed

- A retry of an earlier Codex request could pick up a filename, note or compaction from later in the conversation. CAM now uses the history that belongs to the request.
- If part of a Codex conversation is missing, CAM now reports that it cannot verify the requested image instead of returning a different image under the same ID.

### After updating

Restart Codex and start a new task. To update manually, rerun the [Codex install command](https://github.com/chipfighter/context-attachment-manager/blob/v0.17.0/INSTALL.md#one-command) first. If you also use Claude Code, keep both plugin copies up to date.

### How we tested

On Windows, we asked Codex to read small details from similar images after dozens of tool calls. It got the same answers with both connections. We also checked that it could retrieve the original image after a disconnect, a restart and two rounds of compaction.

<details>
<summary>Technical details</summary>

In [three paired Codex CLI runs](https://github.com/chipfighter/context-attachment-manager/blob/v0.17.0/eval/issue33/production_CN.md) with 50, 60 and 70 tool calls, the model received six synthetic PNGs per task in separate results. Compared with forced HTTP, image transmissions fell from 717 to 18 and measured upstream bytes fell by 96.22%. Both paths scored 72/72 on visual checks. The share of input tokens served from cache was 96.12% over HTTP and 97.14% with incremental delivery. Cache reuse and elapsed time varied between runs.

In a separate local simulation of [#33](https://github.com/chipfighter/context-attachment-manager/issues/33), eight images appeared in 427 requests. HTTP sent them 2,152 times in total. WebSocket sent them eight times with a continuous connection and 16 times with one late reconnect. This replay used a simulated server. We have yet to reproduce the reporter's macOS desktop workload.

CAM preserves image bytes, dimensions, order and detail settings. Changes to image selection, an unverifiable history or unsupported media can require a full request. Native audio and video still use HTTP. Retrieving an original depends on Codex retaining its history.

</details>

## [0.16.1] - 2026-12-13

CAM now handles larger media collections in Antigravity chats and keeps tool images together in Codex and Claude Code.

### New

- CAM can process larger Antigravity requests in the background. If a follow-up used to hit the local size limit, try it again in the same chat.

### Fixed

- In Antigravity, Gemini keeps the video and audio available while it works, even if it lists files or runs a command. CAM waits until Gemini answers and you send a follow-up before skipping repeated uploads.
- In Codex and Claude Code, automatic image selection could hide the first few frames of a long sequence before the model saw them. It now keeps each new batch together.
- Claude Code now keeps the latest batch of images available after compaction even if the conversation summary appears twice.
- If Node.js uses an HTTP proxy, CAM can now check and restart its local engine without sending those requests through the proxy.
- Large Antigravity chats can include tool results with fields named `inlineData` without CAM mistaking ordinary text for encoded media.

### After updating

Quit Antigravity and stop its separate CAM engine. Repeat the [Antigravity setup](https://github.com/chipfighter/context-attachment-manager/blob/v0.16.1/INSTALL.md#google-antigravity-app) from the new release folder with the same data directory and port. If you use Codex or Claude Code, restart it after updating the plugin.

### How we tested

On Windows, we asked Gemini in Antigravity about the colors in a silent video and a locker number in a separate recording. It chose the right file to reopen each time and answered both questions correctly. In local tests, we replayed large requests and checked that outgoing requests included each new batch of images in full.

<details>
<summary>Technical details</summary>

The default decoded request limit for Gemini in Antigravity rises from 128 MiB to 256 MiB. The limit includes Base64 data and applies before CAM removes eligible media. The remaining JSON has a 128 MiB default limit. An explicit [`CAM_MAX_BODY_MIB` setting](https://github.com/chipfighter/context-attachment-manager/blob/v0.16.1/INSTALL.md#long-screenshot-sessions) still takes precedence. Upstream limits still apply.

In a Windows loopback test, the proxy reduced a 142,001,026-byte follow-up containing three previously read videos to 1,171 bytes. Plain and gzip requests produced identical decoded output. A 272,001,034-byte request was blocked locally. These tests used a simulated upstream.

With a 6.24 MB video and live Gemini, four requests crossed the streaming threshold. The text follow-up shrank from 8,386,926 to 72,354 bytes. Gemini then reopened the video on its own and reported the three colors in order. Both uploads matched the original byte for byte.

Antigravity requested both frames and audio even for a silent MP4. CAM also recognizes full static MP4 reads that request frames alone. We tested that case offline.

</details>

## [0.16.0] - 2026-12-13

Google Antigravity App can now skip uploading the same MP4 and MP3 files on every follow-up and read them again when Gemini needs a closer look.

### New

- On Windows, macOS and Linux, ask Gemini to read local videos and audio files with `read_file`. It gets the first batch in full. You can then ask for a summary without sending those files again, or check a sound without uploading the video.
- On Windows, one command starts CAM and opens Antigravity. A desktop shortcut is optional. On macOS, open **Antigravity (CAM)** from Applications.

### Fixed

- When Antigravity saves a large image to disk and returns only its path, CAM can now send Gemini the requested image from the session index.
- Thanks to [@lin-coco](https://github.com/lin-coco) for reporting the repeated uploads in [#28](https://github.com/chipfighter/context-attachment-manager/issues/28) and contributing the [image fix](https://github.com/chipfighter/context-attachment-manager/pull/31) and [launcher improvements](https://github.com/chipfighter/context-attachment-manager/pull/32).

### After updating

Quit Antigravity and stop its separate CAM engine. Repeat the [Antigravity setup](https://github.com/chipfighter/context-attachment-manager/blob/v0.16.0/INSTALL.md#google-antigravity-app) from the new release folder using the same data directory and port. Keep the original media files in place so Gemini can read them again.

### How we tested

We used a Google account and live Gemini in Antigravity App on Windows. We checked that a text follow-up skipped both files and that Gemini could read each file separately to answer questions about the picture and the sound.

<details>
<summary>Technical details</summary>

CAM changes only the outgoing copy of a recognized `read_file` result. Direct uploads, partial reads and ambiguous results pass through. If a later read fails or returns different bytes, CAM preserves the versions still present in the app's history. It never opens a path from a model request.

Re-reading a file can add a tool call and increase uncached input. The local 128 MiB request limit applies before the rewrite. See [request limits](https://github.com/chipfighter/context-attachment-manager/blob/v0.16.0/INSTALL.md#long-screenshot-sessions).

</details>

## [0.15.1] - 2026-12-11

Codex can now keep applying your image selection in longer screenshot-heavy chats, even when the history grows past the old size limit.

### New

- You can [adjust the request size limit](https://github.com/chipfighter/context-attachment-manager/blob/v0.15.1/INSTALL.md#long-screenshot-sessions) without editing the plugin. Most people can leave it at the default.

### Fixed

- Previously, a large request could skip image selection and send every screenshot, including images you had unchecked. CAM now processes large Codex histories one image at a time. Thanks to [@go-burn](https://github.com/go-burn) for tracking this down in [#30](https://github.com/chipfighter/context-attachment-manager/issues/30).
- If a request that needs image selection exceeds the limit, CAM stops it locally and tells you what happened. The panel keeps the size of the last request actually sent.

### After updating

Restart Codex and try the same chat again. You can leave Auto-select on and keep your existing selections.

### How we tested

On Windows, we replayed a request the same size as the one reported. Of 32 earlier screenshots, CAM replaced 31 and kept the one set to send every turn. Both that screenshot and a new image matched their originals byte for byte. We also verified that requests over the limit never reached the test server.

<details>
<summary>Technical details</summary>

The decoded limit defaults to 256 MiB for managed Codex requests and 128 MiB for other managed requests. Set `CAM_MAX_BODY_MIB` to an integer from 1 to 512 to override it. The local proxy returns HTTP 413 for oversized requests and HTTP 400 if it cannot safely finish a streamed rewrite.

The loopback test used synthetic images and a simulated upstream. The decoded request shrank from 135,929,414 to 5,751,635 bytes with both identity and zstd encoding. Run `node spike/src/large-codex-request.ts` with or without `--zstd` to reproduce it. The original macOS desktop session and its provider's HTTP/2 reset still need a hands-on retest.

</details>

## [0.15.0] - 2026-12-11

Context Attachment Manager now supports **Google Antigravity App** with your existing Google account. No API key is required.

### New

- **Automatic image selection in Antigravity.** Images from earlier turns become short references. When the agent needs to see one again, it can fetch the original by ID. Thanks to [@lin-coco](https://github.com/lin-coco) for describing the 28-image session in [#28](https://github.com/chipfighter/context-attachment-manager/issues/28).
- **Setup and removal from the command line.** CAM prints launch instructions for Windows and macOS. You can restore your previous MCP settings with `cam disconnect antigravity`.

### Fixed

- CAM now recognizes images embedded in Gemini tool results, including the format Antigravity uses with Google sign-in. Previously those images could be sent again on every turn. CAM preserves video, file references and images that a tool's structured output explicitly links to.
- The engine now checks that a saved route still points to the agent and service it was created for before forwarding a request.

### After updating

Follow the [Antigravity setup guide](https://github.com/chipfighter/context-attachment-manager/blob/v0.15.0/INSTALL.md#google-antigravity-app). Quit the app completely, start CAM and use the printed launch command whenever you want CAM active. Other agents need no new setup.

### How we tested

In the Windows app, we loaded 28 different images. The next request contained no image data. The agent fetched images 1, 14 and 28, and all three matched the originals byte for byte. The following turn again contained no image data.

<details>
<summary>Technical details</summary>

The test used Antigravity 2.39 with real Google sign-in and model discovery, 28 synthetic 1920×1080 PNGs from an MCP tool, and simulated replies at the local proxy's upstream boundary. The second request shrank from 451,818 to 92,668 bytes. We did not measure cloud model latency or quota use. The macOS desktop app still needs a hands-on test.

The launch command sets `CLOUD_CODE_URL` for the app session. The Antigravity route accepts only the Google Code Assist HTTPS origins. If the request lacks a compatible `cam_view_image` tool, CAM leaves the images in place.

</details>

## [0.14.0] - 2026-12-03

Four more agents—WorkBuddy, Gemini CLI, DeepSeek Harness and Hermes Agent—are now live-tested, Hermes Agent gets a native in-process plugin, and the shared local engine isolates concurrent multi-agent sessions while using less memory.

### New

- **Hermes Agent plugin.** A native Python plugin (`plugin/src/adapters/hermes`) runs inside Hermes Agent's own process with no extra Node.js proxy or third-party dependencies. Earlier turns' images become short ID placeholders across OpenAI Chat, OpenAI Responses (Codex) and Anthropic Messages providers, and the model fetches originals back on demand with `cam_view_image`. `cam detect` now recognizes Hermes Agent shell sessions and prints the install steps.
- **WorkBuddy, Gemini CLI and DeepSeek Harness tested live.** Six agents are now live-tested end to end: Codex, Claude Code, WorkBuddy, Gemini CLI, DeepSeek Harness and Hermes Agent.
- **Automatic cleanup of old cached images.** Cached image files saved for proxy-based agents without a panel are now swept once they are no longer referenced by any active session index.

### Fixed

- **No cross-session image mix-ups.** When several sessions or different agents share one local engine at the same time, image lookups are now bound to the session that recorded the image. Two concurrent sessions that both have an `IMG-001` can never fetch each other's images, and the old fallback that returned another session's latest image has been removed.
- **WorkBuddy tool discovery and image fetching.** `cam connect workbuddy --apply` now marks the plugin's MCP server with `alwaysLoad: true` so `cam_view_image` is available from the first turn instead of hidden behind ToolSearch. When WorkBuddy collapses a fetched image into an `[Image unchanged]` placeholder in the same turn, the engine restores the original image for that turn so the model can see what it asked for.
- **Gemini CLI fetched images.** Fixed detection of fetched copies returned inside Gemini CLI's `<untrusted_context>` `functionResponse.response.output` wrapper, so a fetched image folds back into a one-line note on the following turn instead of being sent again.
- **Lower memory and smoother multi-agent sharing.** Each MCP server process now loads only the adapter for the agent running it (Codex, Claude Code or core) instead of loading every host module. The shared engine skips parsing pass-through requests that carry no images, runs compression and decompression asynchronously with safety limits, avoids retiring while active requests or connected agent sessions are running, and rejects mismatched data-directory port collisions.

### After updating

- **Codex and Claude Code**: if you have version 0.13 or later from GitHub, the plugin updates itself within about a day. Restart Codex or open a new Claude Code session to use the update. From an earlier version, [update by hand once](https://github.com/chipfighter/context-attachment-manager/blob/v0.14.0/INSTALL.md#update).
- **WorkBuddy, Gemini CLI and other connected agents**: pull the updated repository, rerun `cam connect <agent> --apply` (for WorkBuddy this enables `alwaysLoad: true` in `.mcp.json`), and restart the agent.
- **Hermes Agent**: copy or symlink `plugin/src/adapters/hermes` to `~/.hermes/plugins/context-attachment-manager` and run `hermes plugins enable context-attachment-manager`. See [INSTALL.md](https://github.com/chipfighter/context-attachment-manager/blob/v0.14.0/INSTALL.md#other-agents).

### How we tested

- **Live agent runs on Windows.** In isolated temporary homes with local model upstreams, we ran multi-turn end-to-end tests against **WorkBuddy** (`@genie/agent-cli 2.165.0`), **Gemini CLI** (`0.72.0`, API-key auth), **DeepSeek Harness** (`0.2.3-alpha.3`) and **Hermes Agent** (`0.18.2`). Each verified earlier-turn offloading, on-demand `cam_view_image` retrieval and next-turn folding; Hermes Agent and the shared local engine were also verified with concurrent Session A and Session B both fetching `IMG-001` with zero cross-session leaks.
- **Unit tests and CI.** All 433 unit tests passed locally on Windows, including new tests for cross-session isolation, WorkBuddy `[Image unchanged]` restoration, Gemini CLI `<untrusted_context>` fetched-copy handling, lazy MCP host loading, async bounded proxy compression, orphan blob cleanup and the Hermes Python plugin. Claude Code paths were verified via local loopback unit tests rather than a live Claude account. Release checks cover unit tests, plugin startup, installation, upgrades and removal on Windows, macOS and Linux.

<details>
<summary>Technical details</summary>

- **Session-bound fetches & engine lifecycle** (`core/request-index.ts`, `core/images.ts`, `engine.ts`, `proxy.ts`, `adapters/pi/`): core-managed image placeholders now carry session-bound 24-hex refs (`IMG-001-<24HEX>`), and the old `latest.json` cross-session fallback is removed. Health and retire checks verify `dataDirId` so separate profiles cannot retire each other's engine; idle checks honor in-flight work and connected agents; write-authority guards prevent a retiring engine from overwriting shared state.
- **Lazy MCP host loading** (`plugin-server.ts`, `mcp-core.ts`, `mcp-codex.ts`, `mcp-claude.ts`): split host-specific MCP handlers so core-only agents and single-host runs dynamically load only their own host module.
- **Proxy fast paths & memory** (`proxy.ts`, `core/engine/transport.ts`, `core/engine/upstream.ts`, `core/png.ts`, `adapters/claude/engine.ts`): pass-through POST bodies skip full JSON parsing, system proxy discovery refreshes asynchronously, gzip/deflate/brotli and PNG inflate use async bounded streams, and Claude fallback image encoding is deferred lazily. `core/disk-cache.ts` sweeps unreferenced platform image blobs under write authority.
- **WorkBuddy & Gemini CLI fixes** (`adapters/workbuddy/platform.ts`, `adapters/protocols/any.ts`, `adapters/protocols/gemini/rewrite.ts`): WorkBuddy MCP config sets `alwaysLoad: true`; `restoreDedupedChatFetches()` verifies session-bound refs against the session's `RequestIndex` to restore current-turn `[Image unchanged]` tool results without leaking forged or prior-turn refs. Gemini's `geminiImages()` inspects `functionResponse.response.output` and strips leading `<untrusted_context>` tags before matching fetched IDs.
- **Hermes Agent plugin** (`adapters/hermes/__init__.py`, `adapters/hermes/offload.py`, `adapters/hermes/plugin.yaml`, `platforms.ts`, `cam.ts`): stdlib-only Python plugin registering `llm_request` middleware (OpenAI Chat, OpenAI Responses / `codex_responses`, Anthropic Messages with signed-thinking block guard) and the multimodal `cam_view_image` tool with atomic per-session disk cache under `$HERMES_HOME/cache/cam/<sha256[:32]>/`. `detectPlatform()` checks session-scoped Hermes variables (`HERMES_SESSION_ID`, `HERMES_SESSION_KEY`, `HERMES_INTERACTIVE=1`) rather than global `HERMES_HOME`.

</details>

## [0.13.3] - 2026-11-28

On Windows, the local proxy starts in the background without opening a black `node.exe` window.

Thanks to [@xugo42](https://github.com/xugo42) for reporting [#24](https://github.com/chipfighter/context-attachment-manager/issues/24) and tracing it to the way the proxy is started.

### Fixed

- **A black window on Windows.** On some Windows computers (reported on Windows 10), starting the local proxy opened a black `node.exe` window showing its startup log. Closing the window stopped the proxy, and the next start opened the window again. The proxy now starts without any console window. It still keeps running when a single Codex task or Claude Code session ends.

### After updating

- If you have version 0.13 or later from GitHub, the plugin updates itself within about a day. Restart Codex or open a new Claude Code session to use the update. The new version replaces the proxy that the old one started, and the old proxy's window closes. From an earlier version, [update by hand once](https://github.com/chipfighter/context-attachment-manager/blob/v0.13.3/INSTALL.md#update).

### How we tested

- On Windows 11 we started the proxy the way the plugin does, before and after the change. Before, it had a console (hidden on that computer). After, it has none, answers its health check and keeps running, also when a Codex thread starts it. We have no Windows 10 computer to test on. The proxy no longer has a console, so no window can open for it.
- On Windows, the unit tests now check that the proxy has no console. The release checks cover startup, installation, upgrades and removal on Windows, macOS and Linux.

<details>
<summary>Technical details</summary>

- `startOutsideJob` (`engine.ts`) passes `CreateFlags = 8` (`Detached_Process`) along with `ShowWindow = 0` in `Win32_ProcessStartup`, as the detached child fallback already did. `ShowWindow = 0` alone left a visible console on the reporter's Windows 10 19045. WMI rejects `CREATE_NO_WINDOW` with return value 21. The engine's parent is still `WmiPrvSE.exe`, so it stays outside the plugin service's job.
- Processes the engine starts already use `windowsHide`. The `where codex` lookup in `findCodexCli` now uses it too.

</details>

## [0.13.2] - 2026-11-27

Long image-heavy sessions use less memory, and Codex and Claude Code can share the local proxy when several sessions start at once.

Thanks to [@TeapoyY](https://github.com/TeapoyY) for reporting the problems, contributing the startup and cache fixes, and adding regression tests in [PR #22](https://github.com/chipfighter/context-attachment-manager/pull/22).

### Fixed

- **Duplicate proxy starts.** If another session has just started the proxy, a session waiting to start it checks again and can reuse it. The installer still switches to the intended version when it needs to.
- **Memory use in long sessions.** The plugin can look up earlier images and Claude PDFs in their original conversation records. Switching between large conversations keeps less attachment data in memory.
- **Disk use.** The plugin trims rebuildable image fingerprints, rotates diagnostic logs, and removes temporary backups after a successful install or recovery. Stored originals used by platforms without a panel stay available by image ID.
- **Slow process checks.** If the system takes too long to report which apps are open, the check times out and leaves the proxy running. Checks no longer pile up.

### After updating

- If you installed the earlier 0.13.2 build before November 27, follow the [manual update steps](https://github.com/chipfighter/context-attachment-manager/blob/v0.13.2/INSTALL.md#update) to get the memory fixes. Both builds use the same version number.
- If you have version 0.13 or later from GitHub, the plugin updates automatically. Restart Codex or open a new Claude Code session to use the update. From an earlier version, [update by hand once](https://github.com/chipfighter/context-attachment-manager/blob/v0.13.2/INSTALL.md#update).

### How we tested

- On Windows we compared memory use in long image-heavy sessions and checked that every image could still be fetched by its original ID with identical contents.
- The release checks cover startup, installation, upgrades, and removal on Windows, macOS, and Linux.

<details>
<summary>Technical details</summary>

- The engine supervisor checks health again under the startup lock and applies the existing build and version policy. Client process checks run one at a time with a 10-second timeout.
- Parsed histories and rebuildable media share an estimated per-process cache budget. The proxy keeps compact request statistics during a streaming reply.
- The HTTP proxy test suites use separate loopback port ranges to avoid collisions with each other and with ephemeral ports.

</details>

## [0.13.1] - 2026-11-23

Installing and updating the plugin in Claude Code no longer hangs on networks where SSH to GitHub stalls, and updates hold up better on slow networks.

### Fixed

- **Installing or updating in Claude Code could hang.** On computers where Claude Code can sign in to GitHub over SSH, it downloaded the plugin over SSH, which stalled on some networks. The marketplace now gives the plugin's HTTPS address, so the download goes over HTTPS, through your proxy if you have one. This already applied to 0.13.0 from the moment the fix was published.
- **Updates on slow networks.** The plugin waits up to 10 minutes for each step of an update instead of 3, and when a step runs out of time, it also stops the programs that step started.

### After updating

- If you have 0.13.0 from GitHub, the plugin installs this version by itself within about a day: Codex uses it after it restarts, and in Claude Desktop new sessions use it.
- From a version before 0.13, update by hand once. See the [update instructions](https://github.com/chipfighter/context-attachment-manager/blob/v0.13.1/INSTALL.md#update).

### How we tested

- **Claude Code.** On a computer where SSH to GitHub signs in but then stalls, `claude plugin update` hung with the old marketplace entry. With the new one, a fresh install from GitHub, and updates from an install made with the old entry (up a version, back down and up again), all downloaded over HTTPS in 7 to 21 seconds. An install already at the latest version was left as it was.
- **Time limits.** On Windows, macOS and Linux, a command that outlives its time limit is now stopped together with the program it started. The release checks also cover plugin startup, installation, upgrade and removal on all three.

<details>
<summary>Technical details</summary>

- `.claude-plugin/marketplace.json` names the plugin `{ "source": "url", "url": "https://github.com/chipfighter/context-attachment-manager.git", "ref": "v<version>" }` instead of a `github` source: Claude Code 2.1.330 clones a `github` source over SSH whenever `ssh -T git@github.com` succeeds. `release.yml` checks the HTTPS address.
- `core/update.ts`: a command may take 10 minutes (`COMMAND_TIMEOUT_MS`); a command that times out is stopped with its children (`taskkill /T` on Windows, its process group elsewhere). The service holding `state/update.lock` touches it every minute, so a long check is not taken over after 15 minutes.

</details>

## [0.13.0] - 2026-11-23

The plugin now updates itself, and in Claude Code it manages PDFs as well as images.

### New

- **Updates itself.** When the plugin was installed from GitHub, it asks GitHub about once a day whether there is a new release, and installs it in the background with Codex's or Claude Code's own command line. Codex uses the new version after it restarts; in Claude Desktop, new sessions use it. Running tasks are not interrupted. If an install fails, the version you have keeps working and the plugin tries again later. The check carries nothing about you. To turn it off, click the request card at the bottom of the panel, then **Turn off updates**. A plugin installed from a local folder is left alone.
- **PDFs in Claude Code.** When Claude Code reads a PDF, it sends the whole file again with every message. With **Auto-select** on, a PDF read in an earlier turn now goes out as a short placeholder with an ID such as `PDF-001`, its page count, whether it is text or scanned, and the start of what the model said after reading it. When the model needs the file again, it fetches only the pages it needs, by ID and page number, and those pages stay in the conversation. Text PDFs and scans both work.
- **The plugin's version in the panel**, with the update status. A note says when a new version is waiting for a restart, and another one, with a link to the release notes, once it runs.

### Fixed

- **Claude Code sent the previous turn's images once more.** Claude Code sometimes sends a turn's first request a moment before it saves your message. The plugin then still took the previous turn for the current one, and sent its images in full once more. They now go out as placeholders from the first request on.

### After updating

- This is the last version to update by hand; versions before 0.13 cannot update themselves. See the [update instructions](https://github.com/chipfighter/context-attachment-manager/blob/v0.13.0/INSTALL.md#update).
  - **Codex**: run the one command again, then restart Codex.
  - **Claude Desktop**: run `claude plugin marketplace update codex-attachment-manager`, then `claude plugin update codex-attachment-manager@codex-attachment-manager`, and start a new Code session.
- In Claude Code sessions that already read PDFs, the PDFs become placeholders with your next message, so that message is processed again from the first PDF onward.

### How we tested

- **Updates.** On throwaway Codex and Claude Code installs, the plugin updated itself from 0.11.5 to 0.12.0: Codex in 10 seconds, while another process was using the old version's folder, and Claude Code in 15 seconds. Marking the older release as the latest made both go back.
- **PDFs.** In real Claude Code sessions on Haiku 5.5 and Sonnet 5.5, the model read a 4-page text PDF and a 2-page scan, then answered questions about single pages. Every request was accepted, the model fetched the page it needed by ID and page number, and it answered correctly. From the turn after, each request was about 175 KB smaller for the two files. In 4 of the 8 runs of the final version, the model added that it had not checked a page again or had not seen it, while its answers stayed right; with the same steps on images, Haiku 5.5 does this too.
- **Cutting pages.** The engine cut pages out of 22 PDFs on our machine, including LaTeX papers, manuals, files printed from a browser and a book of 1,589 pages. Each copy held exactly the pages asked for; most took a few milliseconds, the book about 150 ms.
- **Codex.** What Codex sends to the model is unchanged. The release checks cover plugin startup, installation, upgrade and removal on Windows, macOS and Linux.

<details>
<summary>Technical details</summary>

- Updates (`core/update.ts`, `adapters/codex/update.ts`, `adapters/claude/update.ts`): the plugin follows GitHub's latest release (one `HEAD` request for `/releases/latest`, through the engine's outbound proxy), up or down, so a rollback works. The plugin service checks 2 minutes after it starts and then every 6 hours; it asks GitHub at most once in 20 hours (6 after a failure), one check at a time per machine (`state/update.lock`); the state is in `state/update.json`. Codex: the `ref` of the plugin's own marketplace in `config.toml` moves to the new tag (backed up, put back if the refresh fails), then `codex plugin marketplace upgrade` (up to twice, checked), and `codex plugin add` only if that did not install it; older versions' files are kept for the services still running from them. Claude Code: `claude plugin marketplace update` and `claude plugin update --scope user`. Claude Desktop starts its sessions with `DISABLE_AUTOUPDATER=1`, so Claude Code's own plugin updates never run there. `.claude-plugin/marketplace.json` now names the release tag as the plugin's source, and `release.yml` checks it. `CAM_AUTO_UPDATE=0` turns updates off; `CAM_UPDATE_LATEST=v<version>` pins a version.
- PDFs: `core/pdf.ts` reads the page count and the pages with a font (text pages), and cuts pages into a new PDF without a library. It finds objects by reading the file from its start, also inside object streams, makes what a page inherits from the page tree its own, and renumbers everything; an encrypted or unreadable file goes out whole. `adapters/protocols/anthropic-messages/documents.ts` replaces document blocks and the fetch tool's markers; `adapters/claude/claude-pdfs.ts` decides which. Under Claude Code, `cam_view_image` takes ids such as `PDF-001` and `pages` such as `"3"` or `"2-4"`; the plugin service answers with a marker that the engine replaces with those pages in every request from then on.
- Turns: a request that ends with a user message the transcript does not have yet counts as the next turn (`promptPending` in `adapters/claude/engine.ts`).

</details>

## [0.12.0] - 2026-11-22

The panel lets you browse images by character, place, screen and document. Long turns full of screenshots stay small, and image generation through a proxy no longer gets cut off.

### New

- **Browse by character and place.** The panel sorts images into Characters, Places, Screens, Documents and Other, with one card per name. A character's card shows their design images first, then the shots they appear in. A place's card shows every image of that place, and a screen's card groups screenshots by page. **Timeline** keeps the turn-by-turn list. A search shows matches from every category.
- **The model names what each image shows.** When it first sees an image, the model starts the image's note with a category and a name, such as a character's name or a place. It also lists the characters in the picture, and it can cover a run of near-identical screenshots with one note. The panel sorts images by these notes, and after a compaction the model uses them to tell the images apart. Notes from earlier versions are still sorted.
- **Long turns of screenshots.** When tools return many screenshots in one turn, as in computer use, the older ones in that turn become placeholders in batches of ten, and the newest five stay. The model can fetch any of them back.
- **A tidier panel.** The request card is now one line at the bottom; click it for the details. Images are no longer grayed out when automatic selection is on. The preview has a **Copy ID** button.

### Fixed

- **Image generation through a proxy.** Some proxies close a connection that stays quiet for 60 seconds, which cut off long image generations and long thinking. The local proxy now keeps one HTTP/2 connection open to the service and pings it while it waits. Requests also start faster.
- **The local proxy stays up.** On Windows it no longer stops when Codex closes the plugin's process. It also keeps running after unexpected errors, and Codex no longer starts extra copies of it when it is just busy.
- **Images in a session's first message.** In Claude Code, these sometimes went out before Claude Code had saved them, so the model never noted them. The next turn now asks for their notes.
- **Codex tasks with several branches.** After you went back to an earlier point in a Codex task, the panel could fail to load the task's images. It now finds the branch Codex is using. Thanks to [@IbukiFuko](https://github.com/IbukiFuko) for the fix ([#21](https://github.com/chipfighter/context-attachment-manager/pull/21)).

### After updating

- **Codex**: quit Codex first, then rerun the installer and start Codex again. This version changes how the local proxy starts. See the [update instructions](https://github.com/chipfighter/context-attachment-manager/blob/v0.12.0/INSTALL.md#update).
- **Claude Desktop**: update the plugin and start a new Code session.
- In tasks you already have, each image's placeholder changes once, because notes can now be a bit longer. The first message after the update is processed again from those images onward.

### How we tested

- **Compaction eval.** In Claude Code on Sonnet 5.5, we ran a 16-turn short-film task whose images exist only in the conversation, compacted it, and then asked about the images. With the plugin it got 20 of 20 right; without it, 8 of 20. Its largest request was 41,859 tokens instead of 110,671, at about the same cost. See the [compaction comparison](https://github.com/chipfighter/context-attachment-manager/blob/v0.12.0/eval/compaction/README.md).
- **Notes in Claude Code.** Haiku 5.5 and Sonnet 5.5 wrote the new notes: a category and a name for every image, characters listed, ratings recorded. They also kept the notes out of their replies.
- **Screenshots in one turn.** In Claude Code on Sonnet 5.5, the model paged through 25 screenshots in one turn. Every request was accepted, and each carried at most 14 originals from that turn. The model found the page it was asked about, and on the next turn it fetched an earlier screenshot back.
- **Proxy.** We tested the HTTP/2 connection through a real proxy against both services. The connection survived 75 seconds of silence, and reusing it cut a request's start from 562 ms to 115 ms.
- **Codex.** We could not run the Codex self-tests for this version, because our test quota had run out. The release checks cover plugin startup, installation, upgrade and removal on Windows, macOS and Linux.

<details>
<summary>Technical details</summary>

- Feature lines: `[//]: # (cam IMG-015 place: rainy street | Lin Xia, ginger cat | medium shot, red umbrella)`. The categories are character, place, screen, document and other (in Chinese 角色、场景、界面、文档、其他). An id range (`IMG-020~IMG-034`) covers a run of screenshots. `lineParts` in `core/notes.ts` reads a line, and lines in the v0.8–v0.11 form are still read. Placeholders cut lines at 40 wide characters instead of 30.
- Panel data: each image carries `group` (category, card, page, characters, run) instead of `scene`. The views and cards are built in `panel.html`.
- Screenshots within a turn: `inTurnOut` in `core/session.ts` keeps the newest 5 tool images of the current turn and leaves out the older ones in batches of 10. Their placeholders say “this turn”, and in Claude a batch shares one note.
- Late images: when the engine sends an image before the transcript has it (`lateContent`), it remembers the content for the session. The next turn sends the image once more as “included, no feature line yet”, with a note naming it; at most 5 images are sent this way.
- Upstream (`core/engine/upstream.ts`): an HTTP/2 session per service with a PING every 15 seconds. A request known not to have reached the service is retried once, and a connection attempt times out after 20 seconds. A response cut off midway is not passed on as complete. Services that only speak HTTP/1.1 use the previous path; `CAM_UPSTREAM_H2=0` turns HTTP/2 off.
- Engine lifecycle: writing logs and statistics no longer throws, and renames are retried on Windows. Uncaught errors are logged as `engine-error`, and the engine keeps running. A health check that times out while the port still accepts connections counts as busy, and only one process at a time may start the engine. Proxy settings are reread every minute. On Windows the engine starts through WMI (`Win32_Process.Create`), outside the plugin server's job object; `CAM_ENGINE_START=child` keeps the previous way. A request body is decoded and parsed once.
- Codex branches (#21): when a thread has several latest rollout segments, the index reads `threads.rollout_path` from Codex's state database (`state_5.sqlite` under `sqlite_home`), read-only through `node:sqlite`, and follows that segment. If the lookup fails, the index reports the ambiguity as before.

</details>

## [0.11.5] - 2026-11-20

CAM reads Windows proxy settings without opening a terminal window.

### Fixed

- On Windows, reading proxy settings in the background could open a black terminal window or show error `0x800700e8`. CAM now hides the window when reading both system proxy settings and saved proxy environment variables. Thanks to [@ryanye981006-sudo](https://github.com/ryanye981006-sudo) for reporting [#20](https://github.com/chipfighter/context-attachment-manager/issues/20) and verifying the proposed fix.

### After updating

- Rerun the Codex installer and restart Codex. In Claude Desktop, update the plugin and start a new Code session. See the [update instructions](https://github.com/chipfighter/context-attachment-manager/blob/v0.11.5/INSTALL.md#update).

### How we tested

- On Windows, we checked that both background commands stop opening a console window and that the registry queries return the same results. The release checks cover plugin startup, installation, upgrade, and removal on Windows, macOS, and Linux.

<details>
<summary>Technical details</summary>

- The two Windows `reg query` calls now pass `windowsHide: true` to `execFileSync`.

</details>

## [0.11.4] - 2026-11-20

Codex keeps its existing connection settings if the installer cannot start the local proxy.

### Fixed

- If a local port is unavailable, setup reports the affected port and stops before switching Codex to the proxy. Previously, the installer could report success and leave Codex unable to send messages. Thanks to [@IbukiFuko](https://github.com/IbukiFuko) for reporting [#19](https://github.com/chipfighter/context-attachment-manager/issues/19).

### After updating

- Rerun the [Codex installer](https://github.com/chipfighter/context-attachment-manager/blob/v0.11.4/INSTALL.md#update). If it reports a port conflict, free the reported port and rerun it. Restart Codex after setup succeeds.

### How we tested

- The install test holds the second local port open, verifies that the installer reports the conflict and preserves the connection settings, then releases the port and retries in the same test profile.
- The release checks cover plugin startup, installation, upgrade, and removal on Windows, macOS, and Linux.

<details>
<summary>Technical details</summary>

- `cam setup` and `cam install` wait for the engine health check before writing `openai_base_url` or `.env`. Startup readiness requires all supported loopback listeners. Port binding errors propagate to the installer as a nonzero exit.
- The engine waits for its listeners before reapplying a previously enabled route after a provider change.

</details>

## [0.11.3] - 2026-11-17

This update fixes a bug that could send deselected images in conversations with very large images.

### Fixed

- **Image selection in large requests.** A very large image could interrupt request processing, causing the plugin to send the original request with images you had deselected. The plugin now handles these requests and applies your selections. Thanks to [@inhm112](https://github.com/inhm112) for the fix in [#18](https://github.com/chipfighter/context-attachment-manager/pull/18).

### Documentation

- The README now has answers about installation, image handling, and prompt caching in all eight languages.

### After updating

- In Codex, rerun the install command and restart Codex. In Claude Desktop, update the plugin and start a new Code session. See the [update instructions](https://github.com/chipfighter/context-attachment-manager/blob/v0.11.3/INSTALL.md#update).

### How we tested

- The unit tests, plugin startup checks, and install script checks passed on Windows, macOS, and Linux.
- In an offline Codex test with two large synthetic images, both deselected originals were removed from the outgoing request.

<details>
<summary>Technical details</summary>

- The shared request engine scans JSON strings incrementally and preserves the existing check for integers that JavaScript cannot represent exactly.
- The regression test covers a 20-million-character inline image, escaped quotes, and an unsafe integer after the image.

</details>

## [0.11.2] - 2026-11-14

This update keeps the cache working in Codex after you comment on an earlier image, and the README now explains how the plugin is designed around the cache.

### Fixed

- **Comments on earlier images in Codex.** When you commented on an image from a few turns back, the plugin added your comment to the short text that stands in for that image. That changed an earlier part of the chat, so with your next message Codex processed everything after that image again instead of reading it from its cache. The text now stays as it first went out. Your comment is still kept: it is in the model's reply, the panel shows and finds it, and it goes with the image again after the next compaction.

### Documentation

- **How the plugin is designed.** A new README section, in all eight languages, shows with two figures why earlier images are replaced only once, why fetching an image back leaves the rest of the chat untouched, and what this costs compared with shrinking images or dropping early history.

### After updating

- Update the plugin in Codex and restart Codex.
- Nothing changes in Claude Code, which has worked this way since 0.10.

### How we tested

- All 345 local unit tests passed, two of them new for this fix, and GitHub CI passed on Windows, macOS, and Linux.
- On five real Codex tasks, we compared what the plugin changed in each request with how much Codex reported reading from its cache. Every time, the cache was read up to the place that changed.
- The feature-line test with a real model (`gpt-6-sol`, Chinese) passed all 15 checks. The compaction test passed 7 of 8: the model named the right image from the list without fetching the original, as it also did before this change.

<details>
<summary>Technical details</summary>

- The Codex adapter now shows, in a placeholder, only the ratings noted by the image's own turn, as the Claude Code adapter has since 0.10. For images from before Codex's latest compaction, placeholders and the list after the compaction item use the notes as they stood at that compaction.
- Measured with ChatGPT login and `gpt-6.1-sol`: the backend reads the prompt cache up to the first changed item, in steps of 128 tokens, with no cache breakpoints from the engine. The engine therefore places none for Codex. Codex logged in with an API key was not measured.

</details>

## [0.11.1] - 2026-11-13

This update brings missing images back to the Claude Code sidebar so you can open them and select them again after compaction.

### Fixed

- **Missing images in the Claude Code sidebar.** When Claude opened several images at once, some could be left out of the sidebar. The plugin now picks up those images from the session history. You can preview them and select which originals to send again after the conversation is compacted.
- **Notes and ratings on earlier images.** When restored images change the numbering in an existing session, the plugin matches earlier notes and ratings to the images they describe.

### After updating

- Reopen your Claude Code sessions to load the updated plugin.
- If you also use the plugin in Codex, update it there and restart Codex.

### How we tested

- Replayed 44 Claude Code sessions that had been compacted. The fix restored 14 images across 7 sessions.
- All 343 local unit tests passed, and GitHub CI passed on Windows, macOS, and Linux.

<details>
<summary>Technical details</summary>

- The Claude Code adapter now recovers parallel tool calls recorded after another call’s result or after Claude Code’s image-resize note.
- The adapter translates earlier image references using the numbering in effect when they were written. A regression test covers transcript updates that change which tool results belong to the active conversation.

</details>

## [0.11.0] - 2026-11-02

The plugin now works beyond Codex and Claude. Ten more agents leave earlier images out of each message and fetch back the one they need, your agent can install the plugin by itself, and switching models in Codex with a tool such as cc-switch no longer turns it off.

### What's new

- **Ten more agents.** WorkBuddy, OpenCode, Gemini CLI, pi, DeepSeek Harness, Qwen Code, Cline, Kilo Code, goose and Cherry Studio. Images from earlier turns stay out of your messages, and the model pulls back the one it needs by its number. There is no panel on these agents: it works on its own. They are new and were not tested on the agents themselves yet, so please [tell us](https://github.com/chipfighter/context-attachment-manager/issues) how it goes.
- **Your agent installs it for you.** Paste the sentence from the README to the agent you use. It finds out which agent it is running in from that agent's own signs, not from which model it is, sets the plugin up for that one, and keeps a record so it can be undone.
- **Switch models freely in Codex.** When a tool such as cc-switch points Codex at another provider, the plugin connects again within a moment, to the provider you picked, so your images keep being managed. Turn the plugin off in the panel to stop this.

### Fixed

- **File names for images Codex opens.** When Codex opened an image through a path it built in code (a folder plus the file name, for example), the image got no name in the panel or in the list after a compaction, so you could not refer to it by its file name. It now gets its name whenever the file name is written in the code.
- **No more names on the wrong image.** When Codex opened several images in one step and the name of one could not be told, the next one's name could land on it, and images the model fetched back in the same step could take a name too. A name now goes only to the image it belongs to; when that is unclear, the image gets none.

### After updating

- Restart Codex, and reopen Claude sessions that were open, so they use the new version.
- On another agent, paste the install sentence from the README to it, or follow [INSTALL.md](https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md#other-agents).

### How we tested

- Unit tests (338), including every request format the new agents use and what installing writes to each agent's settings and puts back.
- Model tests in Codex: Auto-select passed all 20 checks in Chinese and in English, and the feature notes all 18. In the compaction test the model opened two images in a loop, and their file names were not known; 0.10.0 misses them the same way.
- A live test in Claude Desktop: earlier images were left out, and the model fetched one back by its number.
- The image names in this machine's 163 Codex tasks, read with the old and the new version: 20 images got their name, none got a different one, and the 10 that lost theirs had a wrong one (mostly a folder name).
- The ten new agents were not run: their adapters follow each agent's code and docs.

<details>
<summary>Technical details</summary>

- The code is now in three layers ([design notes](docs/history/v0.11/plan.md)): a core that knows no platform, the panel (Codex desktop and Claude Desktop only), and a thin adapter per platform. A layer test keeps them apart; 668 rewrite cases stay byte for byte what they were; one contract test checks each request-format translator: OpenAI Responses, OpenAI Chat Completions (new), Anthropic Messages and Gemini (new).
- On the new agents the engine reads the images from the requests themselves, gives them ids by content, and keeps them in the data folder for `cam_view_image`. Automatic selection is always on; feature lines are off (a terminal would show them). A session is the one the agent's header names, else `x-cam-session` from our pi extension, else the first prompt.
- `cam detect` reads the variables each agent sets for its shell commands (`CODEX_THREAD_ID`, `CLAUDECODE`, `CODEBUDDY`, `OPENCODE`, `GEMINI_CLI`, `PI_SESSION_ID`, `DSH_SHELL`, `QWEN_CODE`, `CLINE_ACTIVE`, `KILO`, `GOOSE_TERMINAL`); `cam connect <agent> --apply` writes the base URL and the MCP server into the agent's settings and records each changed value for `cam disconnect`. It never copies a settings file, since those often hold API keys. goose (YAML) and Cherry Studio (settings in the app) get printed steps.
- DeepSeek Harness gets a dsh bundle that turns dsh's own `image-offload` row off and offloads earlier turns' images at each new turn, keeping dsh's over-budget offload as a fallback.
- The engine stays running while a plugin service of any agent checks in, not only while Codex or Claude runs. Session ids no longer have to be UUIDs.
- Codex: when config.toml no longer routes through the engine but the user enabled it, the engine routes it again to the provider now set (watched file, and a check every 15 s; three times in ten minutes stops it).
- The engine reads the `path` of each `view_image` call in code-mode source without running it, and takes its last string when that is an image file name: `p + "a.png"`, `` `${dir}/a.png` `` and `join(dir, "a.png")` give `a.png`; `p + name`, a bare `".png"`, `?:` and `||` give none.
- Images that `cam_view_image` returned in the same code are copies, known by the line before them, and take no name; the other images follow the calls in order only when their count matches the number of calls.

</details>

## [0.10.0] - 2026-11-01

Long conversations keep their images. When Codex or Claude Code compacts a long conversation, or when you go back to an earlier Claude session, the images from earlier turns are no longer lost: they keep their numbers, and the model can still tell which is which and open the right one again.

### What's new

- **Images survive compaction in Codex too.** Until now, when Codex compacted a long task, every image a tool had opened or generated disappeared from the model's view; only the images you uploaded stayed. Now they come back as a short list, each with what the model noted about it and what you said about it, and the model can open the original again when it needs to. The panel marks these images as from before the compaction.
- **A shorter list after a compaction.** Earlier images now take one line each, in Codex and in Claude Code. In a real session with 127 earlier images, that is about half the space they took before.
- **Better notes.** The model can correct a note it got wrong, an image you send twice is listed once, and if you stop a reply before the model has noted its new images, it notes them in the next one.

### Fixed

- **The plugin works in Claude Code again.** Since 0.9.0, Claude Code 2.1.309 and later skipped part of the plugin, so Claude sessions did not use it at all, even though the image tool still showed. If you use Claude Code, this is the main reason to update.
- **Claude sessions keep their images when you come back to them.** When you edit an earlier message in Claude Desktop, it carries on in a new session file. Before, the image numbers started over there and the model's notes could end up on the wrong image. Now numbers, notes and your checked images carry over, and notes already put on the wrong image in older sessions go back to the right one.
- **Compactions in Claude Code are no longer missed.** With Claude Code 2.1.304 and later, some compactions were not recognized, and none of the earlier images came back.
- **Lower cost in Claude Code.** Leaving earlier images out kept breaking Claude's prompt cache, so in our test a session with the plugin cost about twice as much as one without (since 0.4). It now costs about 1.3 times as much.
- **Smaller fixes:** images read several at once, or just as a request went out, could miss their number; long notes and your ratings were cut short; after a compaction, a small model sometimes stopped looking at the new images you named.

### After updating

- Reopen Claude sessions that were open, so they use the new version.

### How we tested

- A [long task in Claude Code](https://github.com/chipfighter/context-attachment-manager/blob/v0.19.0/eval/long-task/README.md), with 51 images, two compactions and a fork: the model answered 19 of 20 questions about earlier images with the plugin. Without it, it answered all 20, because these images were files on disk it could read again; images pasted into the chat have no such copy.
- A real long session with 152 images, replayed turn by turn with two compactions: the model picked the right image for all 12 questions asked after them.
- Unit tests, replays of real Codex and Claude sessions, a live test in Claude Desktop, and model tests in Codex (three checks failed, none because of this version's changes).

<details>
<summary>Technical details</summary>

- After Codex compacts a task, the images that tools viewed, generated or returned before the compaction go back into the request right after it: pinned images as originals, the others one line each (ID, name, source, turn, feature line, ratings). The same one-line list replaces one placeholder per image after a compaction on both platforms: for 127 earlier images an estimated 7–9K tokens per request instead of 17–20K.
- Claude Code 2.1.309 refused the plugin's Claude mod because it named environment variables through a variable; the mod now names each one directly.
- Claude Code 2.1.304 and later keep the last messages through a compaction; the plugin now links them the way Claude Code does.
- When Claude Desktop continues a session in a new transcript, the plugin follows it back to the earlier transcripts, also across several forks, and matches feature lines written under the renumbered IDs back to the right images. Resumed and forked sessions start with the previous session's checked, pinned and Auto-select settings.
- Feature lines and ratings are cut by width rather than by character count, whatever the language setting; ratings keep as much as feature lines (30 Chinese characters or 100 letters, up from 15 characters).
- When parallel Reads returned out of order, an image could get no ID (since 0.4); every such image now gets its ID in the order it was read. When a request went out before Claude Code had written the turn's newest images to its transcript (about 1 request in 75 on the development machine), the engine now reads the transcript again for up to 1.5 seconds.
- The note to the model now says only the omitted images are not to be read with other tools, and that new ones are looked at as usual.
- Prompt cache: the engine places the message cache marks itself (where an earlier request had one before the first change, and just before the first image that will be left out later). Placeholders show only the ratings noted by the image's own turn, and the list after a compaction the notes as they stood then, so neither changes after it goes out.
- Earlier transcripts are read only up to the compaction, and their image data stays on disk until needed: for the longest real session tested (9 transcripts, 210 images), about 60 MB more memory and under 2 seconds for the first index.
- The three Codex self-test checks that failed (gpt-6-sol, low effort): the model misread a faint digit, the model said it could not see an image that was sent, and an image viewed through a path built in code gets no name, as before.

</details>

## [0.9.1] - 2026-10-29

Japanese panel support and smoother image previews.

### Features

- The panel now supports English, Simplified Chinese and Japanese. Codex follows its app language; Claude Desktop's Code panel reads Claude's own language setting independently. Changing the language keeps the original session title. Model instructions and command-line messages are unchanged.
- Added a Japanese README with installation, opening the panel and image-selection guidance. Detailed installation instructions remain in the shared English INSTALL.md. Addresses #16.

### Fixes

- Hold Ctrl and scroll the mouse wheel to zoom images in the preview. Fixes #15.
- Keyboard focus stays inside the image preview dialog while it is open, including when navigating with Tab and Shift+Tab. Fixes #14.

### Notes

- Verified on Windows with 267 unit tests, synthetic host-language changes and an isolated plugin installation/startup test. Claude's saved language was checked against the installed desktop app; live switching in Claude Desktop has not been tested.

## [0.9.0] - 2026-10-23

Separate provider routes and image management through compatible gateways.

### Features

- Image management now works through compatible custom endpoints in Codex and Claude Desktop's Code tab. Codex's configured provider endpoints and Claude Code's original endpoint are preserved behind separate local routes, including their port, base path and query parameters. Model names and authentication remain with the client.
- Disabling Codex restores the original endpoint lines while preserving addresses the user changed afterwards. Claude Code only restores process variables it still manages.

### Fixes

- Claude requests outside `/v1/` no longer fall through to ChatGPT with their credentials. Unknown or conflicting requests are rejected locally. Fixes #10.
- Custom Claude endpoints use the Claude image rewrite rules regardless of their domain. HTTP and WebSocket forwarding follow the same provider binding and credential isolation.
- Registered routes use a separate loopback listener, so an older plugin copy cannot accept their requests after only one platform has been updated. Route bindings survive engine replacement.
- Upgrades preserve earlier runtime files that Codex's cache cleanup can partially remove while a Windows process is still using them. Installation no longer removes the working plugin before adding its replacement, and uses the install result to select the new version.

### Notes

- Supports Responses-compatible Codex endpoints and Anthropic-compatible Claude Code endpoints. This does not translate API protocols or add Bedrock, Vertex or Foundry transports.
- Codex reads endpoint settings in its user `config.toml`. Unsupported endpoint syntax stops setup before changing configuration. If another tool changes provider endpoints later, enable the plugin again and restart Codex to bind the new addresses. External profile files and environment overrides are not automatically rewritten.
- Verified on Windows with synthetic conversations, images, credentials and local upstreams. Live model calls through third-party gateways have not been tested.
- The real Windows install scripts were tested through installation, an upgrade with the old runtime directory held open, and uninstall. The old runtime remained intact and the user's configuration was restored.

## [0.8.3] - 2026-10-22

A fix for Codex logged in with an API key.

### Fixes

- Codex logged in with an API key now connects with the plugin installed. Its requests went to ChatGPT's backend, which takes ChatGPT logins, not API keys. They now go to the OpenAI API, where Codex sends them without the plugin, and images are managed there as well.

### Notes

- Checked with the Codex command line and a fake API key: through a test engine, the request reached the OpenAI API, which answered "Incorrect API key provided". Managing images with a real API key has not been tried yet.
- Codex set up with its own model provider, such as cc-switch or a third-party relay, still does not go through the plugin.

## [0.8.2] - 2026-10-21

The model notes where each image is set, not its "scene".

### Changes

- A feature line now starts with the place the picture is set in, such as "study" or "outside the café", instead of the scene. In a film project the model had read "scene" as a scene number and named each image after it and what the image was for, such as "scene 04 café exterior sketch" or "scene 04 café exterior detail check": one task got 28 scene filters for 52 images. Scene numbers, versions and purposes now stay out of the place, and time of day and weather go in the features. An image of several places, such as a storyboard, is noted as "several places"; one set nowhere as what it is: character, object, document or web page.
- Feature lines already written stay as they are, so a task from before keeps its old scene filters next to the new places.

### Notes

- Tested on Windows with GPT-6 Sol at low effort, in Chinese and English. A new case in the notes self-test uploads images named like `03场_书房_首帧_v2.png` and describes them with the scene number, version and purpose: the places came out as "书房" / "study" and "咖啡店外" / "outside the café", with none of those, and the same place for both images of the study. GPT-6 Luna and Astra gave the same places.
- With Sol, the placeholder and `need IMG-xxx` self-tests passed in both languages, and so did the notes self-test in Chinese. In English, Sol answered a bare rating with "keep your feedback about the first in mind", which the test counts as mentioning the notes; it said such things now and then in 0.8.0 too. GPT-6 Luna was run but no longer holds a release back: as in 0.8.0, it twice answered a bare rating with the notes only and missed a rating once, and once asked again for an image the user had just checked back.

## [0.8.1] - 2026-10-21

A fix for the panel's filters.

### Fixes

- The filters take at most two rows. In a long task where the model named many scenes, the filter buttons filled most of the panel and left a small strip for the thumbnails. The ones that don't fit now fold into *N more* at the end of the second row, which shows them all. The filter you picked always stays in view, and picking one from the full list folds them again.

### Notes

- Checked in the panel's development page with a synthetic task of 28 scenes, in Chinese and English, light and dark, and down to a 260-pixel-wide panel. Not yet checked in Codex or Claude Desktop with a real task.

## [0.8.0] - 2026-10-20

The model keeps notes on your images, and the panel finds them by what you remember.

### Features

- The model notes what each new image shows: the scene first, then what can be seen, such as "rainy blue night | close-up, facing the camera, neon reflections". When you rate an image ("the first one is too dark", even turns later), it notes your words under that image. It writes these notes at the start of its reply as Markdown link definitions, which Codex and Claude Desktop don't display, and doesn't mention them in its answer.
- Placeholders carry the notes, with the latest three ratings and the turns they came from, so after a compaction, or many turns later, the model can still tell the images apart. In the case that started this release, a face close-up the user had called the best and a half-length shot from the start of the task, the model picked the close-up after the task was compacted, without fetching.
- New images carry their ID from the turn they appear in, so the model can match your words to the right image at once. The placeholder's second line is shorter, to make room for the notes.
- The panel is redone as one screen:
  - A card at the top with the next request's estimated size, the savings and what the next message sends. *Show details* adds the last request, the images the model fetched in the latest turn, and what subagents and side chats saved.
  - A search box that finds images by what they show, by scene, or by what you or the model said in that turn, and filters for uploads, generated images and each scene.
  - Thumbnails grouped by turn, newest first, with small marks. Images that won't be sent are gray, and the box at the end of a turn's line covers the whole turn.
  - Click a thumbnail to preview it across the panel, with a *Send every turn* checkbox (Auto-select) or a *Send* checkbox (manual). Click outside the image or press Esc to go back.
  - An ID in the *Model needs* bar or among the fetched images scrolls to that image and flashes it, clearing a search or filter that hides it.

### Changes

- Subagents and side chats in Codex always follow Auto-select. The *Auto-select too* switch is gone; where it was off in 0.7, it is on again.
- The search and filters replace the source filter of 0.2. Pinned images are now called *Send every turn*.
- In Claude Code, requests are rewritten as soon as a session has images, to add the note for the model and the IDs, not only once you uncheck one. On Claude accounts created on or after August 31, 2026, this leaves out the earlier thinking of the turn in which the first image came in, once.
- In Codex, a task with Auto-select off is left alone until you uncheck an image, as before: its requests go out as they are, over WebSocket, and the model keeps no notes there until then.

### Fixes

- The engine no longer exits when Codex resets a WebSocket connection the engine has declined, which Codex does when the engine moves a task to HTTP. In 0.7.1 the engine process exited then, and requests failed until it was started again.

### Notes

- Tested on Windows with the app-server of Codex 0.163 (the one Codex desktop 26.1013 ships) and GPT-6 Sol, Luna and Astra at low effort, in Chinese and English. New images got a note, ratings were noted on the right image, and the replies didn't mention them. After `thread/compact/start`, all four images of the user's case were placeholders with notes; asked which one to use as a face reference, all six runs chose the close-up rated the best, without fetching.
- The release self-tests (placeholders, `need IMG-xxx`, Auto-select, subagents and side chats, and the new notes test) passed with GPT-6 Sol and Astra in both languages. GPT-6 Luna failed five of its ten runs: it misread a fetched corner digit (5 as 3), as in 0.3 and 0.6; once asked for images to be attached instead of fetching them; once said it couldn't see an unchecked image without asking for it by ID; once missed a rating; and once its subagent didn't fetch the image of its first turn. Since the model often notes small details in the upload turn, the Auto-select test now also accepts an answer taken from the model's own notes.
- In Claude Desktop with Claude Code 2.1.299 and Claude Haiku 5.5, in Chinese and English, the notes were written at the start of replies and stayed hidden, and ratings were noted on the right image. Those ratings were relayed from another session, worded as the user's own. Ratings typed in the session itself, whether a note shows for a moment while a reply streams in, and the notes after `/compact` are not tested yet.
- GPT-6 Luna at low effort sometimes missed a rating, more often in English, and twice gave no visible reply in a turn where the user only rated images. Claude Haiku 5.5 in English opened its reply to a rating with "Noted:".
- Claude Desktop shows a link definition that ends the latest reply, which is why the notes go at the start. A place that shows the raw reply may show them; Claude Code in a terminal is not checked yet.

## [0.7.1] - 2026-10-16

Bug fixes for child tracking and interrupted HTTP requests.

### Fixes

- Codex composer prediction requests no longer appear as side chats in the task's panel. [#7](https://github.com/chipfighter/context-attachment-manager/pull/7), fixes [#3](https://github.com/chipfighter/context-attachment-manager/issues/3).
- Tracking a subagent or side chat now retries after a temporary write failure, so a failed first write does not keep it out of the task's panel. [#9](https://github.com/chipfighter/context-attachment-manager/pull/9), fixes [#6](https://github.com/chipfighter/context-attachment-manager/issues/6).
- Cancelling an HTTP request now closes its pending or active upstream connection. If an upstream response breaks partway through, the client is notified instead of being left waiting, so it can report or retry the failure. [#8](https://github.com/chipfighter/context-attachment-manager/pull/8), fixes [#4](https://github.com/chipfighter/context-attachment-manager/issues/4) and [#5](https://github.com/chipfighter/context-attachment-manager/issues/5).

### Notes

- Tested on Windows with GPT-6 Sol at low effort: automatic image selection, fetching images when needed, cancelling a response, and recovery after an interrupted upstream response. Codex retried the interrupted response successfully and continued the conversation.
- CI checks unit tests, plugin installation and startup, and install/uninstall scripts on Windows, macOS and Linux. Claude Code was not live-tested for this patch.

## [0.7.0] - 2026-10-14

Subagents and side chats in Codex follow Auto-select too.

### Features

- Side chats no longer resend the task's images. A side chat you open in a Codex task carries the task's whole history, images included; it now goes out with those images as placeholders, except the ones you pinned, and when an answer needs one, the model fetches it from the task by ID. Reported in [#2](https://github.com/chipfighter/context-attachment-manager/issues/2), where a text-only question in a side chat carried 39 images (48.75 MB) and failed with `Broken pipe`.
- Subagents the model starts without the task's history leave out the images of their own earlier turns and fetch the ones they need by ID. The same goes for subagents they start.
- The task's panel lists its subagents and side chats once they have sent a request: folded to one line with how many there are, what their last requests saved, and an *Auto-select too* switch, on by default, also in tasks from before 0.7. Unfold it to see each one's name, rule and last request. Switched off, their requests go out as they are.
- Subagents started with the task's history follow the task's checks, as before. Claude Code works as in 0.6.0.

### Fixes

- A task forked in Codex could lose the checks it takes over from the original task when its first request came while Codex was still writing the task's record.

### Notes

- Tested on Windows with the app-server of Codex 0.162 (the one Codex Desktop ships) and GPT-6 Sol, Luna and Astra at low effort. A side chat left out the task's two images, answered a text-only question without them, and fetched one back from the task to read a digit in its corner. A subagent's second turn left out the image of its first turn and fetched it back. With the switch off, both went out as they were. The panel listed each side chat and subagent with the right numbers. GPT-6 Luna's subagent once couldn't find the image file it was told about, and once Luna didn't start a subagent at all; that is the model, and the next try worked.
- Codex doesn't document side chats and subagents for plugins: the plugin recognizes them from what Codex sends with each request. If that changes, they go out as they did before 0.7, and the task itself is not affected.
- Images a subagent reads during one long turn all stay in that turn, as Auto-select keeps the current turn's images; they are left out from its next turn on.

## [0.6.0] - 2026-10-13

Auto-select on by default, and the panel opens by itself in Claude Desktop.

### Features

- New tasks in Codex and new sessions in Claude Code start with Auto-select on: images from earlier turns are left out, and the model fetches the ones it needs by ID, so long conversations stay small even if you never open the panel. Tasks and sessions you had before keep their setting, and switching Auto-select off in the panel sticks.
- In Claude Desktop the panel opens by itself in the built-in browser once a session has images: when the model read an image, as that turn ends; when you paste one, as your message goes out. You no longer need to type `/cam`.
- When you have been away from a session for about 30 minutes, Claude Desktop closes its built-in browser; the panel then opens again with your next message. If you close it yourself, it stays closed in that session until you type `/cam`, which also leaves just one panel tab.
- In Codex, tasks you had before work as in 0.5.0.

### Notes

- Tested on Windows in Claude Desktop with Claude Code 2.1.295 and Claude Haiku 5.5: new sessions started with Auto-select on; the panel opened by itself once the model had read images; closed in the session, it stayed closed; closed by Claude Desktop after the session had been left for 30 minutes, it opened again with the next message. In Codex, new tasks started with Auto-select on with GPT-6 Sol, Luna and Astra.
- With Auto-select on, the model can fetch several images at once. Asked about two images it had not described, GPT-6 Sol, Luna and Astra in Codex and Claude Haiku 5.5 in Claude Desktop each fetched both in one call. GPT-6 Luna then misread a small digit in one of them, as in 0.3; pin images whose details matter, or use a larger model.
- The plugin tells your close from Claude Desktop's by time: a panel gone within 30 minutes of the session's last turn was closed by you. If you close it more than 25 minutes into a pause, it may open again with your next message.

## [0.5.0] - 2026-10-13

Your choice survives compaction in Claude Code.

### Features

- When Claude Code compacts a conversation (`/compact`, or on its own when the context fills up), it replaces the history with a summary and stops sending the images from before it. The plugin now keeps your selection: the images you checked still go to the model, right after the summary and marked with their IDs, and the ones you unchecked stay out, with a placeholder there. With Auto-select on, pinned images go out and the model fetches the others by ID when it needs them. Change the selection any time; it applies from the next message.
- The model is told which images came before the compaction and how to get one back (`need IMG-xxx`, or `cam_view_image` with Auto-select on), and that what it said about them while it could see them still stands.
- The panel marks these images *Before compaction*, counts the checked ones in the request estimate, and the last-request line says how many it sent again.
- The images come from Claude Code's own session record on your machine; nothing is copied.
- In Codex, the panel and the requests it sends work as in 0.4.0.

### Notes

- Tested on Windows in Claude Desktop with Claude Code 2.1.295 and Claude Haiku 5.5, in Chinese and English, in sessions compacted with `/compact`: after the compaction the model answered from the images sent again; with one unchecked, it said it could not see it now, kept its earlier answers and asked with `need IMG-xxx`; checked again, it answered from the image. With Auto-select on, images from before the compaction can be fetched; in our test session, which had asked with `need IMG-xxx` many times before, the model kept asking that way until told it could fetch. A newer account was simulated as in 0.4, and the conversation went on.
- Images sent again take up context like any other, and Claude Code's own context meter doesn't count them. If requests get large, uncheck some or switch on Auto-select: the plugin doesn't decide this for you. Anthropic limits each request to 100 images for models with a 200k-token context window (600 for others), each up to 8000 px (stricter with more than 20 images; under 2000 px is safe), and 32 MB in all.
- After an image is checked again, the model sometimes says that its earlier "I can't see it" was a mistake. Its answer is right; the remark isn't, since the image really was left out then.

## [0.4.0] - 2026-10-11

Now in Claude Desktop too, under a new name: Context Attachment Manager.

### Features

- Works with Claude Code in the Code tab of Claude Desktop. Install the plugin from this repository's marketplace and type `/cam` in a session: the same panel as in Codex opens in Claude Desktop's built-in browser, next to the conversation. The image list, previews, unchecking single images or whole turns, filters, the request estimate, `need IMG-xxx`, Auto-select and both languages work as in Codex.
- Nothing to configure: the plugin points each Claude Code session at the local engine when the session starts and puts it back when the session ends. Your Claude subscription sign-in is passed through unchanged, and no settings files are edited.
- Claude accounts created on or after August 31, 2026 check the model's earlier thinking against the conversation before it. On such accounts the engine leaves out the earlier thinking that no longer matches the conversation as sent, so unchecking still takes effect. Thinking from after the change is kept, and checking an image again brings back the thinking from before. The panel says how many thinking records the last request left out.
- With Auto-select on in Claude Code, the model's `cam_view_image` calls don't ask for permission; your own settings and hooks still apply.
- The project is renamed from Codex Attachment Manager to Context Attachment Manager, and the repository to `chipfighter/context-attachment-manager`; old links redirect. The install ID (`codex-attachment-manager`) and the data folder stay the same, so upgrading works as before.
- In Codex, the panel and the requests it sends work as in 0.3.0.

### Notes

- Tested on Windows in Claude Desktop with Claude Code 2.1.295 and Claude Haiku 5.5, in Chinese and English: after images were left out, the model kept its earlier descriptions, asked for images by ID when it needed them, and fetched them itself with Auto-select on. Newer accounts were simulated with Anthropic's own switch for this check.
- Leaving out earlier thinking has a cost: without its earlier reasoning, the model may think again and use more tokens. In one test, the same follow-up question took 2,422 thinking tokens instead of 29. This happens only on newer accounts, and only to thinking that came after an image you left out.
- Not tried yet in Claude Desktop: forking, `/compact` and `/rewind`, subagents, uninstalling and reinstalling, restarting the app, a sign-in refresh, and macOS and Linux. Feedback in the issues is welcome.
- Claude Desktop can't add a plugin marketplace from GitHub by itself yet, so adding this one takes the `claude` command once; see the README. Without Codex installed, the plugin needs Node 24 or later.
- If `/cam` is the first message of a new session, the prompt box may say the command doesn't exist. Send it anyway: Claude Desktop starts the session with your first message, and the plugin adds `/cam` then.

## [0.3.0] - 2026-10-06

Let the model pick the images it needs.

### Features

- An *Auto-select* switch at the bottom of the panel, for each task. With it on, images from earlier turns are left out by default, even one generated a turn ago, and the model fetches the ones it needs by ID with the plugin's `cam_view_image` tool, for that turn only. The placeholders before a fetched image stay as they were, so the cached part of the request isn't broken.
- Check an image to pin it: pinned images go every turn. Pins are kept apart from your own checks, which come back as they were when you switch Auto-select off.
- The panel lists what the model fetched in the latest turn and marks those rows; click an ID to jump to one. The request estimate becomes a minimum, since what the model will fetch isn't known beforehand.
- With Auto-select off, everything works as in 0.2.0, and the requests sent are byte-identical. Codex doesn't list plugin tools to the model, so the model only learns about the tool from the note it gets with Auto-select on.

### Notes

- Tested with three GPT-6 models at low effort, in Chinese and English. GPT-6 Sol and Astra fetched the images they needed, left the rest alone, and read what they fetched correctly. GPT-6 Luna mostly decided right but sometimes misread small details in a fetched image, as it does with images opened with Codex's own image viewer. Pin an image whose details matter, or use a larger model.
- Each image the model fetches adds a request to that turn.
- Platforms are the same as in 0.2.0. On Windows, the self-tests ran on the Codex runtime of the desktop app 26.930, and the plugin runs in that app; automatic selection hasn't been tried by hand in the desktop app yet, so feedback in the issues is welcome. CI checks that the plugin installs and starts on macOS and Linux.

## [0.2.0] - 2026-09-29

Filter the panel's list by where each image came from.

### Features

- A filter button next to refresh unfolds the task's sources, each with its count: uploads, PDF pages, web page screenshots, and images the model viewed, got from a tool or generated. Pick one or several to show only their images; *All* shows everything again. The button shows only when a task has images from two sources or more, and it keeps a dot while a filter is on and the bar is folded away.
- The screenshots Codex attaches when you comment on a PDF page or a web page are told apart from your uploads. A PDF page shows its page number and the PDF's name.
- Filtering changes what you see, never what is sent: the request estimate still counts every image, a turn's checkbox covers only the images shown, and jumping to an image the model asked for shows it even when the filter hides it.
- The text sent to the model is the same as in 0.1.0.

### Notes

- Only images are managed, because Codex sends the model text and images only. PDFs and videos reach the model as text or images the model makes of them, and those images are listed like any other. The models in Codex don't accept audio yet, so Codex replaces audio with a short note before sending; audio support waits for a model that accepts it.
- Platforms are the same as in 0.1.0: tested on Windows with the Codex desktop app 26.924; CI checks that the plugin installs and starts on macOS and Linux.

## [0.1.0] - 2026-09-28

The first public release (MVP): in the same Codex task, decide turn by turn which past images go to the model with your next message.

### Features

- A *Context Assets* tab in the side panel of the Codex desktop app lists every image in the task's history by turn: the ones you uploaded and the ones the model viewed or generated, with thumbnails, IDs, source, dimensions and size. Click one to preview it.
- Checked images are sent as usual; unchecked ones become placeholders from the next message on, and one click applies the change. When an identical image is still being sent, the placeholder points to it. The task and the conversation stay the same.
- When images are left out, the model gets a context management note: you left the originals out to save context, and the answers it gave while looking at them still stand. The model doesn't take back earlier answers or make up details it can't see, and replies "need IMG-xxx" when it needs an original. A checked image goes back to its place in the conversation, marked with its ID, so the model recognizes it and answers from the image.
- The panel estimates the size of the next request and how much you save compared with sending every image, and warns you when a request could not be rewritten or a WebSocket turn still carries the originals.
- For tasks with many images: the images the model asked for but you haven't checked are listed at the top of the panel, and clicking an ID jumps to the image. Each turn can be checked or unchecked as a whole.
- The panel, its tab name and the note for the model follow Codex's language (English or Simplified Chinese).
- Install without a terminal: add the plugin marketplace on Codex's Plugins page, install the plugin, and click "Enable plugin" in the panel. One-line install and uninstall commands are available too.
- Before uninstalling, click "Disable plugin" in the panel so Codex connects directly again. The uninstall command needs no plugin files and restores the connection even when Codex can't connect.
- After an upgrade, the new engine takes over from the old one, and requests already in flight finish normally.

### Platforms

- Windows: tested with the Codex desktop app 26.924.
- macOS and Linux: CI verifies that Codex installs the plugin and starts the plugin server and the engine, and that the install and uninstall scripts work. Nobody has tried the desktop app on these platforms yet; feedback in the issues is welcome.
