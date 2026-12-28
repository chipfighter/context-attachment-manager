# Same-machine project validation

[简体中文](projects_CN.md) · [Setup and permissions](../../../docs/projects.md) · [Tests](../../../spike/README.md#本机项目协作)

## Automatic design review

Tested on Windows with Node.js 24.14.0 on 2026-12-28. All images, user feedback and project identities used in the offline checks were synthetic.

| Path | What happened | Limits |
| --- | --- | --- |
| [Codex CLI and a live model](../../../spike/src/review-codex-probe.ts) | Four fresh conversations per language with GPT-6.2 Sol at low reasoning effort. Across 14 user turns and 22 model requests, both languages recovered version 2 and the two outstanding edits. After a correction, a new chat recovered version 1. The four checks of digits in the originals were correct. | An earlier English run retrieved both versions after the correction. The revised run offered only the selected original on that question. Receipts and image bytes were checked in the outgoing request. The unrelated arithmetic prompt received no review. |
| [Claude Code CLI](../../../spike/src/review-claude-probe.ts) | Version 2.1.331 used two conversations per language. Each second conversation first received only the recap, then the selected original, with byte equality checked. | Local model replies and test identity. This verifies the client and Messages requests, not a live Claude response. |
| [Cross-client access](../../../spike/src/review-sharing.test.ts) | Codex picked a PNG, Claude Code confirmed feedback, Gemini read the revision and the SDK retrieved, edited and withdrew it. [Merge and removal checks](../../../spike/src/review-sharing-merge.test.ts) cover stale revisions, revocation and feedback from before consent. | Simulated host traffic and a real local bridge. The original is visible only to approved participants. |
| [Continuation after restart](../../../spike/src/review-continuation.test.ts) | Covered interrupted or absent evidence, privacy requests, changing the subject, stale references, a user correction within one task, repeat reads and restoring an original on demand. | The [offline demo](../../../spike/src/review-demo.ts) uses a temporary project. It does not classify arbitrary speech or test model quality. |

The language checks cover explicit choices and individual comments. Two unnamed tasks can remain ambiguous. A new name supplied only in a later conversation can also prevent a match. Ask about the original design by its earlier name.

## Media library and decisions

The initial project build was tested on Windows with Node.js 24.14.0 on 2026-12-27. Each client used isolated directories and synthetic media. The four-client sequence used local stand-ins for host identities and services. The live model runs were separate.

| Path | Observed result | Coverage |
| --- | --- | --- |
| [Catalog](../../../spike/src/project-workflow.test.ts) | All 12 directed pairs of the four participant types could select, review and change versions. Two writers using the same revision produced one winner and one conflict. Tested restarts, overwritten files, PDF pages, log lines and media ranges. | Synthetic identities. [Decoder tests](../../../spike/src/project-render.test.ts) also cover a WAV over 64 MiB and a long MP4. |
| [Four clients](../../../spike/src/project-four-clients.test.ts) | Codex chose v1. Gemini chose v2. A fresh Claude Code session saw v2. A Node.js host exported the exact v2 bytes. The old Codex choice conflicted, then a refresh returned v2. | Separate local processes with real MCP tools and the SDK bridge. The fixture supplied identity evidence. |
| [Codex CLI](../../../spike/src/project-codex-probe.ts) | 0.180.0-alpha.5.1, GPT-6.3 Astra, low. Six scripted turns and 12 requests covered pending approval, listing, choosing, publishing, image details, PDF page 2, log line 2, WAV rhythm and pitch, MP4 frame order and sound, and revocation. | Live model with Code Mode and an explicit tool sequence. The fixture forwarded verified session events to the identity layer. [Route tests](../../../spike/src/project-codex-route.test.ts) cover the proxy separately. |
| [Codex questions](../../../spike/src/project-codex-natural.ts) | All eight completed answers matched the fixtures, four in each language. A new session identified the SDK's choice even when a newer draft existed. Ten turns and 34 requests include an upstream error and one stop at the outgoing media check. | Only the four project tools were offered. The project was recreated with the same choice after interruption. The English sequence used one folder across a restart. Both languages initially used a video option on WAV. |
| [WAV follow-up](../../../spike/src/project-codex-questions.ts) | After revising the tool description, two fresh Codex sessions answered in Chinese and English. Each listed once, read the full four-second WAV once by ID and correctly identified beep count and pitch change. Delivered bytes matched. | Eight requests across two turns. No duplicate read in either turn. [Offline checks](../../../spike/src/project-policy.test.ts) cover treating redundant `sound: true` as the same read. |
| [Antigravity App](../../../spike/src/project-ag-live.ts) | 2.43.1 with live Gemini. The final seven turns used 17 requests and 10 tool calls. Approval, choice, cover, publication, SDK update, video frame and speech checks passed. Three delivered PNGs and a WAV matched the expected bytes. | App conversation API. An earlier run lost MCP audio before delivery. The [replay tests](../../../spike/src/project-ag-replay.test.ts) cover the scoped audio fix. No desktop click-through. |
| [Claude Code](../../../spike/src/project-claude-probe.ts) | Real 2.1.331 CLI with four tools, 21 calls and 46 local requests. SDK round trip passed. The client saved two WAV files locally and sent zero audio blocks upstream. | Simulated account and model replies. Checks cover client, hooks, proxy and tool protocol. Autonomous Claude selection and listening remain unverified. |
| [Browser](../../../spike/src/project-panel.test.ts) | Headless browser on Windows exercised import, comparison, grants, revocation, visible versions per client, inbox and reload. [Host entry](../../../spike/src/project-entry.test.ts) tested separately. | Simulated host UI. No full native confirmation flow, Linux GUI or macOS run. |
| Linux checks | On the native Ubuntu 24.04 file system in WSL, 76 project tests passed and 16 optional media or browser tests were skipped. Three file-link tests unavailable on Windows passed separately. | Node.js 24.14.0 with synthetic identities. No live Linux clients. |

One WSL startup check took about 0.55 seconds on Linux storage and 10 seconds on a mounted Windows drive. After adjusting the [startup deadline](../../../plugin/src/engine.ts), all ten loopback checks passed on the mounted drive in a separate run. One startup still exceeded 20 seconds under concurrent load. Prefer the native Linux file system.

The installed SDK tarball also passed cross-process reads and permission checks. These findings apply to the tested builds and fixtures. Local file creation alone gives no evidence of delivery to a model.
