// Exercise the actual tarball in a clean consumer outside this repository.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const sdk = resolve(import.meta.dirname, "..");
const project = mkdtempSync(join(tmpdir(), "cam-sdk-"));
function run(cwd, ...args) {
  execFileSync(process.execPath, args, { cwd, stdio: "inherit" });
}

try {
  run(sdk, process.env.npm_execpath, "pack", "--offline", "--pack-destination", project);
  const [archive] = readdirSync(project).filter(name => name.endsWith(".tgz"));
  assert.ok(archive);
  writeFileSync(join(project, "package.json"), '{"private":true,"type":"module"}');
  run(project, process.env.npm_execpath, "install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", "./" + archive);
  const installed = join(project, "node_modules/@context-attachment-manager/sdk");
  const manifest = JSON.parse(readFileSync(join(installed, "package.json"), "utf8"));
  assert.deepEqual(manifest.dependencies ?? {}, {});
  assert.deepEqual(readdirSync(installed).sort(), ["LICENSE", "README.md", "dist", "package.json"]);
  for (const file of readdirSync(join(installed, "dist"), { recursive: true, withFileTypes: true })) {
    if (file.isFile()) assert.match(file.name, /\.(js|d\.ts)$/);
  }
  const example = `import { createCAM } from "@context-attachment-manager/sdk";
const cam = createCAM();
const session = cam.session({ tenant: "demo", project: "store", session: "A" });
const tool = session.tool("openai-responses");
if (tool.name !== "cam_view_image") throw new Error("Unexpected tool declaration");
`;
  writeFileSync(join(project, "example.mjs"), example);
  writeFileSync(join(project, "example.mts"), example);
  run(project, "--no-experimental-strip-types", "example.mjs");
  writeFileSync(join(project, "orders.mjs"), readFileSync(join(sdk, "examples", "orders.mjs")));
  run(project, "--no-experimental-strip-types", "orders.mjs");
  run(project, join(sdk, "node_modules/typescript/bin/tsc"), "--strict", "--noEmit", "--module", "NodeNext",
    "--target", "ES2024", "--types", "node", "--typeRoots", join(sdk, "node_modules/@types"), "example.mts");
} finally {
  rmSync(project, { recursive: true, force: true });
}
