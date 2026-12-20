# Visual handoff between Codex and Gemini in Antigravity App

[中文报告](antigravity_CN.md) · [Setup, privacy and opt-out](../../../INSTALL.md#visual-handoff) · [Claude Code evaluation](integration.md)

On December 16, 2026, two live models completed a round trip in each direction on Windows. Codex `0.178.0-alpha.5` ran `gpt-6.2-sol` at low reasoning effort. Antigravity App `2.41.1` used its Flash tier and reported `gemini-4-hydrogen-tiered-high`. The tests used the development build of CAM on Node 24.14.0.

## Test

Each empty project received three synthetic review screens with different random four-digit codes. The user chose a version. A fresh session in the other client had to recall that choice, read the code on the approved screen, then compare the first and third screens. The user switched to version one. A new session in the original client had to read the code on the newly approved screen.

The receiving question omitted the correct version, code, filenames, conversation IDs and tool arguments. The harness verified SHA-256 digests of outgoing Base64 image data, image order and the answer. It rejected codes in the handoff text, unknown pictures and unrelated tool use. Codex ran read-only. The App used a disposable profile. Both clients had instructions restricting unrelated operations.

| Step | Codex to Gemini, Chinese | Gemini to Codex, English |
| --- | --- | --- |
| Recall the choice | Version 2, zero images | Version 3, zero images |
| Check its code | Only version 2, correct code | Only version 3, correct code |
| Compare versions 1 and 3 | One fetch for both, correct order and codes | One fetch for both, correct order and codes |
| Switch to version 1 | Zero images | Zero images |
| Return to a fresh session | Codex fetched only version 1, correct code | Gemini fetched only version 1, correct code |
| Unrelated question | No new handoff text or images | No new handoff text or images |

The table counts pictures sent to the model across all requests for each question. One fetch can carry two pictures. For example, Codex needed three model requests for the first detail check. Only one contained an image.

An additional Chinese run started in Gemini. Codex retrieved only version 2 and read the correct code. After the user switched to version 1, a fresh Gemini session retrieved only version 1 and read its code correctly. This shorter run omitted the comparison. All test processes exited and the original App window stayed open.

## Limits

- Both clients used one CAM engine and data directory. Eligible main sessions must have a verifiable identity, turn and physical working directory. The App requires a personal Google login and one local folder. Relaunch the App through CAM after an engine restart to verify its profile again.
- Codex used native image input. In the App, the user named the screen and listed three project PNGs, one path per line. Gemini read them individually. The harness then moved those synthetic files out of the workspace. CAM retrieved the originals from the App's own session artifacts. It never opened a tool-supplied path. Incidental files and tool screenshots do not qualify.
- Gemini's four initial requests carried zero, one, two and three pictures. That adds up to six image transmissions for the three originals in the first turn. Cost and cache hits were outside this test.
- The App used its built-in `agentapi`. Desktop drag-and-drop, other UI message shapes, other operating systems and a live Claude model remain unverified. Two successful runs establish feasibility only.
- During development, Gemini tried to list a directory after receiving an image. The test guard stopped the follow-up request. We clarified where to find the attached images and constrained the test workspace. Another trial triggered a safety check on command-related wording. We kept the check and changed the fixture wording. The table reports the final complete runs.

## Reproduce

Sign in to both Windows clients. These commands consume model plan usage. The [runner](../../../spike/src/eval-antigravity-handoff.ts) creates an isolated App profile, synthetic files and audit results under the ignored `local/ag-live-handoff/` folder. It archives the Codex test threads and stops its own App and engine. See the [App driver](../../../spike/src/eval-ag-sidecar.ts) and [outbound checks](../../../spike/src/eval-ag-audit.ts).

```sh
node spike/src/eval-antigravity-handoff.ts --online
node spike/src/eval-antigravity-handoff.ts --online --app-source --en
node spike/src/eval-antigravity-handoff.ts --online --app-source --short
```
