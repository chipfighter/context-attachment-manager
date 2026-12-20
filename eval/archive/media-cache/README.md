# Media history and prompt caching in Codex

> [Archived experiment](../README.md) · December 2026. Media selections were scripted. The live commands below consumed a model subscription. See the [current test policy](../../benchmarks/README.md) before considering a rerun.

[中文报告](README_CN.md) · [Per-request data](results.csv) · [Technical notes in Chinese](../../../docs/history/media-cache.md)

The [four-policy follow-up (Chinese)](policies.md) adds a size threshold and real Codex compaction. Its [144 requests](policies.csv) include usage for all 16 compactions. On the first text request after compaction, replacing old media retained the same number of cached tokens as keeping everything and saved 1,547–1,666 uncached input tokens across the four comparisons.

On December 12, 2026, we compared retaining media in every request with replacing earlier media in two batches. Each model ran four independent eight-request conversations in the order keep, batch, batch, keep. Each row aggregates two conversations, including the initial requests. Both models ran at low reasoning effort through Codex 0.177.1 on Windows with a ChatGPT login.

| Input and model | Policy | Input tokens | Cached | Cached share | Uncached | Compressed request bodies |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Frames and audio plots, gpt-6.2-sol | Keep | 166,690 | 131,072 | 78.63% | 35,618 | 6.92 MB |
| Frames and audio plots, gpt-6.2-sol | Batch | 148,798 | 103,040 | 69.25% | 45,758 | 2.00 MB |
| Frames and WAV audio, gpt-6.3-astra | Keep | 176,839 | 151,936 | 85.92% | 24,903 | 6.96 MB |
| Frames and WAV audio, gpt-6.3-astra | Batch | 149,066 | 114,816 | 77.02% | 34,250 | 2.02 MB |

Compressed request bodies shrank by about 71% on both paths. At the first replacement, the batch runs still reused 7,552 or 7,680 tokens, but had roughly 1,000 more uncached tokens than the corresponding keep runs. The following requests reused the new prefix.

**The overall changes include large fluctuations.** One frame run had no cache hits on step 2, before the strategies differed. Counting just steps 3–8, the frame runs used 14,472 uncached tokens with keep and 14,886 with batch. One audio batch run had zero hits on step 7 while the other reused 8,832 tokens there. The initial audio keep run had unusually high total input. An extra keep run (run 5, eight requests) had 85.78% cached and is reported separately. The sample is too small to predict savings or attribute every cache miss to a strategy.

## What we measured

The synthetic 12-second clip changes palette and plays a short tone at 5 seconds. Each conversation receives 16 frames at 4 fps from seconds 3–7, then a waveform and spectrogram or the full WAV. The WAV path also includes the segment audio with each set of frames. Three short text tasks follow. Step 6 supplies two frames around the cut again, followed by two more text tasks. Batch replaces the earlier media at steps 3 and 7. The relay supplies the same recall to both arms. The models answered all 27 media checks correctly, including the extra run. We corrected the answer key for the brighter yellow quadrant after counting the pixels in both frames.

The experiment uses real model requests with scripted media in user messages. It does not measure autonomous retrieval or direct MP4 handling. A separate client-side `video_read` probe returned HTTP 400 at this Codex endpoint and yielded no usage data.

We cross-checked each turn's cumulative usage difference against the last reported request. Cached share is total cached input divided by total input. In the CSV, `bytes` and `wire` are the uncompressed and zstd-compressed request body sizes. `firstMs` measures client time to the first visible text delta and `ms` measures the full turn.

## Reproduce

Run from the repository root with Node 24. The fixture generator needs FFmpeg with libx264 and libmp3lame. These commands run offline.

```powershell
node spike/src/eval-media-summary.ts
$fixture = node spike/src/eval-media-fixture.ts
node spike/src/media-batch-replay.ts $fixture
node spike/src/eval-media-cache.ts $fixture frames
node spike/src/eval-media-cache.ts $fixture native
```

Adding `--live` to either cache command consumes Codex usage for 32 requests. It requires a signed-in Codex CLI and access to the specified model. Follow the repository's model authorization rules. The runner uses ephemeral threads and writes results under `local/av-cache/`. Pass a complete run's `results.json` to the summary script to recalculate the tables.
