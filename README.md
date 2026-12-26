<h1 align="center"><img src="plugin/assets/logo.png" width="36" height="36" align="absmiddle" alt=""> Context Attachment Manager (CAM)</h1>

<p align="center"><b>Dozens of messages later, your agent can still find the right image.</b></p>

**CAM** helps AI agents work through long tasks without repeatedly sending every screenshot, video keyframe or design draft. Codex and Claude Code can retrieve originals even after context compaction. Codex can also look up exact lines from earlier tool logs. [Switch agents](#handoff) and keep the draft you chose.

<p align="center"><b><a href="#install">Install</a></b> · <a href="#platforms">14 platforms</a> · <a href="#sdk">SDK</a> · <a href="#developers">Architecture</a> · <a href="#handoff">Handoff demo</a> · <a href="#use-cases">Use cases</a> · <a href="#results">Tests</a></p>

<p align="center">
  <b>English</b> &nbsp; <a href="README_CN.md">简体中文</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_TW.md">繁體中文</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_JA.md">日本語</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_KO.md">한국어</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_VI.md">Tiếng&nbsp;Việt</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_ES.md">Español</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_PT_BR.md">Português&nbsp;(Brasil)</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_FR.md">Français</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_DE.md">Deutsch</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_IT.md">Italiano</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_PL.md">Polski</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_RU.md">Русский</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_TR.md">Türkçe</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_AR.md">العربية</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_HI.md">हिन्दी</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_ID.md">Bahasa&nbsp;Indonesia</a> &nbsp; <a href="https://github.com/chipfighter/context-attachment-manager/blob/main/README_TH.md">ไทย</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/cam-en-dark.gif">
    <img src="docs/images/cam-en-light.gif" width="100%" alt="For a label change, CAM replaces six screenshots with IDs. The request body drops from 3.09 MB to 10.3 KB. Codex then retrieves the first mobile screenshot and moves the heart back to the top right of the photo, keeping the new layout and label.">
  </picture>
</p>

<p align="center"><sub>“Keep the new layout. Put the heart back where it was in the first draft.” Codex fetched one of six screenshots.</sub></p>

<a name="developers"></a>

## How does CAM retrieve screenshots after context compaction?

CAM indexes images locally and replaces older ones with short IDs. After compaction, Codex and Claude Code can use that index to fetch one or more originals from local chat history. Just describe the image you want.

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

**Desktop handoff preview** · Codex ↔ Gemini in Antigravity App and Codex ↔ Claude Code keep separate histories. Use the same project folder and local CAM engine with Auto-select on. Each eligible set supports up to 20 PNGs. [Setup, limits and opt-out](INSTALL.md#visual-handoff)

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

<a name="controls"></a>

<details>
<summary>Panel, manual selection, audio and video</summary>

- In Codex, [replay earlier conversation audio](INSTALL.md#conversation-audio) by ID, even after compaction. Project WAV and MP4 files require separate permission.
- Open **Context Assets** in Codex desktop or enter `/cam` in Claude Desktop’s Code tab. Pin a reference to send it on every turn.
- In Antigravity App, Gemini can reread eligible local MP4 and MP3 files after reading them in full with `read_file`. Direct uploads are unchanged.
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

**CAM SDK · Preview** · Have a storyboard agent record which character sheet and video keyframe you chose. A review agent can retrieve both originals in one call. The SDK runs in your process. Your host controls access, stores the history and coordinates handoffs.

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

**CAM provides multimodal context infrastructure for AI agents.** Your agent generates, reviews and revises content. CAM manages which assets it sends with each request.

1. **Automated short dramas and video production** · An agent creates storyboards with an image model and renders shots with a video model. If it spots a red scarf turning blue in shot 8, it can use CAM to retrieve the character sheet and the last frame of shot 7 together, check continuity and regenerate just shot 8.
2. **Computer use with continuous screenshots** · When a checkout test fails after dozens of steps, Codex can fetch the original screens from before and after the failure in one call. If CAM shortened a test log, Codex can [look up the exact lines](INSTALL.md#long-screenshot-sessions) without rerunning the test.
3. **Video and audio review** · After [Gemini in Antigravity App](INSTALL.md#google-antigravity-app) reads a local MP4 or MP3 with `read_file`, CAM can skip sending it again while you edit captions. To check a line of dialogue or a visual detail, Gemini can reopen the file at its original path.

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
