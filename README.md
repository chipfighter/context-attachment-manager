<p align="center">
  <img src="plugin/assets/logo.png" width="96" height="96" alt="Context Attachment Manager icon">
</p>

<h1 align="center">Context Attachment Manager</h1>

<p align="center"><b>Keep long chats fast by skipping repeated image uploads.</b><br>In Codex, Claude Code, Google Antigravity App and other agents, CAM replaces earlier images with short IDs. The model can fetch the originals when needed, even after compaction. In Antigravity, Gemini can also reopen local MP4 and MP3 files on demand.</p>

<p align="center">
  <a href="https://github.com/chipfighter/context-attachment-manager/releases"><img src="https://img.shields.io/github/v/release/chipfighter/context-attachment-manager?include_prereleases" alt="Release"></a>
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey" alt="Platform: Windows, macOS, Linux">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="License: MIT"></a>
</p>

<p align="center">
  <b>English</b> · <a href="README_CN.md">简体中文</a> · <a href="README_TW.md">繁體中文</a> · <a href="README_JA.md">日本語</a> · <a href="README_KO.md">한국어</a> · <a href="README_VI.md">Tiếng Việt</a><br>
  <a href="README_ES.md">Español</a> · <a href="README_PT_BR.md">Português (Brasil)</a> · <a href="README_FR.md">Français</a> · <a href="README_DE.md">Deutsch</a> · <a href="README_IT.md">Italiano</a> · <a href="README_PL.md">Polski</a><br>
  <a href="README_RU.md">Русский</a> · <a href="README_TR.md">Türkçe</a> · <a href="README_AR.md">العربية</a> · <a href="README_HI.md">हिन्दी</a> · <a href="README_ID.md">Bahasa Indonesia</a> · <a href="README_TH.md">ไทย</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.gif">
    <img src="docs/images/hero.gif" alt="A looping clip in three parts. One: every message sends all earlier images again; 24 keyframes pile up and the request grows to 15.6 MB, turning red. Two: with the plugin, earlier images fold into one-line ID placeholders such as IMG-004 Street, only the pinned character sheet still goes out, and the request drops to 1.3 MB. Three: the model fetches IMG-007 by its ID; the original is added at the end of this turn, its placeholder stays put, and everything above is read from the cache." width="100%">
  </picture>
</p>

<table>
  <tr>
    <td align="center" width="33%"><h3>42.4 MB → 0.12 MB</h3>One request in a Codex chat<br>with nine keyframes</td>
    <td align="center" width="33%"><h3>20/20 vs 8/20</h3>Questions about the images<br>after compaction (Sonnet 5.5)</td>
    <td align="center" width="33%"><h3>About the same cost</h3>Largest request: 41,859<br>vs 110,671 tokens</td>
  </tr>
</table>

## Get started in three steps

**1. Install.** Send this to your agent. It identifies its platform and installs the right setup:

```text
Install Context Attachment Manager for me, following https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md
```

Then restart the agent. In Claude Desktop, start a new Code session. For **[Google Antigravity App](INSTALL.md#google-antigravity-app)**, quit the app completely and reopen it with **Antigravity (CAM)** on macOS or the commands CAM prints on Windows and Linux. Sign in with your Google account as usual.

For manual setup, see [installation, updates and uninstall](INSTALL.md). In Codex and Claude Code, updates install in the background and take effect the next time the agent starts.

**2. Work as usual.** The plugin is on by default. Images from earlier turns go out as one-line placeholders; new images and the references you pin go out as they are. A placeholder looks like this:

```text
[Image IMG-004 omitted | shot-1.png | generated image | turn 2 | 505×505]
Features: place: Street | Qinghe | medium shot, umbrella, lanterns
For the original, call cam_view_image with "IMG-004".
```

**3. The model fetches by ID.** When it needs to look at an earlier image again, it fetches the original by its ID, also after compaction. Nothing is deleted, and your images and chat history stay on your computer.

## The panel: browse by character and place

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/panel-dark.png">
    <img src="docs/images/panel.png" alt="The panel. Left: browsing by place, with six place cards such as Street, Railing and Courtyard. Right: the character Qinghe opened, her character sheet first, then her shots on the street. At the bottom, the next request is 1.3 MB instead of 15.6 MB, 91% smaller." width="100%">
  </picture>
</p>

The plugin works without the panel; open it when you want control:

- **Browse by character and place**: images are sorted into characters, places, screens and documents, with one card per name. Open a character to see their design images first, then the shots they appear in, place by place.
- **Find an image** by a detail or a comment you remember, like "rainy night" or "best face".
- **Keep a reference in view**: open an image and check **Send every turn**.
- **Choose images yourself**: turn off **Auto-select** and pick what goes with your next message.

In **Codex**, open **Context Assets** in the task's side panel. In **Claude Desktop's Code tab**, the panel opens automatically when there are images; type `/cam` to bring it back.

## Results

- **Codex**: a chat with nine keyframes grew to 42.4 MB and could not be sent after a restart or a compaction; with the plugin the same requests were 0.12 MB.
- **Claude Code (Sonnet 5.5)**: in a 16-turn short-film task whose images exist only in the conversation, we compacted the chat and then asked about the images. With the plugin it answered 20 of 20 questions correctly; without it, 8 of 20. Its largest request was 41,859 tokens instead of 110,671, at about the same cost.
- **Google Antigravity App** — In a [live Gemini test](docs/v0.16/plan.md), CAM reduced a text follow-up from 8.39 MB to 72 KB after Gemini watched a video. When we asked about the colors, Gemini reopened the video on its own and got the sequence right.

See the [Codex comparison](eval/README.md), the [Claude Code compaction comparison](eval/compaction/README.md) and the [Claude Code long-task comparison](eval/long-task/README.md) for the results and reproduction steps.

## How it works: keep the cache working

Model services cache the start of a chat. When a request begins exactly like the one before, that part is read from the cache, which is faster and much cheaper. When something early in the chat changes, everything after the change is processed again. The plugin makes its change as late in the chat as it can:

<p align="center">
  <img src="docs/images/cache-compare.svg" alt="Four ways to handle a long chat with images, each drawn as the next request. Sending everything keeps the cache but sends every image again. Shrinking the images or dropping early history makes nearly the whole chat be processed again. With the plugin's placeholders, only the rest of the previous turn is processed again." width="100%">
</p>

- **A placeholder is written once**: an image becomes a placeholder in the turn after it appeared, and stays the same from request to request.
- **Fetching changes nothing earlier**: the original is added at the end of the current turn and its placeholder stays where it is, so earlier turns are still read from the cache.
- **The model gets the original back**: not a smaller copy, and not a summary of it.

<details>
<summary>How fetching works, and what it costs</summary>

<p align="center">
  <img src="docs/images/cache-fetch.svg" alt="When the model fetches IMG-001, the original is attached at the end of the current turn and the placeholder in turn 1 stays as it is, so every earlier turn is read from the cache. In the next turn the fetched copy becomes a one-line note, and only what came after it is processed again." width="100%">
</p>

This is not free. After a turn with images, the rest of that turn is processed again once, and the model writes a short line for each new image. Changing an old image in the panel (unchecking it, checking it again, **Send every turn**) changes the chat at that image, so what follows it is processed again once. In our [long-task comparison in Claude Code](eval/long-task/README.md), 87% of the input was read from the cache with the plugin and 91% without it.

An agent's own compaction, and clearing old tool results on the API side (Anthropic's context editing, for example), remove early content so that what follows is processed again: the third row of the first figure.

</details>

## Works with

**[Google Antigravity App](INSTALL.md#google-antigravity-app) supports automatic image selection and on-demand MP4 and MP3 reads on Windows, macOS and Linux.** Sign in with your Google account. No API key is required.

CAM handles large requests in the background. MP4 and MP3 files Gemini opens with `read_file` stay available for the entire turn. On follow-ups, CAM skips repeated uploads and Gemini can reopen just the file it needs. Keep the originals at the same paths. CAM leaves directly uploaded audio and video unchanged.

Codex and Claude Code also have the panel on desktop. WorkBuddy, Gemini CLI, DeepSeek Harness and Hermes Agent are tested live with auto-select. The remaining agents below have adapters based on their code and documentation. If you use one of them, please [tell us how it went](https://github.com/chipfighter/context-attachment-manager/issues).

| Agent | What it is | Support |
|---|---|---|
| [Codex](https://github.com/openai/codex) | OpenAI's coding agent, desktop and CLI | Auto-select + panel, tested |
| [Claude Code](https://github.com/anthropics/claude-code) | Anthropic's coding agent, desktop and CLI | Auto-select + panel (desktop), tested |
| [WorkBuddy](https://www.workbuddy.cn) | Tencent's desktop AI work assistant, with CodeBuddy inside | Auto-select, tested |
| [Google Antigravity App](https://antigravity.google/) | Google’s desktop agent, signed in with a Google account | [Auto-select + on-demand MP4 and MP3](INSTALL.md#google-antigravity-app) |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli) | Google's open-source terminal agent | Auto-select, tested |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | DeepSeek's agent harness where everything is a plugin | Auto-select (dsh plugin), tested |
| [Hermes Agent](https://github.com/NousResearch/hermes-agent) | Nous Research's open-source agent for terminal, desktop and gateways | Auto-select (Hermes plugin), tested |
| [OpenCode](https://github.com/anomalyco/opencode) | Open-source terminal coding agent for any model provider | Auto-select, not tested yet |
| [pi](https://github.com/earendil-works/pi) | Minimal, extensible terminal coding agent | Auto-select (pi extension), not tested yet |
| [Qwen Code](https://github.com/QwenLM/qwen-code) | Qwen's open-source terminal agent | Auto-select, not tested yet |
| [Cline](https://github.com/cline/cline) | Open-source coding agent for VS Code, JetBrains and the terminal | Auto-select, not tested yet |
| [Kilo Code](https://github.com/Kilo-Org/kilocode) | Open-source coding agent for VS Code, JetBrains and the terminal | Auto-select, not tested yet |
| [goose](https://github.com/aaif-goose/goose) | Open-source agent for desktop and terminal, extended with MCP | Auto-select, not tested yet |
| [Cherry Studio](https://github.com/CherryHQ/cherry-studio) | Open-source desktop chat client for many models | Auto-select, not tested yet |

Setup for these agents: [INSTALL.md](INSTALL.md#other-agents). To connect another agent, see [ADAPTERS.md](ADAPTERS.md).

## FAQ

### Why do AI agents get slow or fail with "request too large" (413) in chats with many images?

Agents resend every earlier image with each new message, so requests grow quickly, token costs pile up, and long chats can hit request-size limits (such as `413 Payload Too Large`) or stop going through. In Codex, a chat with nine keyframes grew to 42.4 MB and could not be sent after a restart or a compaction; with Context Attachment Manager the same requests were 0.12 MB.

### How do I remove old images from context without breaking the prompt cache?

Context Attachment Manager replaces each image from earlier turns with a fixed one-line ID placeholder once, and never changes that placeholder afterward. When the model fetches an original back with `cam_view_image`, it is added at the end of the current turn, so earlier turns are still read from the prompt cache. After a turn with images, only the rest of that turn is processed again once. In our long-task comparison in Claude Code, 87% of the input was read from the cache with the plugin versus 91% without it.

### How is it different from compaction, dropping history, or resizing images?

Compaction and dropping early history remove the early part of the chat, and resizing or compressing images changes it. Either way nearly the whole conversation misses the prompt cache and is processed again, leaving the model with only a summary or a lower-resolution copy. With Context Attachment Manager, earlier turns stay cached, only the rest of the previous turn is processed again, and the model fetches the full-resolution original back by its ID.

### Does the model still know the earlier images after compaction?

Yes. Every image has an ID such as `IMG-001`, and the model notes one line on each: its category, a name, and the characters in it. These stay in the placeholders after compaction, and the model fetches the original by its ID when it needs to look again.

### Does Codex upload every image again at each step of a long task?

With **Auto-select** on, a main task using ChatGPT sign-in can reuse Codex's WebSocket connection. If tools return images one at a time, CAM sends each at its original size and can send just the new results on later steps. If a tool returns different images of the same dimensions together, Codex switches to a full HTTP request to preserve visual detail. Images can then be uploaded again.

If an existing task keeps using HTTP after you update CAM, wait for active tasks to finish, fully quit Codex, then reopen it and resume the same task. This lets Codex try WebSocket again.

### Does it handle the many screenshots from computer use and browser use?

Yes. In Codex and Claude Code, if a tool returns 18 screenshots at once, the model sees all 18 together. As it works, CAM can replace older batches with placeholders. The model can fetch any screenshot again by ID.

### Does it reduce PDF token usage and handle large PDFs?

In Claude Code, yes. Normally, every PDF Claude Code reads is sent again in full with every following message, which quickly drives up token usage. With **Auto-select** on, a PDF from an earlier turn goes out as a short placeholder with an ID such as `PDF-001`, and the model fetches only the specific pages it needs by ID and page number. Text PDFs and scans both work. Codex never sends PDF files themselves; pages turned into images there are managed like any other image.

### Are my images deleted, or sent anywhere else?

No. The plugin runs on your computer. Your original images and chat history stay as they are, and requests go to the service your agent already uses. Apart from those requests, it asks GitHub about once a day whether there is a new version; that request carries nothing about you, and you can turn automatic updates off in the panel.

### Which AI agents does it work with, and does one shared proxy serve multiple sessions?

We've tested Codex, Claude Code, Google Antigravity App, WorkBuddy, Gemini CLI, DeepSeek Harness and Hermes Agent live. See the [agent list](#works-with) for features and other adapters. Proxy-based agents share one local engine and MCP server (`cam_view_image`) across concurrent sessions. Image IDs are scoped to each session. DeepSeek Harness and Hermes Agent run as native in-process plugins. CAM is free and open source under the MIT license.

### How do I install it? Do I need a terminal?

For most agents, just send the [installation request](#get-started-in-three-steps) above. In Codex you can also install from the Plugins page. [Google Antigravity App](INSTALL.md#google-antigravity-app) needs a terminal for setup. After that, open **Antigravity (CAM)** from Applications on macOS, use one PowerShell command or an optional shortcut on Windows, or run the two printed commands in separate terminals on Linux.

<p align="center"><sub><a href="CHANGELOG.md">Changelog</a> · <a href="CONTRIBUTING.md">Contributing</a> · <a href="LICENSE">MIT License</a></sub></p>
