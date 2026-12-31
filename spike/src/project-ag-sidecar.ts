// Only an App launched with this disposable home can mark its sidecar
// ready. The shared driver checks the native project id and LS address too.
import { join } from "node:path";
const [dir] = process.argv.slice(2);
const env = process.env;
if (!dir || dir !== env.USERPROFILE || dir !== env.HOME || env.APPDATA !== join(dir, "roaming") ||
    env.LOCALAPPDATA !== join(dir, "local") || env.GEMINI_HOME !== join(dir, ".gemini") ||
    env.TEMP !== join(dir, "temp") || env.TMP !== join(dir, "temp"))
  throw Error("isolated App environment required");
await import("./ag-sidecar-fixture.ts");
