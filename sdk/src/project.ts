// Optional same-machine access. The SDK package contains no project database,
// decoder or installer. Only an explicit connection starts the trusted bridge.
import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import {
  ProjectError, type CatalogQuery, type Choice, type Decision, type Listing, type Publication,
  type Rendered, type Revision, type View,
} from "../../plugin/src/core/project/types.ts";
import type { ProjectReviewInput } from "../../plugin/src/core/review/sdk-types.ts";
import type { SharedReview } from "../../plugin/src/core/review/types.ts";

export { ProjectError };
export type { ProjectReviewInput, SharedReview };

/** Host configuration only. Never construct this object from model arguments. */
export type ProjectOptions = {
  /** Absolute path to a trusted CAM checkout or installed plugin directory. */
  camRoot: string;
  /** Absolute path to the project already enabled by its owner. */
  project: string;
  app: string;
  tenant: string;
  session: string;
  /** 32 random bytes, kept stable and private by this application. */
  secret: Uint8Array;
};

export interface ProjectConnection {
  readonly fingerprint: string;
  /** Reuse a host call ID only for transport retries of the same invocation. */
  turn(id: string, callId?: string): ProjectTurn;
  close(): Promise<void>;
}

export interface ProjectTurn {
  list(query?: CatalogQuery): Promise<Listing>;
  read(id: string, view?: View): Promise<Rendered>;
  decide(choice: Choice): Promise<Decision>;
  publish(input: Publication): Promise<Omit<Revision, "sharing">>;
  /** Trusted host hook for a user turn. Never expose it as a model tool. */
  review(input: ProjectReviewInput): Promise<SharedReview | null>;
  /** Private delivery to the host. One active stream per connection. */
  original(id: string): AsyncIterable<Uint8Array>;
}

function identifier(value: string) {
  if (typeof value !== "string" || !value.trim() || value.length > 256 || /[\p{Cc}\p{Cf}]/u.test(value))
    throw new TypeError("Expected a trusted host identifier");
  return value;
}

function bridgePath(camRoot: string) {
  if (!isAbsolute(camRoot)) throw new TypeError("Expected an absolute CAM directory");
  const path = join(camRoot, "src", "project-bridge.ts");
  const checkout = join(camRoot, "plugin", "src", "project-bridge.ts");
  if (existsSync(checkout)) return checkout;
  if (existsSync(path)) return path;
  throw new ProjectError("bridge", "This CAM installation has no project bridge");
}

// Keep host credentials, preloads, debugger flags and provider settings out
// of the worker. It only needs CAM's data location and local decoder lookup.
function environment() {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ["SystemRoot", "PATH", "HOME", "USERPROFILE", "XDG_DATA_HOME", "TEMP", "TMP", "TMPDIR"])
    env[key] = process.env[key];
  if (process.env.CAM_DATA_DIR?.trim()) env.CAM_DATA_DIR = resolve(process.env.CAM_DATA_DIR.trim());
  return env;
}

function channel(script: string) {
  const child = spawn(process.execPath, [script], {
    cwd: dirname(script), windowsHide: true, env: environment(), stdio: ["pipe", "pipe", "ignore"],
  });
  const exited = new Promise<void>(resolve => child.once("close", () => resolve()));
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const replies = lines[Symbol.asyncIterator]();
  let closed = false;
  function stop() {
    closed = true;
    lines.close();
    child.kill();
  }
  child.on("error", stop);
  child.stdin.on("error", stop);
  lines.on("error", stop);
  const unavailable = () => new ProjectError("bridge", "Project connection closed or unavailable");
  let pending = Promise.resolve();

  // Exactly one unanswered line at a time. A failed write or invalid reply
  // invalidates the connection. Never replay a potentially committed change.
  async function request<T>(message: object): Promise<T> {
    if (closed) throw unavailable();
    const line = JSON.stringify(message) + "\n";
    if (Buffer.byteLength(line) > 64 * 1024) throw new RangeError("Project request too large");
    const response = pending.then(async () => {
      if (child.stdin.destroyed) throw unavailable();
      const timeout = setTimeout(stop, 120_000);
      try {
        child.stdin.write(line);
        const reply = await replies.next();
        if (reply.done) throw unavailable();
        const result = JSON.parse(reply.value);
        if (typeof result?.code === "string" && typeof result.message === "string")
          throw new ProjectError(result.code, result.message);
        if (!Object.hasOwn(result, "value")) {
          stop();
          throw unavailable();
        }
        return result.value as T;
      } catch (error) {
        if (error instanceof ProjectError) throw error;
        stop();
        throw unavailable();
      } finally { clearTimeout(timeout); }
    });
    pending = response.then(() => {}, () => {});
    return response;
  }
  async function close() {
    closed = true;
    await pending;
    child.stdin.end();
    await exited;
  }
  return { request, close };
}

export async function connectProject(options: ProjectOptions): Promise<ProjectConnection> {
  const { app, tenant, session, secret, project, camRoot } = options;
  if (!(secret instanceof Uint8Array) || secret.byteLength !== 32)
    throw new TypeError("Expected a 32-byte application secret");
  if (!isAbsolute(project) || /^[\\/]{2}/.test(project) || project.split(/[\\/]/).includes("..") ||
      (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(project)))
    throw new TypeError("Expected an absolute local project directory");
  const actor = createHmac("sha256", secret)
    .update(JSON.stringify(["cam-project-sdk-v1", identifier(app), identifier(tenant)])).digest("hex");
  // Let the store compare this selection to its physical project pin. Resolving
  // links here would hide the alias from that check.
  const hello = { project, actor, session: identifier(session) };
  const { request, close } = channel(bridgePath(camRoot));
  let active = false;
  function turn(id: string, callId?: string): ProjectTurn {
    const turn = identifier(id);
    const call = callId === undefined ? undefined : identifier(callId);
    return {
      list: (query = {}) => request({ turn, action: "list", query }),
      read: (id, view = {}) => request({ turn, call, action: "read", id, view }),
      decide: choice => request({ turn, action: "decide", choice }),
      publish: input => request({ turn, action: "publish", input }),
      review: input => request({ turn, action: "review", input }),
      async *original(id) {
        if (active) throw new ProjectError("busy", "An original is already streaming");
        active = true;
        let stream = "open", paused = false;
        try {
          for (;;) {
            const chunk = await request<string | null>({ turn, action: "read", id, stream });
            if (chunk === null) return;
            stream = "next";
            paused = true;
            yield Buffer.from(chunk, "base64");
            paused = false;
          }
        } finally {
          if (paused)
            await request({ turn, action: "read", id, stream: "close" }).catch(() => {});
          active = false;
        }
      },
    };
  }
  try {
    const fingerprint = await request<string>(hello);
    if (typeof fingerprint !== "string" || !/^[0-9A-F]{16}$/.test(fingerprint))
      throw new ProjectError("bridge", "Incompatible project bridge");
    return { fingerprint, turn, close };
  } catch (error) {
    await close();
    throw error;
  }
}
