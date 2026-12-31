# Connecting an agent

If you control the model loop, start with the [Node.js SDK](sdk/README.md). Install the [SDK 0.3.0 archive](https://github.com/chipfighter/context-attachment-manager/releases/download/sdk-v0.3.0/context-attachment-manager-sdk-0.3.0.tgz) from GitHub Releases or [build from source](sdk/README.md#install-from-this-checkout). The [example](sdk/examples/orders.mjs) switches providers without a proxy.

Pass the complete original history to `task.prepare()` at each step and send only `prepared.body` to the provider. Image IDs belong to one in-memory session. After a restart or expiry, rebuild the catalog from the originals. For [Chat Completions](sdk/README.md#protocols), use `chatImageResults: true` only with a compatible gateway. Call `task.fetch(ids)` and wrap the images in the gateway's tool result format. Without that option CAM passes Chat requests through unchanged.

For a persistent library or review progress across approved clients, use the [project bridge](#project-bridge). For an existing client whose requests go through CAM, use a [platform adapter](#platform-adapters).

## Project bridge

For [`connectProject()`](sdk/README.md#same-machine-projects), pair SDK 0.3.0 with a trusted CAM 0.24.0 checkout or plugin installation on the same machine. The bridge runs in a local Node.js process. The host binds the code and project paths, authenticated tenant, session, turn and private secret. Keep these out of model arguments. A generic proxy adapter cannot claim a desktop identity or read the library by itself.

1. Have the owner [open the project](docs/projects.md#access). Call `turn.list()` and show the pending fingerprint in your host UI. The owner verifies each identity and grants permissions by file type. Sessions of the same identity share grants.
2. Use `turn.read(id, view)` for the authorized page, lines, image or media excerpt. Forward only supported parts to the model. The host can export [unrestricted originals](sdk/README.md#same-machine-projects) privately. Receiving a file, frames or an audio reference in the host does not establish that the model received sound.
3. For [automatic review updates](sdk/README.md#follow-a-design-review), pass `turn.review()` the direct user message and shared image version IDs in display order. This requires separate review approval plus image listing and reading. Changes also require decision permission. The SDK uses existing shared versions. Only an eligible desktop chat with additional image publishing permission can [automatically save a selected upload](docs/projects.md#share-review).

Use the observed revision for edits. On conflict, refresh and confirm the choice. Handle [withdrawal and revocation](docs/projects.md#revoke) on every read and discard interrupted exports. Turning off desktop handoff leaves explicit project access in place.

## Platform adapters

Context Attachment Manager can work with any agent through a thin adapter: earlier turns' images go out as short placeholders, and the model pulls back the one it needs by its id. The plugin has three layers:

- **The core** (`plugin/src/core`) knows no platform. It decides what to leave out, numbers the images and keeps them for the fetch tool.
- **Request-format translators** (`plugin/src/adapters/protocols`) find the images in a request and put the core's decision into it. Four formats today: OpenAI Responses, OpenAI Chat Completions, Anthropic Messages, Gemini generateContent.
- **Platform adapters** (`plugin/src/adapters/<name>`) are thin: where the platform's requests go, how they name their session, how the user connects it.

The image panel (pick images, pin, search) is available in Codex and Claude Desktop. Codex, Claude Code and Gemini in Antigravity App also support [same-client review continuation](docs/projects.md#review) and separately authorized [project tools](INSTALL.md#project-library). Check the outgoing request for actual audio blocks. Claude Code can save WAV locally while sending only a reference to the model.

## Agents you can connect now

- **[Google Antigravity App](INSTALL.md#google-antigravity-app)** supports automatic image selection with Google sign-in on Windows, macOS and Linux. On Windows we also verified [two-way visual handoff with live Gemini and Codex](https://github.com/chipfighter/context-attachment-manager/blob/v0.24.0/eval/validation/handoff/antigravity.md) through the App's built-in conversation API. Desktop drag-and-drop remains unverified.
- **Tested live:** WorkBuddy, Gemini CLI (API-key auth; Google Code Assist wrapping is covered by unit tests), DeepSeek Harness, Hermes Agent.
- **Written from code and docs (not tested live yet):** OpenCode, pi, Qwen Code, Cline, Kilo Code, goose, Cherry Studio.

If you use one of the untested agents, please [open an issue](https://github.com/chipfighter/context-attachment-manager/issues) and tell us how it went, whether it worked or not.

How to install, step by step (also for an AI doing it for you): [INSTALL.md, Other agents](INSTALL.md#other-agents). In short, from a clone of this repository:

- `cam detect` tells which agent a shell runs in, from the variables each agent sets for its commands, and prints the next command.
- `cam connect <agent> --apply` registers a route in the local engine, from a local address to where the agent's requests go now, and writes the agent's settings: that address, and the MCP server for `cam_view_image`. What each setting held before is recorded (the files are never copied: they may hold API keys).
- `cam disconnect <agent>` puts back what was there, except settings changed since.
- `cam connect <agent>` without `--apply` only prints the steps.

DeepSeek Harness needs no route: `plugin/src/adapters/dsh` is a dsh bundle, installed with `dsh plugin --profile <profile> add <folder>`. It turns dsh's own image offload (`@deepseek-ai/dsh-compaction-image-offload`) off and does what it did, offloading the oldest images when a route refuses a request as over its image budget, and also offloads every earlier turn's images when a new turn starts. dsh shows an offloaded image as text with a read-only path, and the model reads it back from there.

Hermes Agent also needs no proxy route or extra Node process: `plugin/src/adapters/hermes` is a pure-stdlib Python plugin copied (or symlinked) to `$HERMES_HOME/plugins/context-attachment-manager` (default `~/.hermes/plugins/context-attachment-manager`) and enabled with `hermes plugins enable context-attachment-manager`. Its `llm_request` middleware handles OpenAI Chat, OpenAI Responses (Codex), and Anthropic Messages (skipping rewrites before signed Anthropic thinking blocks), caches originals per session so concurrent sessions never mix images, and registers `cam_view_image` returning Hermes's native multimodal envelope for the current turn only.

For long screenshot runs the shared HTTP adapters, SDK and Hermes can retire complete groups of older screenshots within a turn. The request must show enough later screenshots and a way to fetch the originals. A missing or incompatible tool can keep originals inline. DeepSeek Harness uses its own image events and retries only when enough distinct images can be offloaded to meet an explicit image limit. See [long screenshot sessions](INSTALL.md#long-screenshot-sessions) for the request budgets and cache implications.

## Adding your agent

A pull request that adds an agent touches these places:

1. **`plugin/src/adapters/<name>/platform.ts`**: the agent's entry, a `CorePlatform` (`plugin/src/core/platform.ts`). WorkBuddy's adapter, in short:

   ```ts
   export const workbuddy: CorePlatform = {
     name: "workbuddy",
     title: "WorkBuddy",
     upstream: "https://www.workbuddy.cn/v2",
     sessionOf: (headers) => headerOf(headers, "x-conversation-id"),
     sideRequest: (headers) => headerOf(headers, "x-agent-type") === "auxiliary",
     detect: (env) => env.CODEBUDDY === "1" && /* WorkBuddy's own marks */ true,
     setup: ({ home, env }) => ({ current, fallback, edits }), // what cam connect --apply writes
     connect: ({ url, mcp }) => [/* the steps cam connect prints */],
   };
   ```

2. **`plugin/src/platforms.ts`**: one line in `CORE_PLATFORMS`.
3. **Tests** · Check the request rewrite in `spike/src/platforms.test.ts` and what `detect` and `setup` read and write in `spike/src/connect.test.ts`. Run `node --test --test-concurrency=1 spike/src/platforms.test.ts spike/src/connect.test.ts spike/src/contract.test.ts` from the repository root.
4. **The "Works with" table** at the bottom of `README.md` (and `README_CN.md`, `README_JA.md` if you can; we will fill them in otherwise): one row with a link, one line on what your agent is, and how far it is tested.

What the engine needs from an agent:

- **A way to send its model requests through the engine.** Usually a base URL setting; `cam connect` registers the route. The engine keeps every header except its own (`x-cam-*`), and the credentials stay in the agent's requests.
- **A request format the translators know.** The engine tells it by the path: `/chat/completions`, `/responses`, `/messages`, `:generateContent`, `:streamGenerateContent`. A new format is a new translator in `plugin/src/adapters/protocols/<format>/` and an entry in `spike/src/contract.test.ts`, which checks every translator the same way.
- **A session id, if it has one.** Name the header in `sessionOf`. An agent with extensions can add `x-cam-session` to each request instead (see the pi extension). Without either, sessions are told apart by their first prompt, which works but can merge two sessions that start with the same words.
- **A variable it sets for the shell commands it runs** (`detect`), so `cam detect` and an AI installing the plugin pick your agent and no other.
- **Settings files `cam connect --apply` can write** (`setup`): where the base URL and the MCP servers go. Plain JSON or `NAME=value` lines; without `setup`, the steps are only printed.
- **An MCP server**, so the model has `cam_view_image`: `node plugin/src/plugin-server.ts` with `CAM_HOST=<name>`. It also keeps the engine running while the agent runs.

An agent that runs plugins inside its own process, like DeepSeek Harness or Hermes Agent, can do auto-select there instead of going through the engine. Keep its rule the same: when a new turn starts, earlier turns' images leave the request, and the model has a way to get one back.

## The panel

The panel stays in Codex and Claude Desktop. Other agents get no panel by default. If you want one for your agent, open an issue first: the panel layer (`plugin/src/panel`) reads everything through the core, and an adapter that shows it also has to store the user's choices per session (see `plugin/src/adapters/claude/panel-web.ts`).
