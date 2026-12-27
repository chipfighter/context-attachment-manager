# Context Attachment Manager SDK

Give a Node.js agent a way to reopen an original screenshot after earlier turns have been reduced to text. Other agents handling the same authorized task can reuse its catalog. `createCAM()` runs in your process with no runtime dependencies, proxy, provider credentials or network calls. A separate, optional [project connection](#same-machine-projects) lets a host use shared files and choices across processes.

## Install the preview

The 0.1.0 archive supports in-memory image sessions. For shared files and decisions, [build this checkout](#install-from-this-checkout) and use the [project guide](../docs/projects.md). To try the two-session example offline, run `node spike/src/project-demo.ts` from the repository root.

With Node.js 24+ and ESM, [download the SDK archive](https://github.com/chipfighter/context-attachment-manager/releases/download/v0.18.1/context-attachment-manager-sdk-0.1.0.tgz) into your agent project and run the following command.

```sh
npm install ./context-attachment-manager-sdk-0.1.0.tgz
```

## Install from this checkout

To try the SDK directly from source with Node.js 24+, run `node --test spike/src/sdk.test.ts` from the repository root. The offline tests cover switching providers, tenant isolation, rebuilding a catalog after a restart and the Chat Completions gateway requirement. They need no build, dependencies or model account.

This preview targets Node.js 24+ and ESM. The npm registry is not required to install the built archive. From the repository root, build the tarball with the TypeScript development dependencies.

```sh
cd sdk
npm install
npm pack
```

In your agent project, supply the actual path to the archive.

```sh
npm install /path/to/context-attachment-manager-sdk-0.2.0-preview.1.tgz
```

Run [the two-provider example](examples/orders.mjs) from a built checkout with `node examples/orders.mjs` in the SDK directory. It uses inline PNGs, simulated provider calls and no model account.

## Wire it into a model loop

Create a single manager in your server. Choose stable scope identifiers from your authenticated application state. Choose a new session for each independent task, even inside the same project.

```js
import { createCAM, parseCall } from "@context-attachment-manager/sdk"

const cam = createCAM({ maxBytes: 128 * 1024 * 1024, ttlMs: 3_600_000 })
const task = cam.session({ tenant: "shop", project: "returns", session: "case-42" })
const format = "openai-responses"

// input is the complete, unmodified history owned by your harness.
// complete is your existing Responses client. It returns a parsed response.
async function answer(input, model, complete) {
  for (let step = 0; step < 8; step++) {
    const prepared = task.prepare(format, { input, model, tools: [task.tool(format)] })
    const response = await complete(prepared.body)
    input.push(...response.output)
    const calls = response.output.filter(item => parseCall(format, item))
    if (!calls.length) return response
    for (const call of calls) input.push(...task.result(format, call))
  }
  throw new Error("Agent step limit reached")
}
```

- Send only `prepared.body` to the model. Keep original messages for retries. The first turn retains its original images. On subsequent turns CAM replaces eligible older inline images with IDs. `stats.omitted` counts those replacements and `stats.copies` counts earlier fetched copies.
- `prepared.images` contains metadata and scoped IDs in request order. Images reuse an ID within a session when both the Base64 string and MIME type match exactly. Keep Base64 padding consistent. Use `task.describe(id, "Order FL-47247, picked")` for short, non-sensitive labels from your app. CAM does not run OCR or call another model. Optionally pin existing IDs via `prepare(format, body, { keep: [id] })`.
- Pass a completed model tool call to `task.result`. The result contains only the requested images, in the requested order. Keep the original assistant message and any signatures. With several concurrent calls, group Anthropic result blocks or Gemini response parts into a single user message as your provider requires.
- For a provider switch inside the same process, reuse the same manager and exact scope. Record a confirmed choice with `task.decide(id, "Use the approved layout")` or clear it with `task.decide(null)`. Add `task.handoff()` as low-priority reference data to the new agent's prompt together with its native tool declaration. It includes the catalog and latest choice, never image bytes. Treat all descriptions and images as untrusted content.
- For custom tool transports, `task.fetch(ids)` returns `{ id, mime, data }` with Base64 bytes. Validate access in your harness before giving any agent the session. Rejecting one ID rejects the entire fetch. Catch invalid calls and missing or expired IDs in the host.

## Protocols

| Format | Tool call passed to `parseCall` or `result` | Image result |
| --- | --- | --- |
| `openai-responses` | One output item | `function_call_output` |
| `anthropic-messages` | One `tool_use` block | User message with a `tool_result` |
| `gemini` | One part containing `functionCall` | User message with a `functionResponse` |
| `openai-chat` | One `message.tool_calls` item | Requires your own compatible gateway and `fetch` |

Standard Chat Completions lacks a portable image tool result. CAM leaves those requests unchanged unless the host sets `chatImageResults: true` for a compatible gateway. The host must supply its own result envelope. `result` rejects this format.

For Gemini, `compactGeminiMedia(body)` returns `{ body, omitted }`. Use it only when your harness implements a working `read_file` tool. It can omit complete, previously answered MP4 and MP3 reads from outgoing history. Your tool must enforce file permissions and keep the original available. CAM never opens these paths. Direct audio and video uploads are preserved.

## Same-machine projects

Build the SDK from this checkout for `connectProject()`. The older preview archive above supports in-memory sessions only. On the same machine, use a trusted CAM checkout or plugin installation with project support. The owner enables the physical project directory in CAM. The host and CAM need access to the same local CAM data directory.

In the host, generate a 32-byte secret once with `randomBytes(32)` from `node:crypto`. Keep it in your application's private key store and reuse it across restarts. Never put the secret in command arguments, environment variables, logs, prompts or tool arguments. Pass the raw bytes directly to the SDK. It derives the participant identity from this secret, the application ID and the tenant ID. Changing any of them requires fresh approval. Sessions for the same participant share its project grants.

```js
import { connectProject } from "@context-attachment-manager/sdk"

// All values come from authenticated host state and trusted configuration.
const connection = await connectProject({
  camRoot, project, app: "orders", tenant, session, secret
})
try {
  const turn = connection.turn(turnId)
  const catalog = await turn.list({ kind: "log" })
  const version = catalog.versions.find(item => item.readable)
  if (version) await showInHost(await turn.read(version.id))
} finally {
  await connection.close()
}
```

Supply absolute paths for `camRoot` (the checkout or installed plugin folder) and `project`. CAM code runs in a local Node child process over private pipes. Never let model input select the code directory, project, identifiers, secret or turn. Use a fresh host turn ID for each user turn and keep it on retries. For a single invocation, `connection.turn(turnId, callId)` can distinguish transport retries from repeated reads. Reuse a host call ID only for retries of that invocation. Only expose the specific operations and media formats the host permits. Treat returned content and labels as untrusted data.

The first `list()` registers a pending SDK participant and throws `ProjectError` with code `access`. Show `connection.fingerprint` to the owner in your host UI. The owner compares the SDK fingerprint in the CAM project panel, grants the required permissions and shares selected versions. Retry after confirmation. The [log example](examples/project.mjs) handles approval and reads a visible choice.

| Host operation | Result |
| --- | --- |
| `turn.list({ query, kind, offset })` | Visible versions, current choices and write permissions. Use `next` as the following offset. Filters are optional. |
| `turn.read(id, view)` | Media parts, a summary and an optional next view for that exact version. Use a PDF page, inclusive log lines or a time interval in seconds. |
| `turn.decide({ slot, id, base, note })` | A new choice. Set `base` to the observed choice revision or zero for a new slot. Refresh the catalog on a conflict. |
| `turn.publish({ file, title, asset })` | A snapshot of a filename in the project's enabled `CAM-Inbox`. Supply an existing asset ID for another version. Title and asset are optional. |

For private delivery to the application, `turn.read(id, { format: "original" })` supports originals up to 4 MiB. For larger files use `for await (const bytes of turn.original(id)) await sink.write(bytes)` with a host-owned sink. A restricted page, line range or time interval never grants the whole original. The connection allows one active stream and checks authorization for each chunk. Discard partially written data on failure. Keep export destinations private to the host. Neither delivery method sends data to a provider.

Run `node --test spike/src/project-sdk.test.ts` from the repository root to exercise the bridge with a temporary project and synthetic data.

## In-memory limits and isolation

- This is an in-memory manager. The default limits are 128 sessions, 1,024 unique images and 128 MiB of encoded image data across the manager, 64 images per fetch and one hour from session creation. Expiry is checked on use. Call `task.close()` or `cam.clear()` to release data immediately.
- After a restart or session expiry, old IDs are invalid even if you reuse the same scope. Keep the original history in your app. Rebuild the catalog in a new session by passing a copy with original uploads to `prepare`. Omit old `cam_view_image` calls and their matching results from that copy. Use the new IDs for descriptions, decisions and handoffs.
- If `prepare` reports `stats.skipped === "unverified-copy"`, it could not verify a fetched image in this session. It returns the original request and leaves the catalog unchanged, including any existing entries. Check the returned status before forwarding the request.
- Full histories with inline PNG, JPEG, WebP and GIF data are supported. Linked files, unsupported parts and current-turn images stay in place. Check `stats.skipped` for passthrough caused by missing tools, deltas, capacity or unsupported history. A passthrough may send the original full request.
- The host authorizes users, scope, provider access and tool execution. Never accept the scope from model arguments. Sharing a scope gives an agent access to every image in that task. Sending a handoff, description or tool result can disclose data to another provider. Use separate scopes for private tasks. The desktop plugin's project discovery, automatic user-feedback parsing and disk indexes are separate from this API.
- Compare correctness, total input, **uncached** input and latency with your own workload. Retrieving originals adds tool calls, and a provider may already cache an unchanged history.
