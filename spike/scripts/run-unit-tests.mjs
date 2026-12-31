// Run all spike unit tests across platforms.
// - macOS/Linux: utilize all available vCPUs (Node defaults to cores - 1).
// - Windows: run parallel-safe suites interleaved at up to 4-way concurrency,
//   run engine-lifecycle suites at 2-way concurrency (they use disjoint port
//   ranges in proxy-test-ports.ts), and keep proxy-perf.test.ts isolated.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const spikeDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Tests that spawn detached engines or check tight process-lifecycle deadlines.
const windowsBounded = new Set([
  "src/engine.test.ts",
  "src/engine-guard.test.ts",
  "src/engine-scope.test.ts",
  "src/engine-stability.test.ts",
  "src/plugin-server.test.ts",
  "src/plugin-server-lifetime.test.ts",
  "src/proxy-http.test.ts",
  "src/proxy-recovery.test.ts",
]);

// Wall-clock performance test kept strictly isolated on Windows.
const windowsIsolated = new Set([
  "src/proxy-perf.test.ts",
]);

function run(args) {
  const result = spawnSync(process.execPath, ["--test", ...args], {
    cwd: spikeDir,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

// Split the sorted list into `lanes` contiguous slices and deal round-robin so
// alphabetically adjacent heavy suites run alongside fast in-process suites.
function interleave(items, lanes) {
  const size = Math.ceil(items.length / lanes);
  const out = [];
  for (let i = 0; i < size; i++) {
    for (let lane = 0; lane < lanes; lane++) {
      const idx = lane * size + i;
      if (idx < items.length) out.push(items[idx]);
    }
  }
  return out;
}

const cores = Math.max(2, availableParallelism());
if (process.platform !== "win32") {
  run([`--test-concurrency=${cores}`]);
  process.exit(0);
}

const files = readdirSync(spikeDir, { recursive: true, encoding: "utf8" })
  .map((entry) => entry.replaceAll("\\", "/"))
  .filter((entry) => !entry.startsWith("node_modules/") && /\.test\.(?:ts|mjs)$/.test(entry))
  .map((entry) => posix.normalize(entry))
  .sort();

const parallel = files.filter((file) => !windowsBounded.has(file) && !windowsIsolated.has(file));
const bounded = files.filter((file) => windowsBounded.has(file));
const isolated = files.filter((file) => windowsIsolated.has(file));

const concurrency = Math.min(4, cores);
const scheduled = interleave(parallel, concurrency);

console.log(`[unit-tests] Windows parallel batch: ${scheduled.length} files (concurrency=${concurrency})`);
if (scheduled.length > 0) {
  run([`--test-concurrency=${concurrency}`, ...scheduled]);
}

console.log(`[unit-tests] Windows engine batch: ${bounded.length} files (concurrency=2)`);
if (bounded.length > 0) {
  run(["--test-concurrency=2", ...bounded]);
}

console.log(`[unit-tests] Windows isolated batch: ${isolated.length} files (concurrency=1)`);
if (isolated.length > 0) {
  run(["--test-concurrency=1", ...isolated]);
}
