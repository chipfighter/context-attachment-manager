// Keep navigation, script examples and source comments usable after directory moves.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import test from "node:test";

const root = resolve(import.meta.dirname, "../..");
const read = (file: string) => readFileSync(join(root, file), "utf8");
const files = (dir: string) => readdirSync(join(root, dir), { recursive: true, encoding: "utf8" })
  .map(name => dir + "/" + name.replaceAll("\\", "/"));

// The guides use inline links, explicit HTML anchors and simple Markdown headings.
function anchors(body: string): Set<string> {
  const ids = new Set<string>();
  for (const [, id] of body.matchAll(/<a\s+(?:name|id)="([^"]+)"/gi)) ids.add(id);
  for (const [, title] of body.matchAll(/^#{1,6} +(.+)$/gm))
    ids.add(title.trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, "").replaceAll(" ", "-"));
  return ids;
}

const knownAnchors = new Map<string, Set<string>>();
function check(file: string, target: string, base = posix.dirname(file)): string[] {
  if (/^(?:[a-z]+:|\/\/)/i.test(target)) return [];
  const [path, id] = target.split("#");
  const dest = path ? posix.join(base, decodeURIComponent(path)) : file;
  if (dest.startsWith("../") || !existsSync(join(root, dest))) return [file + " -> " + target];
  if (id && dest.endsWith(".md")) {
    if (!knownAnchors.has(dest)) knownAnchors.set(dest, anchors(read(dest)));
    if (!knownAnchors.get(dest)!.has(decodeURIComponent(id))) return [file + " -> " + target];
  }
  return [];
}

test("local documentation links and runnable spike paths resolve", () => {
  const docs = [
    ...readdirSync(root).filter(name => /^(?:[A-Z_]+)\.md$/.test(name)),
    "spike/README.md", "sdk/README.md", ...files("docs"), ...files("eval"),
  ].filter(file => file.endsWith(".md"));
  const errors: string[] = [];
  for (const file of docs) {
    const body = read(file);
    const prose = body.replace(/^```[^\n]*\n[\s\S]*?^```/gm, "").replace(/`[^`\n]*`/g, "");
    for (const [, target] of prose.matchAll(/\]\(([^\s)]+)\)/g)) errors.push(...check(file, target));
    // Old task logs name files as they were at the time. Only current examples must run.
    if (file.startsWith("docs/history/") || file.startsWith("eval/archive/") || file === "CHANGELOG.md") continue;
    for (const [path] of body.matchAll(/\bspike\/[\w/-]+[\w.-]*\.ts\b/g))
      if (!existsSync(join(root, path))) errors.push(file + " -> " + path);
  }
  assert.deepEqual(errors, []);
});

test("version plans are discoverable from the maintenance guide or history index", () => {
  for (const dir of ["docs", "docs/history"]) {
    const index = read(dir + "/README.md");
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^v\d+\./.test(entry.name)) continue;
      assert.ok(index.includes("](" + entry.name + "/plan.md)"), dir + "/" + entry.name);
    }
  }
});

test("source references point to existing design sections and archived notes", () => {
  const errors: string[] = [];
  for (const dir of ["plugin/src", "spike/src", "spike/scripts", "spike/transport", "hooks", ".github/workflows"]) {
    for (const file of files(dir).filter(name => /\.(?:ts|js|html|yml)$/.test(name))) {
      for (const [path] of read(file).matchAll(/\bdocs\/[\w./-]+\.md(?:#[\w-]+)?/g))
        errors.push(...check(file, path, ""));
    }
  }
  assert.deepEqual(errors, []);
});
