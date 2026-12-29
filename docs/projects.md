# Continue a design review and share files on one machine

[简体中文](projects_CN.md) · [CAM](../README.md)

Available in **CAM v0.22.0** and later. After [installing or updating CAM](../INSTALL.md), restart the client to load its tools. You can continue a review in the same client without creating a library.

| What you want to do | Where to start |
| --- | --- |
| Pick up a design in a new conversation | [Stay in the same client](#review). On by default, no library required. |
| Hand the selected draft and feedback to another client | [Share review progress](#share-review). Off by default. Approve each identity separately. |
| Save several versions, name a decision or share PDFs, logs, audio and video | [Manage the library](#library) or try the [offline demo](#demo). |

<a id="review"></a>
## Continue in a new conversation

**Try it offline.** From the repository root, run `node spike/src/review-demo.ts --lang en` with Node.js 24 or later. The [demo](../spike/src/review-demo.ts) uses two simulated conversations to recover the selection, show which edits are still open and compare the original bytes. It makes no model calls and needs no account.

[Set up CAM](#clients) in Codex, Claude Code or Gemini in Antigravity App. Use the **same account, client profile and physical project folder** for both main conversations. Keep Auto-select and `handoff` on. A subfolder or a copy counts as a separate project. Windows and WSL also have separate project identities.

Try three non-sensitive PNG mockups with a different four-digit code visible on each one. Wait for the assistant to reply after each step.

1. Upload all three together. Say “Here are three drafts of the review page in order. Take a look, but hold off on edits for now.”
2. Choose a draft and give feedback. “Let's go with the second version of the review page. Make the title bigger, turn the button green, and add more space between rows. Just note those changes for now.”
3. Suppose you've made and checked the title change elsewhere. Say “I've checked the larger title. That change is done.”
4. **Start a new main conversation** without uploading the images again. Ask “Which version did we choose for the review page? What changes are still outstanding? Check the four digits on the original image.”

Look for **version 2**, two remaining requests (**green button and more space between rows**) and the code visible on the second original. CAM supplies a short recap. For visual details the assistant can use `cam_view_image` to fetch the original. A recap alone can't confirm the digits.

**An assistant's report that it made a change can only mark it for verification.** Only your confirmation marks it done. Looking at a draft, trying it out, expressing a preference or uploading a later draft leaves your choice in place. Comments stay with the version they refer to.

### Correct a mistake or recover a missing review

- In the conversation that just discussed the draft, say “Reopen item 2” or “Drop item 2.” To switch, say “Let's use the first version of the review page instead of the second.” You can also say “Cancel my selection.” Ask about the review page again in a new chat to check.
- If you have several designs, use the same page or design name and ask about the previous choice and outstanding changes. “The second one” alone can be ambiguous. CAM recognizes a limited set of English and Chinese requests. A text-only checklist lacks the image context needed to start a review.
- Check the login, folder, CAM data directory and [settings](#privacy) for both conversations. CAM needs a verifiable PNG in the client's own records. If the original chat is missing, the client converted the image or the image was unchecked, check the source if available. Upload the PNG again and repeat the choice if needed.

<a id="privacy"></a>
### Retention and controls

The local review index under `state/handoff` holds references and verification data. Originals and conversations stay in the client's records. References expire **seven days** after the last recorded change. A lookup doesn't extend that period. Exact feedback and requested images may reach the model provider.

The existing [automatic PNG handoff](../INSTALL.md#visual-handoff) is also on by default. It can pass eligible images and choices between Codex and Claude Code or between Codex and Antigravity, across providers. Both paths can work without a project library.

To stop automatic desktop reviews and PNG handoffs together for this project, run these commands **in the project folder** with Node.js 24 or later. Substitute the absolute path to CAM's source.

```sh
node "/path/to/CAM/plugin/src/cam.ts" handoff off --project
node "/path/to/CAM/plugin/src/cam.ts" handoff status --project
```

Check for `"enabled": false`. Turning this off clears the affected indexes. Use `handoff on --project` for future reviews. Omit `--project` to control the global setting. Global off takes precedence. Approved project tools and SDK connections retain access until [revoked separately](#revoke).

<a id="demo"></a>
## Try the library offline without an account

Run this from the CAM checkout with Node.js 24 or later.

```sh
node spike/src/project-demo.ts
```

Two local SDK sessions use a blue circle and a red square to demonstrate overwriting a file, recovering the approved original and refusing access after revocation. The demo uses no model and removes its temporary files on exit. In a personal interactive terminal, add `--panel` to get a private link and compare both samples. Use only the samples and press Ctrl+C to finish.

<a id="access"></a>
## Open the project library and grant access

In WSL, keep the CAM checkout and Node on the Linux file system for faster startup. Windows and WSL use separate directory identities and data roots. A grant on one side does not authorize a path on the other.

With Node.js 24+, open **your own interactive terminal** outside the agent. Start in the project folder and substitute the absolute path to CAM's source.

```sh
node "/path/to/CAM/plugin/src/cam.ts" project open
```

On Windows, use a fixed NTFS drive and run, for example, `node "C:\CAM\plugin\src\cam.ts" project open` in PowerShell. On all platforms use a specific local folder, avoiding symlinks, the drive root and your home folder. Keep CAM's private data directory separate.

Leave the terminal open. **The printed URL gives owner access.** Use your own browser and keep the URL out of chats, screenshots and agent tools. First use creates a local catalog. Agents can request access but have none yet.

1. Set up the clients below with the same physical project folder and CAM data directory. **Restart after first opening the library** so the MCP tool list includes project tools. If they're missing, check the loaded plugin copy.
2. In a signed-in main conversation, ask “Call `cam_project_list` and show me the approval fingerprint.” The first call requests access. For the SDK the host calls `turn.list()`.
3. In **Access → Check requests**, match the client and fingerprint. Choose **Grant access**, select the permissions for your use case below, check the expiry and save. Repeat for each identity. Grants carry across conversations. Shared names, notes, exact feedback and files may reach model providers.

<a id="clients"></a>
### Client setup

Desktop calls require a verified main session through CAM on the official service. API keys, gateways and subagents cannot establish that identity.

Codex can split one main conversation across several files. Existing grants still apply for the same verified account, profile and project folder. If a segment is missing, several continuations compete or identities conflict, you may still see images while project access is unavailable. Start a separate main conversation in the same folder to use the library. Leave the original session files intact.

| Client | Setup and limits |
| --- | --- |
| Codex | Quit Codex. With its CLI available, run `node ./plugin/src/cam.ts install` from the CAM checkout to refresh the cached plugin. Restart and sign in with ChatGPT. In Code Mode, ask for the returned text, images and audio in order. |
| Claude Code | From your project, run `claude --plugin-dir "/path/to/CAM"` with the checkout root and sign in with Anthropic. Host tool permissions still apply. Claude Code saves WAV as a local attachment. A reference alone gives the model no sound. |
| Gemini in Antigravity App | Run `node ./plugin/src/cam.ts connect antigravity --apply` from the checkout and follow the [launch instructions](../INSTALL.md#google-antigravity-app). Use a personal, unmanaged Google login and one folder. Relaunch through CAM after engine restarts. Request one audio clip at a time. Only `attached` confirms CAM added audio to the outgoing request. |
| Custom agent | Build the [SDK from this checkout](../sdk/README.md#same-machine-projects). The trusted host calls `connectProject()`, then `turn.list()` to request access. With Read permission it can export full originals of unrestricted versions. |

<a id="share-review"></a>
## Hand a review to another client

[Open the library and verify fingerprints](#access). Grant **Carry selections and feedback across chats** separately for each participant, including those with existing image access.

| What the participant can do | Permissions |
| --- | --- |
| Receive a selection, feedback and progress | Image **List** and **Read**, plus **Carry selections and feedback across chats** |
| Update reviews of existing shared images | Add **Allow changing decisions** |
| Automatically publish an uploaded original you choose in a desktop client | Add image **Publish** to all of the above. No inbox required. |

For example, grant Codex all the permissions above to publish the review and give Claude Code just the first row to check it. Keep Auto-select and `handoff` on in both clients. **The library keeps its own copy after the local review reference expires.**

1. After approval, follow the [review page example](#review) in Codex through the title confirmation. Automatic publishing saves only the uploaded PNG you explicitly choose and its feedback. Opening a file with an assistant tool won't publish it.
2. Refresh the owner panel. Under **Progress → Chat selections and feedback**, click **View draft**. Check the picture and feedback. The second draft in chat can be v1 in the library. All clients with the required grants can receive a newly auto-published image by default. Narrow recipients under **Edit sharing**.
3. In a new Claude Code main conversation, ask the final question from the example. If the review doesn't appear, ask for `cam_project_list` to check the shared review by name and `cam_project_read` with the selected image ID to verify the digits. If the selection is missing from the list, check the panel, recipients and grant expiry on both sides. Refresh and confirm the current choice before resolving conflicts.

**Custom Node.js agents** need a trusted host to [wire up the SDK](../sdk/README.md#follow-a-design-review). Connect with `connectProject()`. Once approved, call `turn.review({ user, pictures })` with the user's message and shared image version IDs in display order. Another approved session can ask via `turn.review({ user })` and use `turn.read(result.id)` if a review comes back. The SDK doesn't import local images or send results to a model on its own.

<a id="library"></a>
## Save versions and decisions manually

To keep multiple versions or share only specific files, [open the library](#access) and give viewers just **List** and **Read** for the relevant file types.

1. In **Library → Import**, select a banner with a blue button. Click **Choose version**, enter `Home page banner` and confirm. Use **Add version** for a red-button draft. **Compare** the two. The choice should still be v1.
2. Select v1 and use **Edit sharing** to include the receiving client. Do the same for v2 if you want the agent to compare them. Each new manual import starts private. All identities on the selected clients with matching permissions can access that version.
3. Ask “Check the CAM project decision for Home page banner. Use `cam_project_read` on the chosen version ID. Which version and button color did we approve?” Expect **v1, blue**. If the list is empty, check recipients and permitted file types. A private current choice hides the decision, even when the previous choice is visible.

### Control what leaves the project

**List** reveals metadata, decisions and notes. **Read** allows access to content. Under **Edit sharing**, limit a version to a PDF page, log lines or a time interval. CAM keeps the complete copy locally. Treat labels, notes and files as untrusted data. CAM grants cannot restrict an agent's other filesystem tools.

**Allow changing decisions** also lets the agent record your choices with `cam_project_decide`. If a decision changes during review, refresh and confirm the choice again. To undo a choice, use **Clear choice** under **Decisions** (called **Progress** when chat reviews are present) or choose another version under the same name.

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

<a id="revoke"></a>
## Revoke access and manage copies

The panel server stops on **Ctrl+C** or after 30 idle minutes. Grants stay in effect. If only the terminal panel is open, auto-import stops with it. Keep the CAM engine running for continuous import. Reopen with `project open` or, where available, **Project → Manage project in browser** in the Codex or Claude Code panel. Check the folder in any system prompt.

For one shared review, use **Progress → Withdraw selection and feedback**. The automatically saved copy becomes owner-only. Existing manual image sharing stays in place. Use **Access → Revoke** for one identity. If a contributor loses a required permission or their grant expires, reviews they helped write also stop being shared.

To revoke all grants and clear auto-import settings, replace `project open` with `project off` in the [library command](#access). Check with `project status`. To resume, choose **Access → Turn on sharing** and grant access again. Automatic reviews in the same client and the existing PNG handoff still follow the [`handoff` setting](#privacy).

Versions and decisions remain under `state/projects/v1` in CAM's data directory. **Storage** starts at 4 GiB per project, with a 2 GiB file limit. To delete a saved version, clear or change any current decision using it first. The source stays intact. Revocation and deletion cannot recall content already sent.
