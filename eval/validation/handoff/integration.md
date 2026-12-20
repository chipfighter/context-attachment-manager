# Automatic visual handoff between Codex and Claude Code

[中文报告与复现步骤](integration_CN.md) · [Scope and privacy](../../../INSTALL.md#visual-handoff)

Development build, December 16, 2026. Windows, Node 24.14.0, Codex 0.178.0-alpha.5, Claude Code 2.1.331. All images and conversations were created for these tests.

The Codex build uses `0.17.2+handoff.1` so the Windows installer can keep the running 0.17.2 folder intact. The Claude marketplace remains on the published release. The client probe loads the plugin from this branch.

## What we verified

We used three designs of a review page. Each PNG had a randomly generated four-digit code. The descriptions and the user’s question omitted the codes. We checked the order and SHA-256 digests of images in outgoing requests and compared the model’s answer against the hidden digits.

| Test | Observed result |
| --- | --- |
| Ask a fresh Codex chat which design was approved | Selected version 2 in Chinese and version 3 in English, with no tool call or original image |
| Check the code on the approved version | One tool call and one correct original for each language. Both codes were correct. |
| Ask for versions 1 and 3 in the first message | A single tool call returned both originals in order and the model read both codes. |
| Switch to version 1, then return to the first client | A new engine read the revised user decision in the original session. |
| Ask an unrelated question after inspecting the images | No new handoff brief or original image. The native tool history could still include the expired text receipt. |
| Upload in Codex and retrieve from a simulated Claude session | Three descriptions in both languages. The requested image was byte-identical. The test harness selected the reference. |

The [live runs](../../../spike/src/eval-visual-handoff.ts) used Codex with `gpt-6.2-sol` and low reasoning effort. Claude-side data and decisions in those tests were synthetic. **Live Claude model selection and reading remain unverified.** The attempted request returned HTTP 403 before inference. We tested the actual [Claude Code client](../../../spike/src/handoff-claude-probe.ts), hooks, MCP calls and session resets against a loopback Messages server. No user credentials or conversations were moved between clients.

These are individual cases. An earlier English run missed a screen named “review” when asked about the “review page.” The matcher now handles that suffix on a known screen title. Replaying the original labels and rerunning with fresh images both succeeded. The [Chinese report](integration_CN.md) includes request sizes and cache measurements. These samples do not establish a general accuracy or savings rate.

## Offline checks

The [Codex client probe](../../../spike/src/handoff-codex-probe.ts) used HTTP and WebSocket connections. For each transport it exercised seven tool cases and eight plugin availability cases. A Code Mode call that forwarded only image blocks lost the text receipt. The brief now asks Code Mode to forward the returned text.

The [proxy test](../../../spike/src/visual-proxy.test.ts) restarts the actual engine between the original upload and the first request from the other client. It checks ordered image retrieval, revised decisions, revocation between retries and log contents. The [policy tests](../../../spike/src/visual-handoff.test.ts) cover privacy requests, ambiguous and stale sources, profile changes, local conflicts, insufficient budgets and expiring references.

Run `node --test spike/src/visual-*.test.ts` from the checkout. The [client commands](integration_CN.md#复现) use local model simulators. Only the commands with `--online` send synthetic inputs to a live Codex subscription. They archive their own test threads.

## Existing single-chat checks

The full Windows suite passed 793 offline tests. Installation, upgrade with an open runtime and removal also passed. TypeScript 5.9.3 reported the same 126 diagnostics as the previous checkout.

Separate English and Chinese model checks completed 150 turns across 42 archived tasks using GPT-6 Sol, Luna and Astra with low reasoning effort. The placeholder checks passed 47/48 criteria. Sol retracted a prior description once in Chinese. The auto-selection checks passed 112/120 criteria. Luna missed a retrieval, fetched unnecessarily and misread some corner digits. The old plugin also produced digit errors on the same fixtures. All six manual recheck cases answered the color correctly, though one initial request was not detected. See the [detailed results](integration_CN.md#原有单会话功能的回归).
