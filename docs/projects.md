# Project sharing on one machine

[简体中文](projects_CN.md) · [CAM](../README.md)

**Source preview.** Use a checkout with [project support](../plugin/src/project-control.ts). The v0.21.3 release lacks these tools.

You approved a banner with a blue button. A red-button draft arrived later. Save both versions and name the choice **Home page banner**. Your agent can look up the approved copy in a new conversation, even after the source file changes.

## Try it without an account

Run this from the CAM checkout with Node.js 24 or later.

```sh
node spike/src/project-demo.ts
```

Two local SDK sessions use a blue circle and a red square to demonstrate overwriting a file, recovering the approved original and refusing access after revocation. The demo uses no model and removes its temporary files on exit. In a personal interactive terminal, add `--panel` to get a private link and compare both samples. Use only the samples and press Ctrl+C to finish.

## Open the project

In WSL, keep the CAM checkout and Node on the Linux file system for faster startup. Windows and WSL use separate directory identities and data roots. A grant on one side does not authorize a path on the other.

With Node.js 24+, open **your own interactive terminal** outside the agent. Start in the project folder and substitute the absolute path to CAM's source.

```sh
node "/path/to/CAM/plugin/src/cam.ts" project open
```

On Windows, use a fixed NTFS drive and run, for example, `node "C:\CAM\plugin\src\cam.ts" project open` in PowerShell. On all platforms use a specific local folder, avoiding symlinks, the drive root and your home folder. Keep CAM's private data directory separate.

Leave the terminal open. **The printed URL gives owner access.** Use your own browser and keep the URL out of chats, screenshots and agent tools. First use creates a local catalog. Agents can request access but have none yet.

## Try it with one agent

Use non-sensitive examples. Shared names, notes and content may reach the model provider.

1. In **Library → Import**, select the blue draft. Click **Choose version**, enter `Home page banner` and confirm. Use **Add version** for the red draft. **Compare** the two. **Decisions** should still show v1.
2. Set up one client from the table below. **Restart it after first opening the project.** CAM advertises the project tools over MCP once the project data directory exists. Use the same physical project folder and CAM data directory throughout.
3. In a signed-in main conversation, ask “Call `cam_project_list` and show me the approval fingerprint.” The first call requests access. In **Access → Check requests**, match the client and fingerprint. Choose **Grant access**, enable only **List** and **Read** for images, check the expiry and save.
4. Back in **Library**, select v1 and use **Edit sharing** to include that client. Do the same for v2 if you want the agent to compare them. Each new manual import starts private.
5. Ask “Check the CAM project decision for Home page banner. Use `cam_project_read` on the chosen version ID. Which version and button color did we approve?” Expect **v1, blue**. Try again in a new conversation.

Empty list? Check recipients and permitted file types. A private current choice hides the decision, even when the previous choice is visible. Missing tools? Check the loaded plugin copy and restart. Desktop calls require a verified main session through CAM on the official service. API keys, gateways and subagents cannot establish that identity.

## Add another client if needed

Repeat the fingerprint check and share the relevant versions. Grants follow an identity across sessions. Each version is available to all identities on the selected clients with matching permissions.

| Client | Setup and limits |
| --- | --- |
| Codex | Quit Codex. With its CLI available, run `node ./plugin/src/cam.ts install` from the CAM checkout to refresh the cached plugin. Restart and sign in with ChatGPT. In Code Mode, ask for the returned text, images and audio in order. |
| Claude Code | From your project, run `claude --plugin-dir "/path/to/CAM"` with the checkout root and sign in with Anthropic. Host tool permissions still apply. Claude Code saves WAV as a local attachment. A reference alone gives the model no sound. |
| Gemini in Antigravity App | Run `node ./plugin/src/cam.ts connect antigravity --apply` from the checkout and follow the [launch instructions](../INSTALL.md#google-antigravity-app). Use a personal, unmanaged Google login and one folder. Relaunch through CAM after engine restarts. Request one audio clip at a time. Only `attached` confirms CAM added audio to the outgoing request. |
| Custom agent | Build the [SDK from this checkout](../sdk/README.md#same-machine-projects). The trusted host calls `connectProject()`, then `turn.list()` to request access. With Read permission it can export full originals of unrestricted versions. |

## Control what leaves the project

**List** reveals metadata, decisions and notes. **Read** allows access to content. Under **Edit sharing**, limit a version to a PDF page, log lines or a time interval. CAM keeps the complete copy locally. Treat labels, notes and files as untrusted data. CAM grants cannot restrict an agent's other filesystem tools.

Keep **Allow changing decisions** off unless the agent should record your choices with `cam_project_decide`. If a decision changes during review, refresh and confirm the choice again. To undo a choice, use **Decisions → Clear choice** or choose another version under the same name.

### Optional inbox on Windows and Linux

**Access → Enable inbox** creates or reuses `CAM-Inbox` in the project. Check existing files first. Keep private files out of the folder and exclude it from version control. On macOS, import manually.

- **Publish** lets an agent use `cam_project_publish` with a filename. By default a new asset is shared with all clients subject to their grants. For types covered by auto-import, the publisher must be among the selected recipients and only those clients can receive the file. Appending a version cannot widen the previous scope.
- **Set up auto-import** separately. Choose file types and recipients. CAM checks existing and future files directly inside the inbox while the engine or terminal panel runs. Changes to the same filename create versions once writes settle. Rapid overwrites can be missed. Refresh the library to check. Disabling the inbox stops both paths and keeps saved versions.

### Preview limits

| File | What an agent can request |
| --- | --- |
| PNG, JPEG, WebP, GIF | Originals up to 4.5 MiB. Larger images need FFmpeg for a first-frame preview. Image and PDF preview sources are limited to 64 MiB. |
| PDF, UTF-8 `.log` or `.txt` | One PDF page as PNG via Poppler's `pdftoppm`, or up to 200 lines and 128 KiB. Pages and lines start at 1. |
| Mono/stereo PCM16 WAV, MP3, MP4 | Up to 15 seconds per read, end exclusive. MP4 returns up to 8 sampled frames and optional audio. For multiple audio tracks select a stream index or request `sound: false`. |

Put decoders on the client's and panel's `PATH`. MP3 and MP4 require FFmpeg and FFprobe with `fd:` input and FFmpeg encoder statistics. Codec, size and time limits can prevent previews. Only rely on media actually received.

## Revoke access and manage copies

The panel server stops on **Ctrl+C** or after 30 idle minutes. Grants stay in effect. If only the terminal panel is open, auto-import stops with it. Keep the CAM engine running for continuous import. Reopen with `project open` or, where available, **Project → Manage project in browser** in the Codex or Claude Code panel. Check the folder in any system prompt.

Use **Access → Revoke** for one identity. To revoke all grants and clear auto-import settings, replace `project open` with `project off` in the opening command. Check with `project status`. To resume, choose **Access → Turn on sharing** and grant access again.

Versions and decisions remain under `state/projects/v1` in CAM's data directory. **Storage** starts at 4 GiB per project, with a 2 GiB file limit. To delete a saved version, clear or change any current decision using it first. The source stays intact. Revocation and deletion cannot recall content already sent.

The older [automatic PNG handoff](../INSTALL.md#visual-handoff) between Codex and Claude Code or Antigravity has separate controls. To disable that feature too, run the opening command with `handoff off --project` in the same folder.
