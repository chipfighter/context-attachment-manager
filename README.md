<h1 align="center"><img src="plugin/assets/logo.png" width="36" height="36" align="absmiddle" alt=""> Context Attachment Manager (CAM)</h1>

<p align="center"><b>Which draft did we pick? What still needs work? Ask in a new chat.</b></p>

**Context Attachment Manager (CAM)** is a local multimodal context manager for AI agents. It follows design choices and feedback in your conversations and retrieves earlier images, audio, video, PDF pages and tool logs on demand in [supported clients](#media).

Codex and Claude Code can retrieve original images after context compaction. [Continue a design review](docs/projects.md#review) in the same client or [share selected project files](#handoff) across Codex, Claude Code, Gemini in Antigravity App and your own Node.js agent on one computer.

<p align="center"><b><a href="#install">Install</a></b> · <a href="#media">File support</a> · <a href="#platforms">14 platforms</a> · <a href="#sdk">SDK</a> · <a href="#developers">Architecture</a> · <a href="#handoff">Handoff demo</a> · <a href="#use-cases">Use cases</a> · <a href="#results">Tests</a></p>

<p align="center">
  <b>English</b> &nbsp; <a href="README_CN.md">简体中文</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_TW.md">繁體中文</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_JA.md">日本語</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_KO.md">한국어</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_VI.md">Tiếng&nbsp;Việt</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_ES.md">Español</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_PT_BR.md">Português&nbsp;(Brasil)</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_FR.md">Français</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_DE.md">Deutsch</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_IT.md">Italiano</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_PL.md">Polski</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_RU.md">Русский</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_TR.md">Türkçe</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_AR.md">العربية</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_HI.md">हिन्दी</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_ID.md">Bahasa&nbsp;Indonesia</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_TH.md">ไทย</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/project-media.svg#still">
    <img src="docs/images/project-media.svg" width="100%" alt="A selected design moves between Claude Code, Codex and Gemini in Antigravity App. Your Agent connects via the CAM SDK. File support includes images, audio, video, PDFs and tool logs, depending on the client.">
  </picture>
</p>

<a name="developers"></a>

## How does CAM retrieve screenshots after context compaction?

CAM indexes images locally and replaces older ones with short IDs. After compaction, Codex and Claude Code can use that index to fetch one or more originals from local chat history. Just describe the image you want.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/cam-en-dark.gif">
    <img src="docs/images/cam-en-light.gif" width="100%" alt="For a label change, CAM replaces six screenshots with IDs. The request body drops from 3.09 MB to 10.3 KB. Codex then retrieves the first mobile screenshot and moves the heart back to the top right of the photo, keeping the new layout and label.">
  </picture>
</p>

<p align="center"><sub>“Keep the new layout. Put the heart back where it was in the first draft.” Codex fetched one of six screenshots.</sub></p>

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

<a name="handoff"></a>

### Can Gemini open a draft I picked in Codex?

Yes. Pick version 7 in Codex, then open the same project in Antigravity App. With CAM’s desktop handoff preview, Gemini can tell you which version you picked from the saved decision alone. Ask about the badge color and it fetches version 7 to check.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/handoff-en-dark.gif">
    <img src="docs/images/handoff-en-light.gif" width="100%" alt="CAM SDK example. Codex selects version 7, Gemini switches to version 1, Claude Code checks the badge and Your Agent exports version 1.">
  </picture>
</p>

<p align="center"><sub>SDK example · After you switch to version 1 in Gemini, Claude Code checks the updated style and your own agent exports the original.</sub></p>

**Desktop handoff preview** · Codex ↔ Gemini in Antigravity App and Codex ↔ Claude Code share design decisions and requested originals. Use the same project folder and local CAM engine with Auto-select on. Each eligible set supports up to 20 PNGs. Chat histories stay separate. Audio, video and PDFs stay outside the handoff. [Setup, limits and opt-out](INSTALL.md#visual-handoff)

**[Pick up a design review in a new chat](docs/projects.md#review)** · With Auto-select and handoff on, use the same account, client and project folder. Upload the PNG drafts together, then talk normally.

> **You**　Use the second version of the review page. Make the title bigger, turn the button green and add more space between rows.<br>
> **You, later**　I've checked the larger title. That change is done.<br>
> **You, in a new chat**　Which version of the review page did we settle on? What edits are still outstanding?

The answer should be **version 2, with two edits left**. CAM can match direct choices and feedback in English and Chinese. An agent's own report stays unconfirmed until you accept it. No board to update. The local index expires after seven days without a change. [Try the offline demo](docs/projects.md#review)

**[Share a project across four clients](docs/projects.md#share-review)** · Open `cam project` once to grant each participant access. Approve chat selections and feedback separately from images, PDF pages, audio or video excerpts and log lines. You can close the panel and work in chat. [What each client receives](docs/projects.md#clients)

<details>
<summary>How CAM keeps originals available and reduces repeat uploads</summary>

A thumbnail can make small text unreadable. A summary can miss the field you ask about next. CAM leaves a stable ID where the image was and appends the original to the current turn when the agent requests it. Your local conversation and files stay intact.

The chart compares four ways to send the conversation. Blue shows the prefix the provider can reuse.

![Four ways to send an image-heavy conversation and how much of each request prefix can be reused.](docs/images/cache-compare.svg)

The [platform adapter](https://github.com/chipfighter/context-attachment-manager/tree/main/plugin/src/adapters) identifies the session, the [protocol adapter](https://github.com/chipfighter/context-attachment-manager/tree/main/plugin/src/adapters/protocols) locates the images and the [shared core](https://github.com/chipfighter/context-attachment-manager/blob/main/plugin/src/core/session.ts) decides which originals to send. With Auto-select on, the model requests images by ID through `cam_view_image`. CAM omits the fetched copies on the next turn.

![IMG-001 stays in place. The original returns at the end of the current turn and the next request omits the copy.](docs/images/cache-fetch.svg)

</details>

<a name="install"></a>

## Install the plugin

**Before you install**

- The guide sets up the agent you're using. CAM reads original chats and files without editing them. Codex setup backs up its configuration before changing the connection.
- The local proxy can read request bodies and authentication headers. Model charges apply. [Automatic handoff](INSTALL.md#visual-handoff) can send descriptions, decisions and requested originals to another provider.
- Codex and Claude Code plugins installed from GitHub update automatically by default. [Disable updates](INSTALL.md#update) · [Local data](INSTALL.md#your-data) · [Restore and uninstall](INSTALL.md#uninstall)

**Codex and Claude Code** · [Install manually](INSTALL.md) or paste this into your agent. [Panel and image controls](#controls)

```text
Install Context Attachment Manager using this guide.
https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md
```

**Google Antigravity App** · Follow the [setup guide](INSTALL.md#google-antigravity-app) and use the CAM launcher. The regular app icon still connects directly to Google.

**Other agents** · [See all 14 platforms](#platforms) · [Find setup instructions](INSTALL.md#other-agents)

<a name="media"></a>

**Which files can my agent use?**

| Client | What you can ask for |
| --- | --- |
| **Codex** | Retrieve screenshots or [exact lines from tool logs](INSTALL.md#long-screenshot-sessions). [Replay conversation audio](INSTALL.md#conversation-audio) after compaction, including a WAV excerpt or a whole MP3. |
| **Codex project files** | Compare [PCM16 WAV takes](INSTALL.md#project-wav-files) with a supported Astra model. Save and compare [MP4 versions](INSTALL.md#local-mp4-versions) in the local panel. WAV and MP4 need separate grants. Sending video clips to the model is experimental and off by default. |
| **Claude Code** | Fetch an original image or check a specific page of a PDF the agent has already read in full. |
| **Gemini in Antigravity App** | Reopen eligible [local MP3 and MP4 files](INSTALL.md#google-antigravity-app) by path after a full `read_file`. Direct uploads are unchanged. |
| **Your Agent** | Use the [Node.js SDK](#sdk) to retrieve images in one process or connect to the same local project and follow an approved design review. |

A model may understand audio and video directly. What it can check in a particular chat depends on what the client sends. A video frame carries no sound. A WAV saved on disk may never reach the model. CAM keeps the version and lets an authorized client request the part it needs.

<a name="controls"></a>

<details>
<summary>Panel, manual selection and project permissions</summary>

- Open **Context Assets** in Codex desktop or enter `/cam` in Claude Desktop’s Code tab. Pin a reference to send it on every turn.
- Codex project media access is opt-in on Windows and experimental on Linux. It is unavailable on macOS. Replaying conversation audio needs no project grant.
- [Large requests and reconnects](INSTALL.md#long-screenshot-sessions)

</details>

### See what CAM has done for you

Open **Stats** in the Codex or Claude Code panel to see how often CAM omitted images, how much smaller or larger request bodies became, and how many originals your agent fetched after compaction. Switch between 7 and 30 days. Only dates and numbers are stored for stats, locally.

<details>
<summary>View example stats and terminal commands</summary>

<img src="docs/images/stats-en.png" width="360" alt="Example of local usage over 30 days with daily image omissions, net request body size change and originals retrieved.">

From a source checkout, run `./cam stats` on macOS or Linux, or `.\cam.cmd stats` in PowerShell. Use `--json` for daily totals. [How CAM counts and how to run a local check with cam doctor](INSTALL.md#usage-statistics)

</details>

<a name="sdk"></a>

## Add image retrieval to your agent with the Node.js SDK

**[CAM SDK 0.2.0](sdk/README.md)** · Use `createCAM()` for in-process image history. Use `connectProject()` for a shared local project and `turn.review()` to follow a selection and its edits across approved sessions. [Download the SDK](https://github.com/chipfighter/context-attachment-manager/releases/download/v0.22.0/context-attachment-manager-sdk-0.2.0.tgz)

Run the two-provider example from a full checkout with Node.js 24+ and ESM. It simulates both providers and needs no API key.

```sh
cd sdk
npm install
npm pack
node examples/orders.mjs
```

Install the generated `.tgz` in your project. Register `cam_view_image`, pass requests through `prepare` and return originals with `result`. [Wire CAM into a model loop](sdk/README.md#wire-it-into-a-model-loop) · [Two-provider example](sdk/examples/orders.mjs) · [Adapt an existing client](ADAPTERS.md)

<a name="use-cases"></a>

## Use cases for multimodal AI agents

1. **Automated short dramas and video production** · An agent creates storyboards with an image model and renders shots with a video model. If it spots a red scarf turning blue in shot 8, it can use CAM to retrieve the character sheet and the last frame of shot 7 together, check continuity and regenerate just shot 8.
2. **Computer use with continuous screenshots** · When a checkout test fails after dozens of steps, Codex can fetch the original screens from before and after the failure in one call. If CAM shortened a test log, Codex can [look up the exact lines](INSTALL.md#long-screenshot-sessions) without rerunning the test.
3. **Video and audio review** · Ask Codex to compare three voice takes. During consecutive replays, CAM can keep all three in the same request when space permits. In Antigravity App, Gemini can leave a previously read MP4 out while you edit captions and reopen it to check a line of dialogue.

### More ways to use CAM

- **Long conversations** · After compaction in Codex or Claude Code, reopen an early screenshot to check a chart value the summary missed.
- **Browser automation** · Compare two screenshots of the same checkout page to see which form field went blank after submission.
- **UI design and front-end development** · Compare a mockup with the implemented page to check spacing, button placement and states.
- **E-commerce product images** · Pin a packaging reference to check the logo and colors each time the background changes.
- **PDF review** · With Auto-select on, Claude Code can retrieve individual pages of a PDF it read in full to check tables or footnotes.
- **Cross-agent handoff** · Pick a draft in Codex, then [switch to Gemini or Claude Code](INSTALL.md#visual-handoff) to check a detail on that draft.
- **Custom agents** · Use the [Node.js SDK](#sdk) to share an authorized task within one process. One agent records the choice and another fetches only the approved image for export.

<a name="results"></a>

## How does CAM handle long Codex tasks?

In [two controlled audio comparisons](eval/validation/retrieval/native-audio_CN.md), Codex with Astra replayed three synthetic recordings once each. It correctly counted the tones in all three in both English and Chinese. The test allowed one recording per call.

In a [live ten-turn review](eval/validation/retrieval/v20-pilot.md), Codex independently retrieved the exact log line and original screenshot. The test controller stopped the CAM session after answer nine. We resumed it for the final handoff. Stock Codex finished in one run. CAM used 2.69% less input but cost 19.69% more at the published rates.

In a [separate offline replay](eval/benchmarks/v20-general_CN.md) with a 3 MiB request limit, CAM completed all 105 steps. Stock Codex stopped at screenshot 11.

[See the test cases, token counts and limitations →](eval/README.md)

<a name="platforms"></a>

## Supported agents and frameworks

CAM has auto-select adapters for **14 clients and frameworks**. We’ve tested image retrieval in seven. [Desktop handoff](#handoff) is available for two pairs of agents.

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

<p align="center"><b>What do you want your agent to find again in a long chat?</b><br>
  <a href="https://github.com/chipfighter/context-attachment-manager/discussions/34">Join the discussion</a> · <a href="https://github.com/chipfighter/context-attachment-manager/issues/new/choose">Report a bug</a>
</p>

<p align="center"><sub><a href="https://github.com/chipfighter/context-attachment-manager/blob/main/CHANGELOG.md">Changelog</a> · <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/CONTRIBUTING.md">Contributing</a> · <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/LICENSE">MIT License</a></sub></p>
