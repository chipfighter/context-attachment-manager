# CAM benchmark protocol

[简体中文](README_CN.md) · [Evaluation index](../README.md)

This directory defines how to run a formal comparison. Current reports focus on real long-running multimodal sessions—see the [evaluation index](../README.md). A release can ship with regression checks alone. Earlier synthetic benchmarks and historical trials remain archived in Git tag [`v0.24.0`](https://github.com/chipfighter/context-attachment-manager/tree/v0.24.0/eval).

## Choose the smallest test that answers the question

| Change or decision | Run | Supported conclusion |
| --- | --- | --- |
| Routine maintenance | Relevant offline tests. For documentation, check links, data and commands. | Expected IDs, order, bytes, retries and accounting |
| Changed descriptions or selection | Replay locally, then run a few paired cases on affected routes, targeting likely errors. | Feasibility and specific failure modes |
| Publishing a performance claim or resolving conflicting results that affect defaults | Freeze the candidate and evaluate independent held-out tasks. Expand as needed. | Effect size and uncertainty within the stated workload and environment |

Schedule large live suites when the decision warrants them. Before starting, record the hypothesis, budget cap in sessions, quota or money, stopping rule and failure criteria. If evidence remains inconclusive at the cap, report that outcome. Include unsuccessful runs. For prompt evaluations, see the [optional live checks](../../spike/README.md#live-checks). Limit claims to the languages and models tested.

These examples run offline from the repository root on Node.js 24+. Select individual files as needed. Neither command contacts a model.

```sh
node --test spike/src/eval-order-cost.test.ts spike/src/screenshot-groups.test.ts spike/src/notes.test.ts
node --test spike/src/codex-rating-cache.test.ts spike/src/claude-cache.test.ts spike/src/visual-antigravity-rewrite.test.ts spike/src/sdk.test.ts
```

## Small tasks worth keeping

| Scenario | Checks to define in advance |
| --- | --- |
| Consecutive screenshots | Show a warning once among similar pages. Ask an unrelated question, then ask about the preceding page. Check redundant notes, unnecessary fetches and image order. |
| A favorite design | Compare drafts repeatedly, choose one and revise the choice. Ask which draft won, then ask about a detail absent from the notes. Check the decision, the exact original and replay of requests from before the correction. |
| Similar records | Change one identifier or state. Ask about a unique target, several possible matches and an absent target. Require clarification before reading the requested version when ambiguous. |
| Long history | Repeat the questions without compaction, after natural compaction and after controlled compaction. Separate chat-only images from files the agent can reopen. |

Keep rare changes in repetitive sequences visible to the test. Track explicit choices, comments and user-requested revisits separately from retries, automatic resends and mistaken fetches. Decide which fields may appear in notes and reserve details for visual questions. Count leaks separately. If a note, filename, prompt or earlier answer reveals the answer, the question cannot demonstrate successful visual retrieval.

## Formal comparisons

1. **Fix the conditions.** Record the date, commit, client and version, provider route, model, reasoning effort, language, transport, fixture generator and seeds. Compare the candidate with the released build. A separate stock arm measures the effect of installing CAM. Report these comparisons separately.
2. **Set the scoring rules first.** Define the target IDs and order, when to abstain or clarify, task success and acceptable regressions. Vary layouts, image families and seeds. Hold out tasks from tuning. Separate scripted replay from autonomous selection.
3. **Pair the runs.** Use identical assets and questions within each pair, fresh sessions and alternating run order. Show independent task counts, repeats per task, run conditions and paired differences. Report repeated fixtures, forks of the same history and questions within one task separately. Estimate uncertainty across independent tasks. Show individual results for small samples.
4. **Separate routes.** Distinguish HTTP, WebSocket and fallback in Codex. Record breakpoints, cache writes and resume in Claude Code. Separate ordinary retrieval, host rereads and handoff in Antigravity App. For custom agents, identify host labels, pinned IDs, authorization scope and available usage fields. Simulated providers verify protocol and delivery only.
5. **Keep the evidence auditable.** Publish reproducible synthetic fixtures, sanitized counters, grading rules, commands, failures and limitations. Keep real sessions and original user assets local. Tie every claim to its build and workload.

## Report quality, cost and cache behavior together

- **Retrieval and task success.** For each question, intersect the unique requested and target ID sets. Sum intersection sizes across questions. Divide by total requested set sizes for precision and by total target set sizes for recall. Mark zero denominators as unavailable. Also report repeated fetches, ordering, the count and fraction of no-image questions that prompted a fetch, and clarification behavior. Score target selection, delivered image digests, visual answers and whole-task success separately.
- **Feature notes.** Separate initial output, later additions, repeated input from notes and extra retrievals by image family. Label character counts when token counts are unavailable. Count notes already present in request totals only once.
- **Usage and cost.** Include first turns, tools, retries, compactions, fetches and zero-hit requests. Count reported usage once per response. Divide total cache reads by total input for the hit rate. Use mutually exclusive ordinary input, cache reads, writes, output and other billed items according to the actual route. Cite the price schedule and date. Mark missing values unknown. Report measured usage alone if a subscription or incomplete counters prevent billing estimates.
- **Time and transfer.** Separate time to first token, end-to-end time, actual upload bytes and decoded body sizes. Keep full-run results alongside any window starting at the first policy difference.

Check the agreed retrieval and task quality bounds first. Then compare total cost, cache behavior and latency. Explain tradeoffs by scenario and identify any questions that missing cost, cache or quality data leave open.
