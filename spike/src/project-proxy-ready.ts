// The synthetic proxy starts in a separate process, using the same module
// tree and readiness budget as the installed engine.
import type { ChildProcess } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { engineHealth, engineStartupMs } from "../../plugin/src/engine.ts";

export async function projectProxyReady(child: ChildProcess, port: number, root: string) {
  const budget = engineStartupMs(), deadline = performance.now() + budget;
  while (child.pid && child.exitCode === null && child.signalCode === null && performance.now() < deadline) {
    if ((await engineHealth(port,400,undefined,root))?.pid === child.pid) return;
    await sleep(100);
  }
  throw Error(`Project proxy exited or did not become ready in ${budget} ms`);
}
