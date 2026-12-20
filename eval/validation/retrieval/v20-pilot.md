# Live Codex comparison on a ten-turn pickup locker review

[简体中文](v20-pilot_CN.md) · December 21, 2026 · [Fixture](../../../spike/src/eval-v20-pilot.ts) · [Meter](../../../spike/src/eval-v20-pilot-meter.ts)

Both sessions produced the ten requested answers. Stock Codex finished unattended. With CAM, Codex independently recovered the correct log line and original screenshot, but the test controller interrupted the session after answer nine. We resumed the same session for the final handoff. **This run establishes successful retrieval and delivery with a resume. Uninterrupted execution remains unverified for CAM.**

## What the model had to do

Both sessions received the same ten prompts, four synthetic screenshots and one 176-row measurement table. Each page and table could be captured only once. The script supplied requests for two revisions of a locker interface, changed the review order, introduced a hypothetical change and then asked for an exact measurement and a detail on the original return screen. The model chose its own tools. The questions contained no internal identifiers, retrieval instructions or expected answers.

- On turn two, CAM replaced the old screenshots and shortened the table. The excerpt did not contain the requested row. Earlier answers and notes disclosed neither target.
- On turn eight, Codex discovered the log tool and called `cam_read_log` once for row 117. Its answer matched the full original line.
- On turn nine, Codex discovered the image tool and called `cam_view_image` once. The returned image matched the original bytes and the answer matched the indicator color.
- Both handoffs preserved the revised page order, both versions and the sampled card number. Stock Codex had the original evidence in context.

## Usage and cost

| Metric | Stock Codex | CAM including resume |
| --- | ---: | ---: |
| Metered responses | 15 | 19 |
| Input tokens | 140,146 | 136,375 |
| Cached input | 129,528 | 122,877 |
| Uncached input | 10,618 | 13,498 |
| Output including reasoning | 378 | 616 |
| Sum of turn durations | 32.664 s | 58.443 s |
| Credit equivalent | 0.9492200 | 1.1360925 |

CAM used 2.69% less total input and cost **19.69% more** at the published rates. The two evidence checks accounted for 0.1353675 of the 0.1868725 extra credits. Each needed one response for tool discovery and one for retrieval in addition to the answer. This single paired example cannot establish typical savings or overhead.

All 34 response records reconciled with the host's cumulative counters. At [Standard speed](https://learn.chatgpt.com/docs/pricing#token-rates), the rates used were 50, 2.5 and 250 credits per million uncached input, cached input and output tokens respectively. The combined equivalent was 2.0853125 credits. No task-specific subscription charge was available. Durations exclude startup, pauses between turns, archiving and time spent preparing the resume.

## Why the run stopped

The offline script assumed direct retrieval. The two discovery steps brought the CAM arm to its 18-response guard after it had returned the correct color. The controller interrupted the turn on the usage notification. The host marked it interrupted and the first segment ended at 1.096005 credits. We ran the native control next, then changed the response guard to 36 across both arms and sent only the tenth scheduled prompt in the original CAM thread. It consumed one response and 0.0400875 credits. The credit limits stayed at three per arm and six overall. There were no rate-limit events, server retries or missing usage records. The resume changes the conditions for turn ten.

## Scope

Windows, Node.js 24.14.0, Codex CLI 0.179.0-alpha.5.1, ChatGPT sign-in, GPT-6.2 Sol, Standard speed, medium reasoning, Chinese prompts, CAM build `1343c5a484b3`. Both arms used direct capture tools and disabled the installed CAM plugin. Stock Codex connected directly. The candidate used the frozen local proxy and MCP server with the client's normal retrieval tool discovery. We did not lower the request limit, clear caches or force compaction. No previous plugin release was tested in this pair.

After the trial, the local CLI simulation added both discovery steps and completed with 19 and 15 responses. The test runner now allocates 20 responses to CAM and 16 to the control. There was no second live run.

[Testing guide](../../../spike/README.md) · [Offline capacity comparison](../../benchmarks/v20-general_CN.md) · [All evaluations](../../README.md)
