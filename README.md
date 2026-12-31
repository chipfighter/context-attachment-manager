<h1 align="center"><img src="plugin/assets/logo.png" width="34" height="34" align="absmiddle" alt=""> Context Attachment Manager (CAM)</h1>

<p align="center">
  <b>Which draft did we pick? What still needs work?</b><br>
  CAM manages multimodal context locally so your agent can reopen a draft and pick up the review.
</p>

<p align="center">
  <b><a href="#install">Install</a></b> &nbsp;·&nbsp; <a href="#review">Reviews</a> &nbsp;·&nbsp; <a href="#handoff">Handoff</a> &nbsp;·&nbsp; <a href="#media">Files</a> &nbsp;·&nbsp; <a href="#sdk">SDK</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/project-media.svg#still">
    <img src="docs/images/project-media.svg" width="100%" alt="A selected design moves between Claude Code, Codex and Gemini in Antigravity App. Your Agent connects via the CAM SDK. File support includes images, audio, video, PDFs and tool logs, depending on the client.">
  </picture>
</p>

<p align="center"><sub>English &nbsp;·&nbsp; <a href="README_CN.md">简体中文</a> &nbsp;·&nbsp; <a href="#languages">All 18 languages</a></sub></p>

<a name="install"></a>

## Quick start

For [Codex](INSTALL.md#codex) or [Claude Code](INSTALL.md#claude-desktop), follow the [installation guide](INSTALL.md) or send your agent this message.

> **Privacy**　CAM leaves originals untouched and backs up Codex settings before changing them. The local proxy can read request bodies and authentication headers. Model charges apply. [Desktop handoff](INSTALL.md#visual-handoff) is on by default and can send descriptions, selections, your exact feedback and requested images to another provider.

```text
Install CAM using this guide.
https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md
```

Restart Codex or start a new Claude Code session. For **Antigravity App**, open the app with the [CAM launcher](INSTALL.md#google-antigravity-app).

[All 14 platforms](#platforms) · [Local data](INSTALL.md#your-data) · [Updates](INSTALL.md#update) · [Uninstall](INSTALL.md#uninstall)

<a name="review"></a>

## Continue a design review in a new chat

In Codex, sign in with ChatGPT and upload three PNG drafts together in a main chat. Leave Auto-select and handoff on. Use the same account, client profile and project folder in both chats.

> **Pick a draft**　Use the second version of the review page. Make the title bigger, turn the button green and add more space between rows.
>
> **Confirm an edit**　I've checked the larger title. That change is done.
>
> **Start a new chat**　Which version of the review page did we settle on? What edits are still outstanding?

**Version 2, with two edits left.** The button should be green and the rows need more space. Uploading another draft won't change your selection.

CAM recognizes direct choices and feedback in English and Chinese. An edit the agent reports stays unconfirmed until you accept it. The local index expires after seven days without a change.

[Try the offline demo](docs/projects.md#review) · [Change your selection](docs/projects.md#correct-a-mistake-or-recover-a-missing-review) · [Turn off automatic review](docs/projects.md#privacy)

### How do I check the original after context compaction?

Describe what you want to see. Codex and Claude Code can use CAM’s local image index to fetch one or more original screenshots from your conversation history.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/cam-en-dark.gif">
    <img src="docs/images/cam-en-light.gif" width="100%" alt="For a label change, CAM replaces six screenshots with IDs. The request body drops from 3.09 MB to 10.3 KB. Codex then retrieves the first mobile screenshot and moves the heart back to the top right of the photo, keeping the new layout and label.">
  </picture>
</p>

<p align="center"><sub>“Keep the new layout. Put the heart back where it was in the first draft.” Codex retrieved one of six screenshots.</sub></p>

<a name="handoff"></a>

## Switch agents on the same computer

**Hand off a design.** Pick version 7 in Codex, then open the same project in Antigravity App. Gemini can answer “Which version did we choose?” from the decision alone. Ask “What color is the badge?” and it can fetch the original to check.

[Desktop handoff](INSTALL.md#visual-handoff) is a preview enabled by default for Codex ↔ Claude Code and Codex ↔ Gemini in Antigravity. Use the same project folder and CAM engine with Auto-select on. Each set supports up to 20 PNGs. Chat histories stay separate.

**Share project files and review progress.** The [project library](docs/projects.md#access) is off by default. Open it from **Project** in the Codex or Claude Code panel, or use the [terminal command](INSTALL.md#project-library). Restart your clients after first setup, then grant access to each participant, including your own [SDK client](#sdk).

Share specific image versions, audio and video excerpts, PDF pages or log lines. [Selections and feedback status](docs/projects.md#share-review) require separate approval. After setup, close the panel and work in chat.

<details>
<summary>SDK demo · Watch four agents take a design from selection to export</summary>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/handoff-en-dark.gif">
    <img src="docs/images/handoff-en-light.gif" width="100%" alt="CAM SDK example. Codex selects version 7, Gemini switches to version 1, Claude Code checks the badge and Your Agent exports version 1.">
  </picture>
</p>

<p align="center"><sub>In this SDK example, Gemini switches the selection from version 7 to version 1. Claude Code checks the badge and your agent exports the original.</sub></p>

</details>

<a name="media"></a>

## Supported files and agents

CAM supports images, audio, video, PDFs and tool logs. What you can retrieve depends on the client.

| Client | What you can ask for |
| --- | --- |
| **Codex** | Retrieve images, [look up log lines](INSTALL.md#long-screenshot-sessions) or [replay conversation audio](INSTALL.md#conversation-audio). Request part of a WAV or a whole MP3. |
| **Claude Code** | Reopen an image or check a table or footnote on a specific page of a PDF the agent has already read in full. |
| **Antigravity** | Gemini can reopen eligible [local MP3 and MP4 files](INSTALL.md#google-antigravity-app) by path after a full `read_file`. Direct uploads are unchanged. |
| **Your Agent** | Manage image history with the [CAM SDK](#sdk) or access approved versions, decisions and feedback in a local project. |

**Codex project files** require separate grants for audio and video. Compare [PCM16 WAV recordings](INSTALL.md#project-wav-files) with a supported Astra model or compare [MP4 versions](INSTALL.md#local-mp4-versions) in the local panel. Sending video clips to the model is experimental and off by default.

Even when a model understands audio and video directly, it can only check what the client sends. Video frames carry no sound. A WAV on disk may reach the model as a filename alone. [What each client receives](docs/projects.md#clients)

<a name="platforms"></a>

<details>
<summary>All 14 clients and frameworks · Setup and test coverage</summary>

The table covers automatic image selection. We tested original image retrieval in seven real clients, four of them with simulated replies.

| Platform | How to connect | Testing |
| --- | --- | --- |
| [Codex](https://github.com/openai/codex) | [Desktop (with panel) or CLI](INSTALL.md#codex) | Live model |
| [Claude Code](https://github.com/anthropics/claude-code) | [Code tab (with panel) or CLI](INSTALL.md#claude-desktop) | Live model |
| [Google Antigravity App](https://antigravity.google/) | [CAM launcher for Gemini](INSTALL.md#google-antigravity-app) | Live model |
| [WorkBuddy](https://www.workbuddy.cn) | Local proxy and MCP | Real client, simulated replies |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli) | Local proxy and MCP (API key) | Real client, simulated replies |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | Native dsh plugin | Real client, simulated replies |
| [Hermes Agent](https://github.com/NousResearch/hermes-agent) | Native Python plugin | Real client, simulated replies |
| [OpenCode](https://github.com/anomalyco/opencode) | Provider settings and MCP | Adapter available |
| [pi](https://github.com/earendil-works/pi) | pi extension | Adapter available |
| [Qwen Code](https://github.com/QwenLM/qwen-code) | Provider settings and MCP | Adapter available |
| [Cline](https://github.com/cline/cline) | Custom provider and MCP | Adapter available |
| [Kilo Code](https://github.com/Kilo-Org/kilocode) | Custom provider and MCP | Adapter available |
| [goose](https://github.com/aaif-goose/goose) | Extension in `config.yaml` | Adapter available |
| [Cherry Studio](https://github.com/CherryHQ/cherry-studio) | API host and MCP in Settings | Adapter available |

[Setup and sign-in requirements](INSTALL.md#other-agents) · [Which agents can hand off to each other?](INSTALL.md#visual-handoff) · [Connect your own agent via the SDK](#sdk)

</details>

<a name="controls"></a>

<details>
<summary>Panel, manual selection, project permissions and updates</summary>

- Open **Context Assets** in Codex desktop or enter `/cam` in Claude Desktop’s Code tab. Pin a reference to send it on every turn.
- Codex project media access is opt-in on Windows and experimental on Linux. It is unavailable on macOS. Replaying conversation audio needs no project grant.
- Codex and Claude Code plugins installed from GitHub update automatically by default. [Disable updates](INSTALL.md#update)
- [Large requests and reconnects](INSTALL.md#long-screenshot-sessions)

</details>

<details>
<summary>See local stats for the past 7 or 30 days</summary>

Open **Stats** in the Codex or Claude Code panel to see how often CAM omitted images, how request sizes changed and how many originals your agent retrieved after compaction. CAM stores only dates and numbers for these stats, locally.

<img src="docs/images/stats-en.png" width="360" alt="Example of local usage over 30 days with daily image omissions, net request body size change and originals retrieved.">

From a source checkout, run `./cam stats` on macOS or Linux, or `.\cam.cmd stats` in PowerShell. Use `--json` for daily totals. [How CAM counts and how to run a local check with cam doctor](INSTALL.md#usage-statistics)

</details>

<a name="use-cases"></a>

## More ways to use CAM

- **Front-end development**　Compare a mockup with the implemented page to check button placement, spacing and selected states.
- **Browser automation**　Retrieve screenshots from before and after a checkout failure, find the field that went blank and [check the original log](INSTALL.md#long-screenshot-sessions).
- **Video production**　If a red scarf turns blue in shot 8, retrieve the character sheet and the last frame of shot 7 together. Check continuity and redo just shot 8.
- **Audio review**　Ask Codex to compare three voice takes. When space permits, consecutive replays keep all three recordings in one request.
- **Product photography**　Pin a packaging reference so your agent can check the logo and colors each time the background changes.

<a name="sdk"></a>

## Connect your own agent

[CAM SDK 0.3.0](sdk/README.md) requires Node.js 24+ and ESM. Use `createCAM()` to replace batches of older tool screenshots with IDs during a long turn. Keep the original history in your app. IDs last only for the current in-memory session. [Chat Completions](sdk/README.md#protocols) requires a compatible gateway that supports images in tool results.

Use [`connectProject()`](sdk/README.md#same-machine-projects) with a local CAM 0.24.0 installation and `turn.review()` to continue approved design reviews across sessions.

[Download the SDK](https://github.com/chipfighter/context-attachment-manager/releases/download/sdk-v0.3.0/context-attachment-manager-sdk-0.3.0.tgz) · [Wire CAM into a model loop](sdk/README.md#wire-it-into-a-model-loop) · [Adapt an existing client](ADAPTERS.md)

<details>
<summary>Run the two-provider example without an API key</summary>

Run these commands from the repository root. The example simulates both providers.

```sh
cd sdk
npm install
npm pack
node examples/orders.mjs
```

Install the generated `.tgz` in your project and register `cam_view_image`. Pass requests through `prepare` and send only `prepared.body` to the model. [See the example](sdk/examples/orders.mjs)

</details>

<a name="developers"></a>

<details>
<summary>See how client adapters and the SDK connect to CAM</summary>

```mermaid
flowchart TB
    C["Codex"] --> P(["Client adapters"])
    G["Gemini"] --> P
    A["Claude Code"] --> P
    Y["Your Agent"] --> S(["Node.js SDK"])
    P --> M["CAM<br/>Multimodal context"]
    S --> M
    M --> I["Index assets"]
    M --> O["Omit old images"]
    M --> R["Fetch originals"]
    M --> H["Share decisions"]
    classDef core fill:#18558f,color:#fff,stroke:#144d83,stroke-width:2px
    classDef entry fill:#eaf3ff,color:#164679,stroke:#8eb5e1
    classDef task fill:#e4f6ef,color:#105540,stroke:#7dbba9
    class M core
    class P,S entry
    class I,O,R,H task
```

</details>

<details>
<summary>How CAM keeps originals available and reduces repeat uploads</summary>

A thumbnail can make small text unreadable. A summary can miss the field you ask about next. CAM leaves a stable ID where the image was and appends the original to the current turn when the agent requests it. Your local conversation and files stay intact.

The chart compares four ways to send the conversation. Blue shows the prefix the provider can reuse.

![Four ways to send an image-heavy conversation and how much of each request prefix can be reused.](docs/images/cache-compare.svg)

The [platform adapter](https://github.com/chipfighter/context-attachment-manager/tree/main/plugin/src/adapters) identifies the session, the [protocol adapter](https://github.com/chipfighter/context-attachment-manager/tree/main/plugin/src/adapters/protocols) locates the images and the [shared core](https://github.com/chipfighter/context-attachment-manager/blob/main/plugin/src/core/session.ts) decides which originals to send. With Auto-select on, the model requests images by ID through `cam_view_image`. CAM omits the fetched copies on the next turn.

![IMG-001 stays in place. The original returns at the end of the current turn and the next request omits the copy.](docs/images/cache-fetch.svg)

</details>

<a name="results"></a>

## Test results and limits

- [Real-world long Codex sessions](eval/codex-long-sessions.md)　In a paired video review continuation (turn 44, after 5 compactions), stock Codex took 21 requests and 8 min 13 s after an HD upload failed; Codex + CAM recovered four stills from history in 5 requests and 1 min 45 s (−75.6% total input; Q2 alone was ~13 s slower). On a second huge forked session (turn 71), CAM finished auto-compaction and retrieved the chosen original plus two previews in ~126 s, while stock dropped five times over ~401 s without finishing.
- [Multi-version real-session telemetry](eval/codex-history-telemetry.md)　Across 3,773 metered responses in those two real projects (`v0.21.3`–`v0.24.0`), weighted cache hit rate was 97.71% (99.54% median per response), 971 matched HTTP bodies shrank from 103.88 GB to 12.17 GB (−88.3%), 257 requests over 256 MiB completed under budget, and all 394 delivered images matched originals byte-for-byte.

[See the real-world reports, methodology and archived synthetic checks →](eval/README.md)

---

<p align="center"><a href="https://github.com/chipfighter/context-attachment-manager/discussions/34">Join the discussion</a> · <a href="https://github.com/chipfighter/context-attachment-manager/issues/new/choose">Report a bug</a> · <a href="CHANGELOG.md">Changelog</a> · <a href="CONTRIBUTING.md">Contributing</a> · <a href="LICENSE">MIT</a></p>

<a name="languages"></a>

<p align="center"><sub>
  <b>English</b> · <a href="README_CN.md">简体中文</a> · <a href="README_TW.md">繁體中文</a> · <a href="README_JA.md">日本語</a> · <a href="README_KO.md">한국어</a> · <a href="README_VI.md">Tiếng&nbsp;Việt</a><br>
  <a href="README_ES.md">Español</a> · <a href="README_PT_BR.md">Português&nbsp;(Brasil)</a> · <a href="README_FR.md">Français</a> · <a href="README_DE.md">Deutsch</a> · <a href="README_IT.md">Italiano</a> · <a href="README_PL.md">Polski</a><br>
  <a href="README_RU.md">Русский</a> · <a href="README_TR.md">Türkçe</a> · <a href="README_AR.md">العربية</a> · <a href="README_HI.md">हिन्दी</a> · <a href="README_ID.md">Bahasa&nbsp;Indonesia</a> · <a href="README_TH.md">ไทย</a>
</sub></p>
