# Install

**Before you install** · With Auto-select on, CAM can [continue a design review in a new chat](docs/projects.md#review) in the same client. [Visual handoff](#visual-handoff) between Codex and Claude Code or Gemini in Antigravity App can also send feedback and requested PNGs to another model provider. Both are on by default for eligible chats in the same physical project folder. This can affect confidentiality and model usage.

**Optional since CAM 0.22.0** · The [project library](#project-library) saves versions and shares files or review progress with approved identities on this machine. Sharing through the library requires separate approval. Custom Node.js agents can use the [SDK 0.3.0](sdk/README.md).

The easy way: paste this to your agent (Codex, Claude Desktop's Code tab, WorkBuddy, OpenCode, Gemini CLI, pi, DeepSeek Harness, Hermes Agent, Qwen Code, Cline, Kilo Code or goose; for Cherry Studio, see [Other agents](#other-agents)) and let it do the steps below for you.

```text
Install the Context Attachment Manager plugin for me, following https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md
```

## For AI assistants

Install for the agent the user is talking to you in, and only that one. Which agent that is does not depend on the model you are: a DeepSeek model running in WorkBuddy installs for WorkBuddy.

If the user names **Google Antigravity App**, go straight to [its setup instructions](#google-antigravity-app). It uses a dedicated launch command. Skip shell detection and give the user the printed commands to start CAM and the app.

1. **Find the agent.** Use [the local check](#find-the-agent) below. Only print the platform name. Never dump the environment, print variable values or ask the user to share them. They can include credentials and session IDs.
   - For `codex`, follow [Codex](#codex). For `claude`, follow [Claude Desktop](#claude-desktop). For any other match, follow [Other agents](#other-agents).
   - If there is no output, multiple agents match or detection fails, ask the user which agent they are using before installing. CodeBuddy alone does not identify WorkBuddy. The standalone CodeBuddy CLI has no adapter.
2. **Follow that section only**, and run the commands yourself. Do not edit the agent's settings by hand: the commands back them up and record what they wrote, so they can be undone.
3. **When you are done**, tell the user the one step left for them: restart the agent (in Claude Desktop, start a new session in the Code tab). For Codex and Claude Desktop, also tell them how to open the panel (see [Open the panel](#open-the-panel)); the other agents have no panel, and there is nothing to open.

### Find the agent

If you already have a trusted CAM checkout, run the filtered `cam detect` command from its root. The full response can include local settings in `next`.

**Windows PowerShell**

```powershell
(.\cam.cmd detect | Out-String | ConvertFrom-Json).platform
```

**macOS and Linux**

```sh
sh ./cam detect | sed -n 's/^  "platform": "\([a-z-]*\)",$/\1/p'
```

If you do not have the source or a compatible Node runtime yet, use the matching check below. It runs locally without installing anything.

**Windows PowerShell**

```powershell
& {
    $agents = @(
        if ($env:CODEX_THREAD_ID) { 'codex' }
        if ($env:CLAUDECODE -eq '1') { 'claude' }
        if ($env:CODEBUDDY -eq '1') {
            if ((Test-Path Env:WORKBUDDY_*) -or $env:CODEBUDDY_CONFIG_DIR -match 'workbuddy' -or
                $env:CODEBUDDY_NODE_BIN -match 'workbuddy' -or $env:ACC_PRODUCT_CONFIG_PATH -match 'workbuddy') {
                'workbuddy'
            } else { 'codebuddy' }
        }
        if ($env:OPENCODE -eq '1') { 'opencode' }
        if ($env:GEMINI_CLI -eq '1') { 'gemini-cli' }
        if ($env:PI_SESSION_ID -or $env:PI_PROVIDER) { 'pi' }
        if ($env:DSH_SHELL -eq '1') { 'dsh' }
        if ($env:HERMES_SESSION_ID -or $env:HERMES_SESSION_KEY -or $env:HERMES_INTERACTIVE -eq '1') { 'hermes' }
        if ($env:QWEN_CODE -eq '1') { 'qwen-code' }
        if ($env:CLINE_ACTIVE -ceq 'true') { 'cline' }
        if ($env:KILO -eq '1') { 'kilo-code' }
        if ($env:GOOSE_TERMINAL -eq '1') { 'goose' }
    )
    if ($agents.Count -eq 1 -and $agents[0] -ne 'codebuddy') { $agents[0] }
}
```

**macOS and Linux**

```sh
awk '
function add(id) { count++; agent = id }
BEGIN {
    if (length(ENVIRON["CODEX_THREAD_ID"])) add("codex")
    if (ENVIRON["CLAUDECODE"] == "1") add("claude")
    if (ENVIRON["CODEBUDDY"] == "1") {
        for (key in ENVIRON) if (key ~ /^WORKBUDDY_/) wb = 1
        paths = ENVIRON["CODEBUDDY_CONFIG_DIR"] " " ENVIRON["CODEBUDDY_NODE_BIN"] " " ENVIRON["ACC_PRODUCT_CONFIG_PATH"]
        add(wb || tolower(paths) ~ /workbuddy/ ? "workbuddy" : "codebuddy")
    }
    if (ENVIRON["OPENCODE"] == "1") add("opencode")
    if (ENVIRON["GEMINI_CLI"] == "1") add("gemini-cli")
    if (length(ENVIRON["PI_SESSION_ID"]) || length(ENVIRON["PI_PROVIDER"])) add("pi")
    if (ENVIRON["DSH_SHELL"] == "1") add("dsh")
    if (length(ENVIRON["HERMES_SESSION_ID"]) || length(ENVIRON["HERMES_SESSION_KEY"]) || ENVIRON["HERMES_INTERACTIVE"] == "1") add("hermes")
    if (ENVIRON["QWEN_CODE"] == "1") add("qwen-code")
    if (ENVIRON["CLINE_ACTIVE"] == "true") add("cline")
    if (ENVIRON["KILO"] == "1") add("kilo-code")
    if (ENVIRON["GOOSE_TERMINAL"] == "1") add("goose")
    if (count == 1 && agent != "codebuddy") print agent
}'
```

## Codex

### One command

Windows (PowerShell):

```powershell
irm https://github.com/chipfighter/context-attachment-manager/releases/latest/download/install.ps1 | iex
```

macOS and Linux:

```bash
curl -fsSL https://github.com/chipfighter/context-attachment-manager/releases/latest/download/install.sh | sh
```

The command installs the plugin with Codex's own command line and points Codex at the plugin's local engine. Restart Codex afterwards. Run it again later to upgrade.

The GitHub release installers target the release commit. For this version, [v0.24.0](https://github.com/chipfighter/context-attachment-manager/releases/tag/v0.24.0) also provides **Source code (zip)** for the terminal commands below. Extracting the source alone leaves your installation unchanged.

What it changes in Codex:

- Adds a marked proxy block to `~/.codex/config.toml`, after backing the file up.
- If a proxy is set in your environment variables, adds a marked `NO_PROXY` block with local addresses only to `~/.codex/.env`.
- If you use a custom `openai_base_url` or provider `base_url`, keeps the original endpoint beside a marked local route. Disabling restores it without replacing changes you made later.
- Leaves the provider's model, authentication and other settings in place.

### Recover from a duplicate proxy setting

If Codex reports a duplicate `openai_base_url` or `respect_system_proxy` in CAM's marked blocks, its command line may also refuse to start. Updating through Codex then fails before the plugin can run.

1. Finish active tasks and fully quit Codex and any other apps running CAM. Keep a copy of your `config.toml`.
2. Download and extract the [latest release's source code](https://github.com/chipfighter/context-attachment-manager/releases/latest). Use version 0.17.2 or newer.
3. In the extracted folder, run `.\cam.cmd uninstall` in Windows PowerShell or `sh ./cam uninstall` on macOS or Linux. This removes CAM's marked settings before calling the Codex command line to uninstall the plugin. It keeps your selections and restores custom provider addresses.
4. Run the [Codex install command](#one-command) again. Update any [separate Antigravity installation](#google-antigravity-app) before reopening the apps.

If the duplicate is outside CAM's marked blocks, check that setting separately. Avoid replacing your entire configuration with an old backup, which could discard later edits.

### Without a terminal

1. On Codex's **Plugins** page, click **Add a marketplace**, enter `chipfighter/context-attachment-manager` as the **Source**, leave the rest empty, and click **Add marketplace**.
2. Install **Context Attachment Manager** from the list.
3. Open the panel (see below). It says the plugin is not enabled yet: click **Enable plugin**, then restart Codex.

### Install from local source

Use this option to run a trusted local copy in Codex. Finish active work and quit clients sharing the engine. With Node.js 24+ and the Codex CLI available, run the following from the CAM source root.

```sh
node ./plugin/src/cam.ts install
node ./plugin/src/cam.ts status
```

This changes the current Codex profile, plugin cache and proxy settings. Check that the plugin is enabled and cached and that the running engine reports `sameAsInstalled: true`. Restart Codex to load the tools.

- **Git checkout or worktree.** CAM copies the marketplace manifest and the current `plugin/` tree, including local edits, into `codex-marketplaces` in the [CAM data directory](#your-data). Codex registers that snapshot. Keep it in place. Switching branches or editing the checkout leaves the registered copy unchanged. Rerun the install command from the same checkout to refresh it.
- **Extracted source without `.git`.** Codex registers the extracted folder itself. Keep it in place. This command can replace an existing CAM marketplace registration.

A Git install refuses a different registered marketplace source or a newer cached version. For an isolated installation test, use a disposable `CODEX_HOME` and a separate `CAM_DATA_DIR`. Set `CAM_ENGINE_PORT` to the first of two consecutive free ports. Use this environment for both commands and the test client. To check the feature without installing a plugin, try the [offline library demo](docs/projects.md#demo) or the [isolated tests](spike/README.md).

## Claude Desktop

When upgrading, fully quit Claude Desktop and restart any Claude Code CLI sessions after updating CAM. This loads the matching plugin hooks and image service. CAM verifies each image request against the current session, including after `/clear`, resume and fork. If CAM cannot verify a request, it declines the fetch. Retry it in the current session.

Claude Desktop installs plugins only from marketplaces you have added, and adding one from GitHub takes the `claude` command, Claude Code's command line ([setup guide](https://code.claude.com/docs/en/setup)). Without Codex installed, the plugin also needs [Node 24 or later](https://nodejs.org).

```bash
claude plugin marketplace add chipfighter/context-attachment-manager
```

```bash
claude plugin install codex-attachment-manager@codex-attachment-manager
```

Instead of the second command, you can also install it in the Code tab: click **+** next to the prompt box, choose **Plugins**, then **Add plugin**, pick **Context Attachment Manager**, and install it for your user account. The install ID keeps the project's old name.

Then start a new session in the Code tab. There is nothing to set up: the plugin doesn't edit any settings, and only points that session's own Claude Code process at the engine while it runs.

## Other agents

For **Google Antigravity App**, follow the [Google sign-in instructions](#google-antigravity-app) below.

WorkBuddy, Gemini CLI, DeepSeek Harness, Hermes Agent, OpenCode, pi, Qwen Code, Cline, Kilo Code, goose and Cherry Studio get auto-select without a panel: earlier turns' images go out as short placeholders, and the model pulls back the one it needs by its id. WorkBuddy, Gemini CLI (API-key auth), DeepSeek Harness and Hermes Agent have been tested live; the rest were written from code and docs and are not tested live yet. Please [open an issue](https://github.com/chipfighter/context-attachment-manager/issues) if one does not work for you.

Most of them need [Node.js 24 or later](https://nodejs.org) (`node --version`) and the plugin's code in a folder where it can stay (the agent runs it from there). Hermes Agent uses its own Python runtime and needs no Node.js proxy:

```bash
git clone --depth 1 https://github.com/chipfighter/context-attachment-manager.git "$HOME/context-attachment-manager"
```

If you still need to identify the agent, use [the filtered check](#find-the-agent) from the cloned folder. For WorkBuddy, OpenCode, Gemini CLI, pi, Qwen Code, Cline, Kilo Code and goose, replace `<agent>` with the confirmed platform name and run the following command. For Cherry Studio, DeepSeek Harness (`dsh`) and Hermes Agent (`hermes`), use their individual instructions below.

```bash
node "$HOME/context-attachment-manager/plugin/src/cam.ts" connect <agent> --apply
```

Restart the agent after setup.

- **WorkBuddy**: `cam connect workbuddy --apply` sets `CODEBUDDY_BASE_URL` under `env` in `~/.workbuddy/settings.json` and adds the plugin's MCP server (with `"alwaysLoad": true` so `cam_view_image` is exposed from turn 1 rather than deferred behind ToolSearch) to `~/.workbuddy/.mcp.json`. A relay address set there before stays the destination.
- **OpenCode**: `cam connect opencode --apply` sets `options.baseURL` of the provider your `model` uses (or `--provider <id>`) in `~/.config/opencode/opencode.json`, and adds the MCP server under `mcp`. A config file with comments is not changed; the command says so, and `cam connect opencode` without `--apply` prints the steps instead.
- **Gemini CLI**: `cam connect gemini-cli --apply` sets `GOOGLE_GEMINI_BASE_URL` (API key sign-in) or `CODE_ASSIST_ENDPOINT` (Google sign-in) in `~/.gemini/.env`, and adds the MCP server to `~/.gemini/settings.json`. A `.env` in your project folder that sets the same variable wins over it. Vertex AI is not supported.
- **pi**: `cam connect pi --apply` sets `baseUrl` of the provider pi uses now (or `--provider <name>`) in `~/.pi/agent/models.json`, and lists the plugin's pi extension under `extensions` in `~/.pi/agent/settings.json`. The extension adds the MCP server.
- **Qwen Code**: `cam connect qwen-code --apply` sets `baseUrl` of the model you use under `modelProviders` in `~/.qwen/settings.json` (or `OPENAI_BASE_URL` / `ANTHROPIC_BASE_URL` in `~/.qwen/.env`), and adds the MCP server there. Qwen OAuth is not supported.
- **Cline**: `cam connect cline --apply` sets `settings.baseUrl` of the provider you use (or `--provider <id>`) in `~/.cline/data/settings/providers.json`, and adds the MCP server to `cline_mcp_settings.json` beside it. Cline's own account provider is not supported. Reload the VS Code window afterwards.
- **Kilo Code**: `cam connect kilo-code --apply` sets `options.baseURL` of the provider your `model` uses (or `--provider <id>`) in `~/.config/kilo/kilo.json`, and adds the MCP server under `mcp`. Kilo's own gateway account is not supported.
- **goose**: `cam connect goose` prints what to put in goose's `config.yaml` (the provider's `<PROVIDER>_HOST` and an extension); this command does not write YAML.
- **Cherry Studio**: it runs no commands of its own, so run `cam connect cherry-studio --base-url <API host>` yourself, with the API host your provider shows in Cherry Studio's settings, and put the printed address in that field; add the printed MCP server under Settings > MCP Servers.
- **DeepSeek Harness**: `dsh plugin --profile <profile> add "<folder>/plugin/src/adapters/dsh"` installs the plugin as a dsh bundle. It turns dsh's own image offload off and does what it did, and also offloads earlier turns' images when a new turn starts. The model reads an offloaded image back from the path its placeholder names.
- **Hermes Agent**: copy (or symlink) `<folder>/plugin/src/adapters/hermes` to `~/.hermes/plugins/context-attachment-manager` (or `$HERMES_HOME/plugins/context-attachment-manager` if `HERMES_HOME` is set), then run `hermes plugins enable context-attachment-manager`. It runs inside Hermes's own Python process across all supported providers (OpenAI Chat, OpenAI Responses / Codex, Anthropic Messages) with zero extra subprocess memory.

Each `cam connect --apply` records the settings it changed and what they held before (in the data folder, see [Your data](#your-data)); it never copies the files, which may hold API keys. It keeps the address the agent used before as the destination: requests go there through the engine. Run it again after an update; it keeps what it found the first time.

### Google Antigravity App

CAM supports automatic image selection and on-demand MP4 and MP3 reads in **Google Antigravity App** on Windows, macOS and Linux. Sign in with your existing Google account. No API key is required. These steps are for the desktop agent. Antigravity IDE has a different setup.

1. Install [Node.js 24 or later](https://nodejs.org/). Download the [latest CAM release](https://github.com/chipfighter/context-attachment-manager/releases/latest) using **Source code (zip)**. Extract it to a folder you can keep. If you already have a checkout of the current release, use that folder.
2. Open PowerShell on Windows or a terminal on macOS or Linux in the extracted folder, where you can see `plugin` and `INSTALL.md`. Run the command below. For [visual handoff with Codex](#visual-handoff) use the same CAM release, CAM data directory and engine port for both. To keep the App separate, use the separate-engine commands further down.

```sh
node ./plugin/src/cam.ts connect antigravity --apply
```

3. If setup prints a `launch antigravity` command, run it on **Windows** to start CAM in the background and open the app. You can close PowerShell afterwards. To opt into a shortcut, pass `--launcher-dir <folder>` during setup. For a custom installation, set `CAM_ANTIGRAVITY_EXE` to the desktop app executable before setup. On **macOS**, open **Antigravity (CAM)** in Applications or use the printed command. Pass `--no-launcher` during setup to use only the command. If Antigravity is already running in direct mode, CAM asks before restarting it.
4. On **Linux**, with CAM **v0.15.0–v0.15.1**, or if you prefer two separate terminals, quit Antigravity completely, run the printed engine command in one terminal and leave it open, then run the printed app command in a second terminal. Sign in with Google as usual. Approve `cam_view_image` if prompted.
5. Start a new chat, work with a few images, then ask the agent to retrieve an earlier image by ID. The agent can use `cam_view_image` to fetch it. CAM leaves images in place when the tool is unavailable.

Opening the original Antigravity app directly continues to use its usual Google endpoint. Running `disconnect antigravity` removes the native **Antigravity (CAM)** launcher and restores your MCP configuration.

**Running CAM alongside another installation**

In step 2, use the commands for your operating system below to keep the engines separate. Visual handoff stays off between separate engines. Choose another port if either 59546 or 59547 is in use.

Windows PowerShell

```powershell
$env:CAM_DATA_DIR = Join-Path $env:LOCALAPPDATA 'CAM-Antigravity'
node ./plugin/src/cam.ts connect antigravity --apply --port 59546
```

macOS Terminal

```sh
CAM_DATA_DIR="$HOME/Library/Application Support/CAM-Antigravity" node ./plugin/src/cam.ts connect antigravity --apply --port 59546
```

Linux terminal

```sh
CAM_DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/CAM-Antigravity" node ./plugin/src/cam.ts connect antigravity --apply --port 59546
```

**What changes**

CAM adds its tool to `~/.gemini/config/mcp_config.json` (or `$GEMINI_HOME/config/mcp_config.json`). The launch command sets `CLOUD_CODE_URL` for this session. The local engine forwards requests to Google's Code Assist host. When Antigravity writes a fetched image to disk, CAM can restore the requested images from its session index.

**MP4 and MP3.** Ask Gemini to read a local video or audio file with `read_file`. CAM keeps the files in full while Gemini works, even when it calls other tools. After Gemini answers and you send a follow-up, CAM replaces eligible media in the outgoing history with a reminder to read the original path again. A text follow-up can then skip the upload. Checking what happened in the last frame can bring back just the video.

Keep the files in place. The app handles each new read. CAM can detect a missing or changed file only after a new read and can preserve the old bytes only if the app still includes them in its history. Separate files let Gemini reopen earlier edits. Direct audio and video uploads, partial reads, signed results and mixed image and audio or video results stay intact. Re-reading a file takes an extra tool call and can increase uncached input. See the [24-edit offline replay](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/retrieval/antigravity-a1_CN.md) (Chinese).

Antigravity sends its history to CAM before CAM can reduce it. CAM processes large Gemini requests in chunks. The default budget is **256 MiB** after decompression, including Base64 and other request content. Verified old images can qualify for [extra space](#long-screenshot-sessions). If you see HTTP 413, try fewer clips in a new chat or check the request size limit.

The image selection test used real Google sign-in and model discovery with locally simulated model replies. The first turn included 28 distinct synthetic PNGs. CAM omitted all 28 on the next turn, retrieved images 1, 14 and 28 byte for byte when requested, and omitted all copies on the third turn. This test did not measure Google's model latency or quota use.

To undo the setup, quit Antigravity and run the printed disconnect commands in a fresh terminal. They use the same data directory as setup. Open Antigravity normally. You can stop the separate engine with Ctrl+C.

## Custom endpoints

Configure your gateway in the client first, as you would without this plugin. It must support image inputs, tool calls and the client's native API: Responses for Codex, or Anthropic Messages for Claude Code. The plugin manages images and forwards requests to that same endpoint; it does not convert between API formats. Claude support applies to the desktop app's **Code** tab.

- **Codex:** supports single-line `openai_base_url` and `model_providers.<name>.base_url` settings in your user `config.toml`, including normal provider tables and dotted keys. Unsupported endpoint syntax stops setup without changing the configuration. External profile files and environment overrides are not automatically rewritten. When a switching tool such as cc-switch writes another provider's address, the engine notices within a moment and points Codex at it through the engine again, so you can keep switching models; restart Codex as the switching tool asks. If Codex was closed during the switch, the first start after it connects directly, and the next one goes through the engine again. Disable the plugin in the panel to stop this.
- **Claude Code:** uses the process's original `ANTHROPIC_BASE_URL`, or Anthropic's official endpoint when absent. Start a new Code session after changing the endpoint. Bedrock, Vertex and Foundry keep their own transport and are not managed.

The engine listens only on loopback: port 17891 serves the panel and existing official connections; port 17892 serves registered provider routes. Both belong to the same engine process. With a custom engine port, provider routes use the next port. Keep both ports available. An older plugin copy cannot serve the registered routes; update both platform plugins for normal operation.


### Troubleshooting

If a custom endpoint does not work with the plugin, collect the details below before opening an issue:

1. **Identify the setup.** Include the Context Attachment Manager version and the installed plugin version for the affected platform, the client version, your OS and version, and whether this is the Codex desktop app or a local Code session in Claude Desktop.
2. **Test the endpoint in the client first.** Configure and verify the gateway in Codex or Claude Code without relying on the plugin. The endpoint must accept the client's native API format: **Responses** for Codex or **Anthropic Messages** for Claude Code. It must also support image inputs and tool calls. The plugin forwards requests; it does not translate API formats.
3. **Check both local engine ports.** The engine uses loopback port `17891` for the panel and existing official connections, and port `17892` for registered provider routes. Both ports must be available to the local engine. If you configured a custom engine port, the provider-routes port is the next port number. See [Custom endpoints](#custom-endpoints) for the routing details.
4. **Apply endpoint changes in a fresh client session.** In Codex, after a tool such as cc-switch changes provider addresses, the plugin routes Codex through the engine again by itself; restart Codex as that tool asks. If it does not (the plugin was disabled, or the address keeps changing back), enable the plugin again or rerun the install command, then restart Codex. In Claude Desktop, start a new session in the Code tab after changing the endpoint. If you updated the plugin, follow [Update](#update) and make sure both platform plugin copies are current.

When reporting a failure, include the steps that reproduce it, the expected and actual result, the endpoint provider and non-secret endpoint shape (for example, whether it is a hosted gateway or a local URL, without private path or token details), the client and plugin versions, OS version, relevant error text, and whether the endpoint works directly in the client. Do not include API keys, authorization headers, private endpoint tokens, or conversation content. Remove them from logs and screenshots before attaching anything.

## Long screenshot sessions

Codex sends its history to the local engine before CAM can apply your selection. For large Codex requests, CAM reads inline images one at a time and checks their contents against the local history. It can discard matching screenshots from memory and read back the ones you chose to send. It leaves the original history untouched.

For Gemini in Antigravity, CAM reads large inline images, videos and audio in chunks. It holds the original media in memory until it knows which files to send. This lets it keep earlier versions if a later read fails or returns different content. CAM uses its existing image cache for image retrieval. It does not save conversations or audio and video files to disk for this processing.

The default decoded request budget is **256 MiB for Codex and for Gemini in Antigravity**. Other agents and the JSON left after separating large inline media in Antigravity have a **128 MiB** default limit.

Claude Code and clients using the shared HTTP adapters can carry up to **16 MiB** of additional verified image history with the default settings. CAM checks that the original can be retrieved in that session and that the outgoing request actually omits enough image data. New uploads do not earn this extra space. The final request must still fit the usual budget. An explicit `CAM_MAX_BODY_MIB` disables the extra allowance.

With the environment variable below unset, a Codex main task using automatic selection over HTTP can carry additional history. CAM allows up to 512 MiB after decompression only when enough complete inline images match the local history and CAM actually removes them. The remaining input and the rewritten request must each fit 256 MiB. The same check applies to full managed WebSocket replays, with a 32 MiB ordinary allowance and a 64 MiB absolute input limit. Outgoing WebSocket requests still have a 32 MiB ceiling. New images, pinned images and images restored after compaction do not earn extra space. The first part of a stream must fit before CAM can verify any history. A local HTTP 413 means CAM could not fit the request and sent nothing to the provider. A local HTTP 400 means CAM could not safely process the stream.

To set an absolute limit, set `CAM_MAX_BODY_MIB` to a whole number from `1` to `512` in the environment that starts the engine. For example, `CAM_MAX_BODY_MIB=256` caps the entire decoded request at 256 MiB, including all old images. Any nonblank setting disables the extra history allowance. Invalid values use the ordinary size limits. Quit all clients sharing that engine and relaunch them with the setting. The setting applies to all managed requests in that engine. Raising it can increase memory use, especially for new or pinned images and simultaneous requests. Your provider may have a lower limit.

For automatic selection on a main Codex task, CAM targets **32 MiB** for a full replay after rewriting. If you know a smaller decoded request limit, set `CAM_CODEX_REPLAY_MIB` in the engine environment. It accepts whole numbers from `1` to `512`. HTTP treats the target as a best effort. When required content prevents reaching the target and the request needs more verified omissions, CAM can try the selection again locally under the HTTP limit. All image checks and hard limits still apply.

If a local Codex worker cannot start, CAM uses another available worker. If no worker can start and the upload is untouched, the engine can process it directly with the same selection and size checks. If a worker stops during processing, CAM can repeat the local work once while it still has every byte read so far. It keeps up to 8 MiB per upload and 16 MiB in total for this purpose.

CAM retries a transient local read failure once. A local `503 cam_worker_unavailable` or `503 cam_selection_unavailable` means CAM could not recover the complete request or verify the attachment selection. Nothing reached the provider. The client can retry in the same chat. If an upstream response breaks off midstream, CAM leaves resubmission to the client to avoid duplicating work.

When possible, CAM keeps the latest five groups of tool screenshots. If those cannot fit, it keeps the latest complete group and chooses among the others. Pins and originals the agent has just requested remain available. CAM remembers confirmed omissions across reconnects. The agent can request an original again by ID.

If a full replay still exceeds the target, CAM can replace older, verified command or test logs with numbered excerpts when the Codex task has access to `cam_read_log`. Ask for the relevant test or measurement in your own words. Codex can retrieve a line range or search for literal text in that task. A successful search with no match returns `matched=false`. For a long line, the first page includes the match. The latest result stays intact. Logs do not raise the input limits.

If space is still tight, CAM may fold older copies of images retrieved earlier in the turn. It keeps consecutive batches together and checks access to each original and the retrieval tool on every full replay. Pinned images and recent comparisons stay visible.

For Codex local images, a single `cam_view_image` reply must fit a 16 MiB JSON-RPC line. If a request is too large, the reply contains a plan with no images. In Code Mode, follow the returned groups in order and forward both text and images. Skip and report any single item marked `tooLarge`. Splitting a reply does not shrink later requests that still contain the complete comparison.

If the provider returns HTTP 413, CAM can use the rejected size to shrink a client retry within the next minute in the same turn. Even when required content alone exceeds the replay target, CAM can still remove older, retrievable material on a retry at the same point. The HTTP size limit still applies. CAM does not issue retries itself. A request can still fail if the required images and tool output alone exceed the limit, or if the client cannot send the request to CAM.

When a new turn starts, Auto-select replaces eligible earlier screenshots with placeholders. Pin a screenshot to keep sending it or ask the agent to retrieve the original by ID. The size of later logs and the provider's cache counts do not extend screenshot retention. CAM only shortens logs to fit a request or to apply an already confirmed omission. Short, verified text-only conversations can continue on the same WebSocket across turns.

The shared HTTP adapters and the Node.js SDK also recognize complete groups of screenshot calls in a single long turn. With 15 eligible screenshots, CAM can replace the oldest 10 with references and keep the most recent 5. Parallel results stay together. An ambiguous action, an incompatible image reader or an unavailable original can prevent the change. Hermes uses its own in-process implementation. DeepSeek Harness uses its native offload events.

For your own agent, [download SDK 0.3.0](https://github.com/chipfighter/context-attachment-manager/releases/download/sdk-v0.3.0/context-attachment-manager-sdk-0.3.0.tgz) separately. Keep the original history and send only `prepared.body` to the model. Image IDs live in memory for the current SDK session. [Chat Completions](sdk/README.md#protocols) requires a compatible gateway that can return images in tool results.

In Claude Code, a screenshot placeholder includes the turn number from the start. Each completed batch keeps its explanatory note in place when later batches arrive or a new turn begins.

Claude Code can use cache counts from completed responses to prioritize competing cache markers. This also works on the registered official endpoint for verified signed-in primary sessions. Other providers, account changes, incomplete responses and signature recovery cannot train that session's policy. This adjustment does not affect image selection.

For supported HTTP responses the local proxy log can contain `platform-usage` token counters. A missing cache counter means the amount is unknown. Replacing an image for the first time changes the prefix at that position. No cache hit or cost reduction is guaranteed.

## Open the panel

- **Codex**: open a task, click **Toggle side panel** at the top right, open a new tab with **+**, and choose **Context Assets** under **Plugins and MCPs**. If it isn't there, restart Codex once.
- **Claude Desktop**: once a session in the Code tab has images, the panel opens by itself in the built-in browser, next to the conversation. Type `/cam` and send it to open it any time. If `/cam` is your first message in a new session, the prompt box may say the command doesn't exist: send it anyway.

## Usage statistics

Open **Stats** at the top of the Codex or Claude Code panel. On narrow screens, select the bar chart icon. Choose 7 or 30 days and select a bar for a daily count. Close the view to return to your images.

From a CAM source checkout, use the following commands. In Windows PowerShell replace `./cam` with `.\cam.cmd`.

```sh
./cam stats
./cam stats --days 7 --json
./cam doctor
```

`stats` accepts 1 to 30 local calendar days, including today. It reads the same counters as the panel. The default is 30 days. `--json` includes daily values and totals. A partial result means some counters could not be recorded or read.

- **Images processed and omitted** count occurrences in measured requests. An old image omitted on five requests counts five times. An image already absent from a WebSocket update adds nothing.
- **Net request body reduction** compares decoded request bytes before and after CAM, including the cost of inserted text and originals. The CLI reports growth as a negative reduction. This measures body size only. Network traffic, token usage and bills can differ.
- **Originals fetched** counts images returned by the image tool, including individual results in a batch. The subset after compaction counts images marked as dropped from context in Codex or Claude Code. Panel previews, missing images and PDF page markers do not count.
- **Originals sent across agents** counts images included in delivered handoff requests. A text briefing adds no images. This counts transmissions, so repeated deliveries can count again.

Tracking starts with v0.19.0. Each CAM data directory has its own totals across sessions. The engine measures completed HTTP transfers with a successful status and completed managed WebSocket responses. A completed transfer does not confirm the model used the image. The standalone SDK and native DeepSeek Harness and Hermes plugins do not feed this view.

Stats are local and best effort. Only dates and counters are kept under `state/usage` in the [data directory](#your-data). Old days are removed on subsequent writes. CAM does not reconstruct usage from earlier chats. To clear the counters, quit clients using CAM, let the engine stop and remove only that subdirectory.

`doctor` checks the local engine and Codex connection settings and suggests recovery steps. It does not change settings or contact your model provider. With a custom engine port, use `./cam doctor --port 17891` with your own port number.

### Replaying generated images in Codex

If you generate many drafts in one turn, you can set `CAM_GENERATED_BUDGET_MB=6` in the environment that starts CAM. Fully quit all clients sharing the engine and reopen them. The option is off by default. Use a positive decimal number in MB of inline Base64 data, or set it to `0` to turn it off.

On the official Codex service, a main task with Auto-select can replace older saved drafts with image IDs when it replays the full, uncompacted history. CAM verifies the generation, the reader and the originals. Pin an earlier design to keep sending it. The two most recent eligible groups stay inline. Parallel results stay together.

When the budget is exceeded, CAM aims to reduce eligible drafts to two thirds of the budget in one batch. It waits for at least two more eligible groups before another batch. The result can exceed the target. This setting does not cap uploads, force a reconnect, change saved files or guarantee cache hits.

### If the Codex engine stops

The plugin service checks the local engine every three seconds. A registered Codex engine with an active CAM route also starts one independent local guard. The guard watches the engine process and can restore the same listener after a crash, even if the plugin service has exited. It checks that the installation, build and route still match. Repeated failures slow further attempts. Normal shutdown and upgrades retire the guard.

Run `./cam status` to check the running engine. When `engine.crashGuard` is `true`, the independent guard is ready. It can show `false` during startup or while the route is disabled. Older engines may not report this field.

An open connection ends with the process. Codex decides whether to retry that step. CAM accepts those retries and new requests on the same address without restarting Codex. It does not resubmit conversation data, change your provider or switch Codex to a direct connection after a crash. If the client has exhausted its retries, check what completed before continuing in the same chat.

When Codex switches from a managed WebSocket to a full HTTP request, CAM tries to preserve the earlier screenshot groups and instructions. Compaction, new permissions, selection changes and size limits can still change the prefix. Cache reuse depends on the provider. For supported responses, local diagnostic logs include `codex-usage` counters. Missing counters give no information about a cache hit or miss.

### If a Codex chat repeatedly gets a local 502

When Codex uses ChatGPT, an HTTP/2 protocol reset before response headers prompts CAM to try a fresh connection on the next request in that chat. If the new connection also resets, CAM temporarily uses separate HTTP/1.1 connections and tests HTTP/2 again after a cooldown. Automatic attachment processing stays on during this switch. CAM does not resubmit requests that may already have reached the service.

Three consecutive failures of other kinds before response headers within five minutes put that managed chat on a separate connection for two minutes. A cancellation does not count and any HTTP response breaks the streak. The very first request on the new connection keeps the usual attachment selection, retrieval instructions and manual exclusions. If a managed WebSocket fails to connect or closes before any response byte or task frame, CAM asks Codex to use HTTP.

This requires a running engine and a working network. To connect directly if errors persist, disable CAM in the panel and restart Codex.

## Update

From version 0.13 on, the plugin keeps itself up to date in Codex and Claude Code when it was installed from GitHub (the one command, the Plugins page, or the `claude plugin` commands above). About once a day it asks GitHub for the latest release and, when it is new, installs it in the background with the agent's own command line. Codex uses it after it restarts; in Claude Desktop, new sessions use it. Running tasks and sessions are not interrupted. The check carries nothing about you. An install from a local folder is not updated this way.

To turn this off, open the panel, click the request card at the bottom to show its details, and click **Turn off updates**. Setting the environment variable `CAM_AUTO_UPDATE=0` also turns it off.

To update by hand, or from a version before 0.13:

- **Codex**: run the one command again, then restart Codex.
- **Claude Desktop**: run `claude plugin marketplace update codex-attachment-manager`, then `claude plugin update codex-attachment-manager@codex-attachment-manager`. New sessions use the new version.
- **Google Antigravity App**: quit the app, stop its separate engine if you started one, and repeat the [setup](#google-antigravity-app) from the new release folder with the same data directory and port. Keep the new folder in place.

**Missing tools or panel after an update?** A running Codex MCP process can reconnect when the engine restarts. If the old plugin cache disappears, tools already loaded may still work while the panel or project tools fail to load. Finish active work, fully quit Codex and reopen it to start a fresh plugin process. If the problem persists, check `cam status` from the matching source version and repeat the installation from the original source. For a [local Git snapshot](#install-from-local-source), rerun `cam install` in that checkout.

## Uninstall

### Codex

Disable first, then remove: click **Disable plugin** in the panel, remove the plugin on the **Plugins** page, and restart Codex.

Or run the uninstall command. It restores the direct connection and removes the plugin, and it works even when the plugin files are gone:

Windows (PowerShell):

```powershell
irm https://github.com/chipfighter/context-attachment-manager/releases/latest/download/uninstall.ps1 | iex
```

macOS and Linux:

```bash
curl -fsSL https://github.com/chipfighter/context-attachment-manager/releases/latest/download/uninstall.sh | sh
```

**If Codex can't connect** and its errors mention `localhost:17891` (for example, the plugin was removed without disabling it first), run the uninstall command above and restart Codex.

**Custom providers** · If an older uninstall left a local CAM address in place, run the current uninstall command again. It can restore the original address from intact CAM markers without an installed plugin. It keeps addresses you changed later. If the markers are damaged, compare the affected settings with your local backup before editing. Avoid sharing config files, which can contain credentials.

### Claude Desktop

Uninstall it with **Manage plugins** under **+** → **Plugins** in the Code tab, or with `claude plugin uninstall codex-attachment-manager@codex-attachment-manager`. New sessions then connect directly; there is nothing to restore.

### Other agents

For **Google Antigravity App**, use the [printed disconnect commands](#google-antigravity-app) before deleting the folder.

For the other agents, undo the settings first, then restart the agent and delete the folder:

```bash
node "$HOME/context-attachment-manager/plugin/src/cam.ts" disconnect <agent>
```

`<agent>` is `workbuddy`, `opencode`, `gemini-cli`, `pi`, `qwen-code`, `cline` or `kilo-code`; for goose and Cherry Studio, put back the address you had by hand. It puts back what was there before, except settings you changed since. For DeepSeek Harness: `dsh plugin --profile <profile> remove dsh-context-attachment-manager`. For Hermes Agent: `hermes plugins disable context-attachment-manager` and remove `~/.hermes/plugins/context-attachment-manager` (or `$HERMES_HOME/plugins/context-attachment-manager`).

Remove the plugin only after this: an agent still pointed at the engine cannot connect once nothing starts it.

## Visual handoff

With this build installed in both clients, discuss a set of PNG mockups, choose a version, then open the same working directory in the other client. Ask “Which version did we approve for the review page?” to recall the decision. Ask “Check the four-digit code on the approved version” to let the agent fetch the original. The first client can be closed. No import, pairing or marking images is needed.

Use the same CAM engine, signed-in main conversations and Auto-select. CAM checks the physical working directory, local profiles and the current request. It skips ambiguous matches, gateways, API keys, forks, side chats and unsupported or compacted histories. A login refresh or profile change may invalidate an earlier match. Only a limited set of English and Chinese design requests is recognized.

Each handoff covers up to **20 PNGs in one set**. A verified larger replacement set blocks the older choice for that design. The [50-page test](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/retrieval/README.md) took place within a single Codex conversation.

- **Codex ↔ Gemini in Antigravity App** uses ChatGPT and a personal, unmanaged Google sign-in. Launch the App through CAM with a single project folder and use Gemini. After an engine restart, fully quit and reopen the App through CAM so the engine can verify the Google session. When starting in the App, name the page and list its project PNGs in order, one per line. CAM can follow the files the App actually reads. Incidental tool screenshots are excluded. [Windows tests with two live models](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/handoff/antigravity.md) used the App's built-in conversation API. Drag-and-drop in the desktop chat has not been verified.
- **Codex ↔ Claude Code** uses ChatGPT and Anthropic's official service. [Windows tests](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/handoff/integration.md) used a live Codex model and a local model simulator for Claude Code. For a direct exchange between Claude Code and Gemini, use the [project library](#project-library) with separate grants.

If the App already runs separately, quit it and run the previously printed `disconnect antigravity` command using that installation's data directory. Keep the old folder. From the same CAM release as Codex, run `node ./plugin/src/cam.ts connect antigravity --apply` using Codex's CAM environment. Follow the printed launch instructions. Previous image indexes are not imported.

**What crosses providers** · The receiving agent can get short descriptions, relevant words from your feedback and the originals it requests. These can include sensitive information. The receiving client may retain the conversation, tool references and the model’s answer. CAM adds the retrieved pixels to outgoing tool results without editing the receiving transcript. A retry may resend them within that turn. Disabling the feature cannot recall data already sent.

**For one project**, open a terminal in the exact project directory. Run the CAM launcher by its full path with `handoff off --project`, then `handoff status --project`. Check for `"scope": "project"` and `"enabled": false`. Local image selection still works. Subdirectories are separate projects. To allow future handoffs here, use `handoff on --project`.

**For all projects**, run `./cam handoff off` from the CAM checkout on macOS or Linux, or `.\cam.cmd handoff off` on Windows. Global off takes precedence. Both `cam handoff status` and the `handoffEnabled` field of `cam status` show the global setting, which can be on while a particular project is off. Use `cam handoff on` to restore global access. Turning off Auto-select in Codex or Claude Code also stops handoffs involving that client.

The `handoff off` command also stops [automatic review continuation](docs/projects.md#privacy) and clears the affected local references. Explicit project tools and SDK grants remain active until revoked.

## Project library

Use **Project → Manage project in browser** where available. Alternatively, open your own interactive terminal outside the agent, change to the **project folder** and run the following with Node.js 24+ and the absolute path to CAM 0.22.0 or later.

```sh
node "/path/to/CAM/plugin/src/cam.ts" project open
```

The URL gives owner access. Keep it out of chats, agent tools and screenshots. Use the same physical directory and CAM data directory across clients. **Restart the clients after first setup** to load project tools.

1. In a signed-in main chat on the official service, ask for `cam_project_list` and the approval fingerprint. In an SDK host, use `turn.list()`. The first request registers a pending identity.
2. Under **Access → Check requests**, verify each fingerprint, grant only the required permissions and check expiry. Approval carries across chats. For [manual imports](docs/projects.md#library), select recipients under **Edit sharing**. New manual imports start private.
3. To [share selections and feedback](docs/projects.md#share-review), each participant needs image **List**, **Read** and **Carry selections and feedback across chats**. Updating a review also requires **Allow changing decisions**. With image **Publish** as well, an eligible desktop chat can automatically save the uploaded PNG you explicitly choose and its feedback without an inbox. All clients with matching grants can receive it by default. Narrow recipients under **Edit sharing**.

The library can retain complete images, PDFs, logs, audio and video locally while allowing a client to request only a page, lines, frames or a short clip. For PDF pages put Poppler's `pdftoppm` on the executable search path. MP3 and MP4 need compatible FFmpeg and FFprobe builds. See [media dependencies and limits](docs/projects.md#library). The [Codex WAV](#project-wav-files) and [local MP4](#local-mp4-versions) controls below have separate permissions.

**Check what reached the model.** A local copy or a set of video frames alone cannot tell you whether the model received the soundtrack. In Codex Code Mode, forward the returned text, image and audio blocks in order to a model that accepts them. Claude Code saves WAV as a local attachment. Its reference contains no sound. In Antigravity, request one clip at a time and check for `audioDelivery: "attached"` in the outgoing request. The SDK host chooses which parts to forward.

### Stop sharing

Closing the panel or pressing Ctrl+C leaves grants in place.

- **One review** · Choose **Progress → Withdraw selection and feedback**. The automatic copy becomes owner-only. Existing manual sharing stays in place.
- **One identity** · Choose **Access → Revoke**. If a contributor loses a required permission or their grant expires, the reviews they helped write also stop being shared.
- **Entire library** · In the project folder, replace `project open` in the command above with `project off` to revoke all grants and clear auto-import settings. Check with `project status`.

[Saved versions and decisions](docs/projects.md#revoke) remain under `state/projects/v1`. These actions leave [visual handoff](#visual-handoff) and same-client reviews under their own settings. Nothing can recall material already sent.

## Your data

### Repeated tool calls

CAM checks for loops in verified Codex reads of images, conversation audio, log pages and authorized project media. For example, after three consecutive reads of the same clip, a fourth request can return a short status without attaching that clip again. A comparison in one result counts as one group. Two alternating groups can trigger this on the fifth request. Asking for a different range, a new version or the next page still works. If you need an explicit recheck, ask in a new message.

The check uses bounded records in the running process. It does not add a media archive, change access permissions or stop the host from making calls. If the client keeps retrying, stop that turn and continue with a new message. Claude Code and compatible Chat Completions clients can also omit excess copies of verified tool results when the same material is present in the request.

### Conversation audio

In a Codex main thread with Auto-select and the `cam_read_audio` tool available, CAM can replace previous inline audio with references once the conversation advances, even within a turn. After compaction, ask to hear a previous clip again. CAM reads the original from this thread's local history. No project grant is needed. WAV excerpts take both `startMs` and `endMs` (exclusive). A single playback can return up to 4 MiB. MP3 playback requires the whole clip to fit. Mixed video results stay together. If you installed the update while Codex was open, restart it to load the new tool. See the [replay checks](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/retrieval/native-audio_CN.md).

During consecutive replays, CAM can keep up to two earlier comparison groups alongside the latest one, using up to 8 MiB of additional audio when there is room. In Code Mode, inspect the result type before forwarding it. Send audio blocks with `audio(part)` and text, including duplicate statuses, with `text(part.text)`.

### Project WAV files

Project file access is opt-in. For signed-in `gpt-6.3-astra` main threads with Auto-select and Code Mode, CAM can offer `cam_listen` and send the requested audio to the official model. Granting access alone does not scan a directory, monitor writes or import old exports.

If Codex is already open when you first grant access, fully quit and reopen it, then resume your task. Codex 0.179.0 can cache an older tool list even in a new thread. Once loaded, ask the model to listen to each export before it overwrites the same WAV. Later you can ask for an earlier take and the current one together. Only versions captured on a managed listen can be recalled this way. Native audio calls can bypass CAM.

Check that the recording is attached. A playback reference alone carries no sound. A repeated request for the same comparison may return a short status. A new version or interval is checked separately. In a long turn, CAM normally keeps the two most recent groups when the eleventh arrives, along with still-valid comparisons. Older positions retain short references. Ask for a saved take again to hear it at a new position. Switching turns stops automatic replay. This reduces upload size but can increase uncached input tokens.

From a standalone terminal in the checkout, use `./cam media grant <thread-id>` or `.\cam.cmd media grant <thread-id>` on Windows. Choose a main Codex thread in the intended project and confirm the displayed directory. The grant covers that physical directory and its subdirectories for the same Codex profile, user and account. Other main threads in the same project can reuse the grant but cannot browse another thread's versions. Use `status`, `revoke` or `clear` in place of `grant` with the same thread ID. If the original project or thread is gone, `cam media revoke --all` and `cam media clear --all` affect **all local audio projects and accounts** and require confirmation.

Managed reads keep the entire authorized PCM16 WAV, including metadata, even for a short excerpt. The local database under `state/media/v1` contains project identity, filenames, versions, snapshots and short-lived playback references. It relies on local account permissions. Keep the data directory private. Limits are 64 MiB per file, 256 MiB of audio per thread and 1 GiB total, plus database and transaction overhead. When full, it refuses new captures. Revoke stops access but keeps local copies. Granting again starts a fresh history. Clear revokes access and removes saved copies without changing project files.

Windows requires a local fixed NTFS volume and permission to compile the file reader. CAM uses PowerShell 7 when installed in the system drive's `Program Files\PowerShell\7` directory. Otherwise it uses Windows PowerShell. Linux support is experimental. macOS project reads are disabled.

### Local MP4 versions

In a separate terminal, open the CAM checkout and run `.\cam.cmd video grant <thread-id>` on Windows or `./cam video grant <thread-id>` on Linux (experimental). Project video access is unavailable on macOS. Choose a signed-in main thread and check the project directory before confirming. Fully restart Codex the first time to refresh the panel tools. The project and its subdirectories need a separate video grant. An existing WAV grant does not enable video.

Open **Video** in the panel, enter a relative path such as `out/edit.mp4`, and choose **Save version** before overwriting an export. Save again after each edit you want to keep. Select **Compare** to seek two revisions to the same time. The timestamp on each image shows the actual displayed frame. Different edits may place the same event at different times. Local playback is available for supported clips up to 8 MiB when the host allows it. Larger clips can still be inspected by frame.

This requires local FFmpeg and FFprobe on the executable search path. The supported subset is self-contained MP4 with one H.264 or MPEG-4 video stream and up to four AAC or 16-bit ALAC audio tracks. Each source is limited to 64 MiB and ten minutes. CAM keeps the full original, including metadata, in `state/media/v1/video.sqlite` even when only a short interval was reviewed. Video limits are 256 MiB per thread and 1 GiB total, plus database overhead. The local storage and platform restrictions for [project WAV files](#project-wav-files) also apply to video. CAM does not watch project files. Only the capturing main thread can recall its versions.

Use `cam video status <thread-id>` to check access. Replace `status` with `revoke` to stop access while keeping the local copies, or `clear` to revoke and delete them. Reauthorizing starts a new history. Both destructive commands accept `--all` instead of a thread ID for all local video projects and accounts. Neither changes project files or WAV permissions. Panel playback and previews stay local. The model video path is disabled by default and has only been tested offline.

### Storage and privacy

Your selections and logs stay in the data folder: `%USERPROFILE%\.codex-attachment-manager` on Windows, `~/Library/Application Support/codex-attachment-manager` on macOS, `~/.local/share/codex-attachment-manager` on Linux. It holds selections, request statistics (sizes and counts, never content), logs (no conversation content or credentials) and the backup of `config.toml`. It can also hold saved files and the active marketplace for a local Git installation. Before deleting it, uninstall dependent plugins and keep any versions you still need.

The private `state/handoff` directory holds a local signing key, opt-out settings and indexes of session and turn references, verification hashes and timing data. CAM reads original uploads and decisions from the clients’ own records. It stores no extra image library or transcript in these indexes. Review references expire seven days after the last recorded change. PNG handoff entries expire seven days after the upload or a linked change of decision. A lookup does not extend that period. The CLI’s `handoff off` command clears the affected references.
