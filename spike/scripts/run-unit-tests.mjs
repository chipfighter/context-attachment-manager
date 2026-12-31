// Run all spike unit tests. On Windows, run parallel-safe tests concurrently
// first (interleaved so PowerShell-heavy media/project tests do not pile up on
// every worker at once), then run engine-lifecycle and timing-sensitive tests
// serially so bounded startup timeouts stay reliable.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const spikeDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Tests that spawn detached engines, verify tight process-lifecycle deadlines,
// exercise WMI startup, or assert wall-clock performance margins.
const windowsSerial = new Set([
  "src/engine.test.ts",
  "src/engine-guard.test.ts",
  "src/engine-scope.test.ts",
  "src/engine-stability.test.ts",
  "src/plugin-server.test.ts",
  "src/plugin-server-lifetime.test.ts",
  "src/proxy-http.test.ts",
  "src/proxy-perf.test.ts",
  "src/proxy-recovery.test.ts",
  "src/wmi-start.test.ts",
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
// alphabetically adjacent PowerShell-heavy suites (e.g. media-*, project-*) run
// alongside fast in-process suites instead of piling onto every worker at once.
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

if (process.platform !== "win32") {
  run([]);
  process.exit(0);
}

const files = readdirSync(spikeDir, { recursive: true, encoding: "utf8" })
  .map((entry) => entry.replaceAll("\\", "/"))
  .filter((entry) => !entry.startsWith("node_modules/") && /\.test\.(?:ts|mjs)$/.test(entry))
  .map((entry) => posix.normalize(entry))
  .sort();

const parallel = files.filter((file) => !windowsSerial.has(file));
const serial = files.filter((file) => windowsSerial.has(file));

const concurrency = Math.max(2, Math.min(4, availableParallelism()));
const scheduled = interleave(parallel, concurrency);

console.log(`[unit-tests] Windows parallel batch: ${scheduled.length} files (concurrency=${concurrency})`);
if (scheduled.length > 0) {
  run([`--test-concurrency=${concurrency}`, ...scheduled]);
}

console.log(`[unit-tests] Windows serial batch: ${serial.length} files (concurrency=1)`);
if (serial.length > 0) {
  run(["--test-concurrency=1", ...serial]);
}
