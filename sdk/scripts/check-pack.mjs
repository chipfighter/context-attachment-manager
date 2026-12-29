// Exercise the actual tarball in a clean consumer outside this repository.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const sdk = resolve(import.meta.dirname, "..");
const project = mkdtempSync(join(tmpdir(), "cam-sdk-"));
// Both npm commands run offline and need no existing machine-wide cache.
process.env.npm_config_cache = join(project, "cache");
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
  assert.equal(manifest.version, JSON.parse(readFileSync(join(sdk, "package.json"), "utf8")).version);
  assert.equal(archive, "context-attachment-manager-sdk-" + manifest.version + ".tgz");
  assert.deepEqual(manifest.dependencies ?? {}, {});
  assert.deepEqual(readdirSync(installed).sort(), ["LICENSE", "README.md", "dist", "package.json"]);
  for (const file of readdirSync(join(installed, "dist"), { recursive: true, withFileTypes: true })) {
    if (file.isFile()) assert.match(file.name, /\.(js|d\.ts)$/);
  }
  const example = `import { createCAM, connectProject, ProjectError } from "@context-attachment-manager/sdk";
import { randomBytes } from "node:crypto";
const cam = createCAM();
const session = cam.session({ tenant: "demo", project: "store", session: "A" });
const tool = session.tool("openai-responses");
if (tool.name !== "cam_view_image") throw new Error("Unexpected tool declaration");
try {
  await connectProject({ camRoot: process.cwd(), project: process.cwd(), app: "demo", tenant: "shop",
    session: "A", secret: randomBytes(32) });
  throw new Error("The packed SDK should not include the project bridge");
} catch (error) {
  if (!(error instanceof ProjectError) || error.code !== "bridge") throw error;
}
`;
  writeFileSync(join(project, "example.mjs"), example);
  writeFileSync(join(project, "example.mts"), example + `
import type { ProjectReviewInput, ProjectTurn, SharedReview } from "@context-attachment-manager/sdk";
function review(turn: ProjectTurn, input: ProjectReviewInput): Promise<SharedReview | null> {
  return turn.review(input);
}
`);
  run(project, "--no-experimental-strip-types", "example.mjs");
  writeFileSync(join(project, "screenshots.mjs"), `
import assert from "node:assert/strict";
import { createCAM } from "@context-attachment-manager/sdk";
const session = createCAM().session({ tenant: "demo", project: "store", session: "screens" });
const format = "openai-responses";
const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
const input = [{ role: "user", content: "Inspect the page." }];
const request = { tools: [session.tool(format)], input };
for (let i = 1; i <= 15; i++) {
  const call_id = "screen-" + i;
  input.push({ type: "function_call", call_id, name: "screenshot", arguments: "{}" },
    { type: "function_call_output", call_id, output: [{ type: "input_image", image_url: "data:image/png;base64," + data }] });
  const prepared = session.prepare(format, request);
  assert.equal(prepared.stats.omitted, i === 15 ? 10 : 0);
  if (i === 15) {
    const id = prepared.images[0].id;
    assert.equal(session.fetch([id])[0].data, data);
    assert.equal(session.prepare(format, request, { keep: [id] }).stats.omitted, 0);
    assert.deepEqual(session.prepare(format, request), prepared);
  }
}
`);
  run(project, "--no-experimental-strip-types", "screenshots.mjs");
  writeFileSync(join(project, "orders.mjs"), readFileSync(join(sdk, "examples", "orders.mjs")));
  run(project, "--no-experimental-strip-types", "orders.mjs");
  writeFileSync(join(project, "project.mjs"), readFileSync(join(sdk, "examples", "project.mjs")));
  run(project, "--no-experimental-strip-types", "project.mjs");
  // The published JS calls a separate installed CAM process. Exercise that
  // boundary from the clean consumer without importing SDK sources.
  writeFileSync(join(project, "bridge.mjs"), `
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { pathToFileURL } from "node:url";
import { connectProject } from "@context-attachment-manager/sdk";
import { readApprovedLog, reviewMessage } from "./project.mjs";
const camRoot = process.argv[2], base = realpathSync.native(process.cwd());
const project = join(base, "work"), data = join(base, "private");
mkdirSync(project);
process.env.CAM_DATA_DIR = data;
const { ProjectStore } = await import(pathToFileURL(join(camRoot, "plugin/src/core/project/store.ts")));
const owner = new ProjectStore(data, project, true);
try {
  const source = await owner.upload("test.log", Readable.from([Buffer.from("private\\napproved")]));
  owner.manage({op:"share", id:source.id, sharing:{hosts:["sdk"],limit:{firstLine:2,lastLine:2}}});
  owner.manage({op:"decide",slot:"reference",id:source.id,base:0});
  const options = {camRoot,project,app:"pack",tenant:"one",session:"test",secret:randomBytes(32)};
  const actual = await readApprovedLog(options,
    "turn", async fingerprint=>{
      const [peer] = owner.state().peers;
      assert.equal(peer.fingerprint, fingerprint);
      owner.manage({op:"access",key:peer.key,access:{
        list:["log","image"],read:["log","image"],publish:[],decide:true,review:true,expires:Date.now()+60_000,
      }});
    });
  assert.deepEqual(actual.parts,[{type:"text",text:"approved"}]);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC","base64");
  const image = await owner.upload("draft.png", Readable.from([png]));
  owner.manage({op:"share",id:image.id,sharing:{hosts:["sdk"]}});
  const author = await connectProject(options);
  try {
    const choice = await reviewMessage(author, {turnId:"pick",shown:[image],
      text:"Use the first version. Make the title bigger.",reply:"I fixed the title."});
    assert.equal(choice.pending[0].status,"verify");
  } finally { await author.close(); }
  const reader = await connectProject({...options,session:"resume"});
  try {
    const current = await reviewMessage(reader,{turnId:"status",text:"Which version did we choose?"});
    assert.equal(current.review.id,image.id);
    assert.deepEqual(await buffer(current.original()),png);
    const done = await reviewMessage(reader,{turnId:"accept",text:"The title looks good."});
    assert.deepEqual(done.pending,[]);
    assert.equal(done.review.items[0].status,"done");
  } finally { await reader.close(); }
} finally { owner.close(); }
`);
  run(project, "bridge.mjs", resolve(sdk, ".."));
  run(project, join(sdk, "node_modules/typescript/bin/tsc"), "--strict", "--noEmit", "--module", "NodeNext",
    "--target", "ES2024", "--types", "node", "--typeRoots", join(sdk, "node_modules/@types"), "example.mts");
} finally {
  rmSync(project, { recursive: true, force: true });
}
