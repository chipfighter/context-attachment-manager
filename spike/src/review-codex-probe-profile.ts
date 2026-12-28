// A live probe must have its own CLI profile. Never consult the daily
// profile's contents, credentials or sessions, even for a preflight.
import assert from "node:assert/strict";
import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

function inside(parent: string, child: string) {
  const tail = relative(parent, child);
  return !isAbsolute(tail) && tail !== ".." && !tail.startsWith(".." + sep);
}

export function dedicatedHome(path: string | undefined, daily: string[], archived: Set<string>) {
  const reason = "Set CAM_REVIEW_CODEX_HOME to a separate, dedicated, signed-in test directory.";
  assert(path && isAbsolute(path) && !/^[\\/]{2}/.test(path), reason);
  const root = realpathSync.native(path);
  assert(dirname(root) !== root && lstatSync(path).isDirectory(), reason);
  for (const home of daily) {
    const actual = existsSync(home) ? realpathSync.native(home) : resolve(home);
    for (const [a, b] of [[actual, root], [resolve(home), resolve(path)]]) {
      assert(!inside(a, b) && !inside(b, a), reason);
    }
  }
  assert(readdirSync(root, { withFileTypes: true }).every(e => !e.isSymbolicLink()), reason);
  // Check names only. The CLI leaves empty date directories after archiving.
  function check(dir: string, history: boolean, depth: number) {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!history && depth < 3 && entry.isDirectory() && /^\d{2,4}$/.test(entry.name)) {
        check(join(dir, entry.name), false, depth + 1);
      } else assert(history && entry.isFile() && archived.has(entry.name), "Refusing a profile with other sessions.");
    }
  }
  check(join(root, "sessions"), false, 0);
  check(join(root, "archived_sessions"), true, 0);
  return root;
}
