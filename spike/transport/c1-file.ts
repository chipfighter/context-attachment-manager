// C1 fixture only. The harness pins its own temporary directory *before*
// a tool call. Neither a path nor this JSON record grants permission.
// Like astra-studio, accept direct WAV children only. The caller validates PCM.
import { execFileSync } from "node:child_process";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, type BigIntStats } from "node:fs";
import { basename, isAbsolute, join, parse, relative, resolve, sep } from "node:path";

type Json = Record<string, any>;
const windows = process.platform === "win32";
function requireValid(ok: unknown): asserts ok {
  if (!ok) throw Error("C1 source unavailable or changed");
}

// Node lstat alone does not expose every Windows reparse tag. Query the
// attribute explicitly, starting at the drive. No path enters command text.
function localTree(path: string) {
  if (!windows) return;
  const SystemRoot = process.env.SystemRoot;
  requireValid(SystemRoot);
  const script = [
    "$ErrorActionPreference='Stop'",
    "$p=[IO.Path]::GetPathRoot($env:C1_PATH)",
    "if ([IO.DriveInfo]::new($p).DriveType -ne 'Fixed') { exit 1 }",
    "foreach ($part in $env:C1_PATH.Substring($p.Length).Split('\\')) {",
    "  $p=[IO.Path]::Combine($p,$part)",
    "  if ([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint) { exit 1 }",
    "}",
  ].join("\n");
  execFileSync(join(SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { env: { SystemRoot, C1_PATH: path }, stdio: "ignore", windowsHide: true, timeout: 5000 });
}

function directory(work: string) {
  requireValid(typeof work === "string" && isAbsolute(work) && !/^[\\/]{2}/.test(work) &&
    (!windows || /^[A-Za-z]:[\\/]/.test(work)) && !work.split(/[\\/]/).includes(".."));
  const path = resolve(work), drive = parse(path).root;
  requireValid(path !== drive);
  return path;
}

function identity(path: string) {
  let ancestor = parse(path).root;
  for (const part of path.slice(ancestor.length).split(sep).slice(0, -1)) {
    ancestor = join(ancestor, part);
    requireValid(lstatSync(ancestor).isDirectory());
  }
  const root = lstatSync(path, { bigint: true });
  requireValid(root.isDirectory() && root.ino && !relative(path, realpathSync.native(path)));
  return { path, dev: String(root.dev), ino: String(root.ino), born: String(root.birthtimeNs) };
}

export function pinRoot(work: string): Json {
  try {
    const path = directory(work);
    localTree(path);
    return Object.freeze(identity(path));
  } catch { throw Error("C1 root unavailable"); }
}

function version(s: BigIntStats, dev: string) {
  requireValid(s.isFile() && s.nlink === 1n && s.ino && String(s.dev) === dev && s.size > 0n && s.size <= 64n * 1024n * 1024n);
  return [s.dev, s.ino, s.birthtimeNs, s.size, s.ctimeNs, s.mtimeNs].join(":");
}

// This detects observable substitutions and torn reads. Path-based checks
// cannot eliminate a transient swap, enforce a writer lock or prove the
// final OS handle path. No production file permissions are derived here.
export function readPinned(work: string, root: ReturnType<typeof pinRoot>, file: string, afterChunkForTest?: () => void): Buffer {
  try {
    const path = directory(work);
    requireValid(root?.path === path && typeof file === "string" && !/^[\\/]{2}/.test(file));
    const name = basename(file);
    requireValid(/\.wav$/i.test(name) && !/[\\/:*?"<>|\x00-\x1f]/.test(name) &&
      !/^(con|conin\$|conout\$|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *\./i.test(name));
    const source = join(path, name);
    requireValid(file === name || file === "./" + name || file === ".\\" + name || file === source);
    const checkRoot = () => {
      const current = identity(path);
      requireValid(current.dev === root.dev && current.ino === root.ino && current.born === root.born);
    };
    checkRoot();
    localTree(source);
    const checkFile = () => {
      checkRoot();
      const s = lstatSync(source, { bigint: true });
      const key = version(s, root.dev);
      requireValid(!relative(source, realpathSync.native(source)));
      return { key, length: Number(s.size) };
    };
    const { key, length } = checkFile();
    const fd = openSync(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const verify = () => requireValid(version(fstatSync(fd, { bigint: true }), root.dev) === key && checkFile().key === key);
      verify();
      const bytes = Buffer.alloc(length);
      for (let at = 0; at < length;) {
        const n = readSync(fd, bytes, at, Math.min(65536, length - at), at);
        requireValid(n > 0);
        if (!at) afterChunkForTest?.();
        at += n;
      }
      verify();
      const chunk = Buffer.alloc(Math.min(length, 65536));
      for (let at = 0; at < length;) {
        const n = readSync(fd, chunk, 0, Math.min(chunk.length, length - at), at);
        requireValid(n > 0 && chunk.subarray(0, n).equals(bytes.subarray(at, at + n)));
        at += n;
      }
      verify();
      return bytes;
    } finally { closeSync(fd); }
  } catch { throw Error("C1 source unavailable or changed"); }
}
