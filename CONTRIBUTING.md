# Contributing

Bug reports, ideas and pull requests are all welcome. For a bug, an [issue](https://github.com/chipfighter/context-attachment-manager/issues) with what you did and what you saw is enough. For security problems, see [SECURITY.md](SECURITY.md).

## Find the right code

CAM changes outgoing requests. The original conversation and source files stay intact. Earlier images can become numbered references. With automatic selection, the model can request authorized originals for the current turn. For the user-visible rules, see the [product specification](docs/spec.md). The [design guide](docs/design.md) maps common problems to code and regression tests. Both are in Chinese.

- [Plugin](plugin/src/) entry points connect the local proxy, MCP handlers and CLI. Shared decisions live in [core](plugin/src/core/), host-specific logic in [adapters](plugin/src/adapters/) and request translation in [protocols](plugin/src/adapters/protocols/). The [panel](plugin/src/panel/) is for Codex and Claude Desktop. [Claude hooks](hooks/register.js) bind requests to the active session.
- To integrate another agent, choose the [adapter guide](ADAPTERS.md) for an existing client or the [SDK preview](sdk/README.md) if you own the model loop.
- [Tests and experiments](spike/README.md) are separate from [evaluation reports](eval/README.md). The [installation scripts](scripts/) ship with releases. Check the [changelog](CHANGELOG.md) and the target release tag when investigating released behavior.

## Develop

- Run both offline test suites with Node.js 24 or later. From the repository root, run `node --test --test-concurrency=1 "test/*.test.mjs"`. Then from `spike/`, run `node --test` or `node --test --test-concurrency=1` on Windows. No plugin installation or model account is required.
- To test an installed copy in Codex, quit Codex, run `./cam install` from the repository root (`.\cam.cmd install` in PowerShell), then start Codex. Use `cam status` to check the installation and `cam uninstall` to remove it. Repeat the install after changing runtime code to refresh the cached copy.
- Work on the panel without Codex: `node spike/scripts/panel-dev.ts`, then open `http://127.0.0.1:17895/?solo=1`, or `?solo=1&thread=v08` for a task with the model's notes (add `&lang=en` for English). The page uses synthetic images and a temporary Codex folder, so your real data is never read or changed.
- Update all panel translations (Simplified Chinese, English and Japanese) in [panel.html](plugin/src/panel/panel.html). Service and CLI translations in [messages.ts](plugin/src/core/messages.ts) use Simplified Chinese and English.
- For model-facing wording, describe the expected behavior and cover the affected cases. The [optional live checks](spike/README.md#live-checks) use a signed-in Codex account and can consume quota. If you run them, report the models, languages and results. You can submit a change with offline evidence and note what remains unverified.
- Update the affected product rules, implementation notes and tests together. Run `node --test spike/src/docs.test.ts` to check local documentation links.

## Pull requests

- Open pull requests against `main`. They need CI to pass on Windows, macOS and Linux, and a review from the maintainer.
- Keep `scripts/*.ps1` ASCII only: Windows PowerShell 5.1 decodes a downloaded script as Latin-1.
- Real conversation data and user images never go into the repository.
