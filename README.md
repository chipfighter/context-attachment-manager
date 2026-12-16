<h1 align="center"><img src="plugin/assets/logo.png" width="36" height="36" align="absmiddle" alt=""> Context Attachment Manager</h1>

<p align="center"><b>Keep old screenshots handy without resending them every turn.</b></p>

**CAM** runs locally with Codex, Claude Code and Google Antigravity App. It replaces earlier screenshots and generated images with short IDs. In Codex and Claude Code, your agent can fetch the originals even after context compaction.

<p align="center"><b><a href="#install">Install</a></b> · <a href="#platforms">Agents</a> · <a href="#examples">Examples</a> · <a href="#developers">Developers</a></p>

<p align="center">
  <b>English</b> &nbsp; <a href="README_CN.md">简体中文</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_TW.md">繁體中文</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_JA.md">日本語</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_KO.md">한국어</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_VI.md">Tiếng&nbsp;Việt</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_ES.md">Español</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_PT_BR.md">Português&nbsp;(Brasil)</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_FR.md">Français</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_DE.md">Deutsch</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_IT.md">Italiano</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_PL.md">Polski</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_RU.md">Русский</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_TR.md">Türkçe</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_AR.md">العربية</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_HI.md">हिन्दी</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_ID.md">Bahasa&nbsp;Indonesia</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_TH.md">ไทย</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/cam-en-dark.gif">
    <img src="docs/images/cam-en-light.gif" width="100%" alt="For a label change, CAM replaces six screenshots with IDs. The request body drops from 3.09 MB to 10.3 KB. Codex then retrieves the first mobile screenshot and moves the heart back to the top right of the photo, keeping the new layout and label.">
  </picture>
</p>

<p align="center"><sub>For the text edit, CAM skipped all six screenshots. To move the heart back, Codex fetched just the first mobile screenshot.</sub></p>

<a name="install"></a>

## Get started

<a name="privacy"></a>

**Before you install** · CAM’s local proxy can read request bodies and authentication headers. Requests still go to your usual provider or gateway. Model charges apply. Codex and Claude Code plugins installed from GitHub [update automatically by default](https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md#update).

**Switching between Codex and Gemini in Antigravity App, or Codex and Claude Code?** In this development build, continuing a design in the same folder can automatically send descriptions, decisions and requested originals to the other provider. [Setup, limits and opt-out](INSTALL.md#visual-handoff)

[Security](https://github.com/chipfighter/context-attachment-manager/blob/main/SECURITY.md) · [Local data](https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md#your-data) · [Uninstall](https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md#uninstall)

**Codex or Claude Code** · [Install manually](https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md) or paste this into your chat.

```text
Install Context Attachment Manager using this guide.
https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md
```

**Google Antigravity App** · Follow the [setup guide](https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md#google-antigravity-app) and use the CAM launcher. The regular app icon connects directly to Google.

<a name="platforms"></a>

<details>
<summary><b>Supported agents and configuration</b> · Codex, Claude Code, Antigravity App and more</summary>

CAM is free and open source. It runs on Windows, macOS and Linux. **Auto-select** is on by default in new chats. Agents can retrieve images by ID with `cam_view_image`.

- [Codex](https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md#codex) · CAM backs up `~/.codex/config.toml` before adding a local proxy route. CAM may also update `NO_PROXY` in `~/.codex/.env`. If you installed from the Plugins page, [enable CAM](https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md#without-a-terminal) before restarting. Disable it before uninstalling.
- [Claude Code](https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md#claude-desktop) uses a session-only proxy and can retrieve individual PDF pages. Restart the CLI or start a new Code session in Claude Desktop. CAM skips Bedrock, Vertex AI and Foundry.
- [Google Antigravity App](https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md#google-antigravity-app) requires Node.js 24+. Setup registers an MCP tool. Launch through CAM to enable the proxy and on-demand access to eligible local media.
- [Other agents and sign-in requirements](https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md#other-agents) · We tested WorkBuddy, Gemini CLI (API key), DeepSeek Harness and Hermes Agent with real clients and simulated model replies. OpenCode, pi, Qwen Code, Cline, Kilo Code, goose and Cherry Studio await live tests. These integrations have no panel.

</details>

<a name="examples"></a>

## Three ways to use CAM

**Debug a web page.** After testing several screens, ask “Open the first screenshot with an error. Which option was selected?” You don’t need the image ID.

**Keep a character consistent.** Pin a character sheet so your agent sees it on every turn. To find a favorite draft, search the panel for a comment you made, like “best lighting.”

<details>
<summary>How do I pin a reference?</summary>

Open **Context Assets** in Codex desktop or enter `/cam` in Claude Desktop’s Code tab. Open the image and select **Send every turn** to keep it in view throughout the conversation.

[See a pinned reference in action](docs/images/hero.gif)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/panel-dark.png">
    <img src="docs/images/panel.png" alt="Example panel showing scenes, a character sheet, the shots featuring that character and an estimate of the next request size." width="100%">
  </picture>
</p>

</details>

**Revisit a recording.** In Antigravity App, CAM can omit eligible local MP4 and MP3 files after Gemini reads them in full with `read_file`. Keep files in place so Gemini can reread them. Direct uploads are unchanged.

<details>
<summary>FAQ · Image retrieval, request limits, cost and updates</summary>

**Did my agent open the original?** In the desktop panel, expand the request card and look for the image ID under **Fetched by the model last turn**.

**Which image comes back after compaction?** Codex and Claude Code rely on local chat history to retrieve the image as it entered the conversation. CAM leaves the chat and original files intact.

**Can requests still fail with a 413?** Yes. New or pinned images can still exceed [request limits](https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md#long-screenshot-sessions). Codex may [resend history](https://github.com/chipfighter/context-attachment-manager/releases/tag/v0.17.0) after reconnecting or when a tool returns different images of the same dimensions in one batch. CAM can’t recover a chat the app can’t open.

**Do I need another model?** No. In Codex and Claude Code, your current model writes image descriptions in its reply. This uses output tokens. Desktop apps normally hide these notes. Check raw output if you need strict JSON or code only. Retrieval and cache misses can also increase costs. Antigravity uses IDs without these notes.

**How do I disable updates?** GitHub installs of the Codex and Claude Code plugins check for updates about once a day. Choose **Turn off updates** in the desktop panel’s request card or set `CAM_AUTO_UPDATE=0`.

</details>

<a name="developers"></a>

## Why CAM keeps image IDs in place

Shrink a screenshot and an error code can become unreadable. A summary might skip it entirely. CAM replaces the image with a stable ID on follow-ups. When the agent calls `cam_view_image`, CAM returns the original **at the end of the current turn** and leaves the ID in place.

**Prompt caching** depends on an unchanged prefix. The earlier a request changes, the more the provider may need to process again. The chart compares four ways to resend a full conversation. Blue marks the reusable prefix.

![Resending every image preserves the prefix but repeats the upload. Rewriting the first image or dropping early turns changes the prefix. CAM keeps earlier IDs stable and replaces only the previous turn’s images in this example.](docs/images/cache-compare.svg)

The [platform adapter](https://github.com/chipfighter/context-attachment-manager/tree/main/plugin/src/adapters) identifies the session, the [protocol adapter](https://github.com/chipfighter/context-attachment-manager/tree/main/plugin/src/adapters/protocols) locates images in the request, and the [shared core](https://github.com/chipfighter/context-attachment-manager/blob/main/plugin/src/core/session.ts) decides which originals to send.

<details>
<summary>What changes when the agent fetches IMG-001?</summary>

![The agent fetches IMG-001 in a tool result. Its ID stays in turn one. On the next turn, a short note replaces the fetched copy.](docs/images/cache-fetch.svg)

Codex can also send just the new input over WebSocket. That reduces upload traffic. Whether the provider reuses cached input is a separate question. [See the cache measurements](https://github.com/chipfighter/context-attachment-manager/blob/main/eval/long-task/README.md).

</details>

[Build and test an adapter for your agent](https://github.com/chipfighter/context-attachment-manager/blob/main/ADAPTERS.md)

<a name="results"></a>

## Three tests

- [Codex](https://github.com/chipfighter/context-attachment-manager/blob/main/eval/README.md#could-the-request-be-sent) · After compaction in a nine-image chat, the first follow-up failed to send at 42.4 MB without CAM and went through at 0.12 MB with CAM.
- [Claude Code](https://github.com/chipfighter/context-attachment-manager/blob/main/eval/compaction/README.md) · After compaction, Claude scored **20/20** with CAM and **8/20** without on ten questions asked twice about images found only in the chat.
- [Antigravity App](https://github.com/chipfighter/context-attachment-manager/releases/tag/v0.16.1) · After Gemini watched a local MP4, CAM reduced the request body for one text follow-up from **8.39 MB** to **72 KB**.

Each test ran separately. Smaller requests don’t guarantee fewer tokens or lower bills.

<p align="center"><b>Which screenshot did you ask your agent to revisit?</b><br>
  <a href="https://github.com/chipfighter/context-attachment-manager/discussions/34">Join the discussion</a> · <a href="https://github.com/chipfighter/context-attachment-manager/issues/new/choose">Report a bug</a>
</p>

<p align="center"><sub><a href="https://github.com/chipfighter/context-attachment-manager/blob/main/CHANGELOG.md">Changelog</a> · <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/CONTRIBUTING.md">Contributing</a> · <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/LICENSE">MIT License</a></sub></p>
