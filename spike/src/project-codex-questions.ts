// The publishing agent runs in the SDK's own bridge process. Neither the
// selection nor the randomized media answers appear in the user's questions.
import assert from "node:assert/strict";
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { connectProject } from "../../sdk/src/project.ts";
import type { ProjectStore } from "../../plugin/src/core/project/store.ts";
import { sample } from "../transport/astra-clips.ts";
import { CORNER_IMAGES } from "./testkit.ts";
import { hash } from "./project-codex-host.ts";

export async function prepareQuestions(dir: string, store: ProjectStore) {
  const project = join(dir, "project"), inbox = join(project, "CAM-Inbox");
  mkdirSync(inbox);
  store.manage({ op: "inbox", enabled: true });
  const config = { camRoot: resolve(import.meta.dirname, "../.."), app: "proofs", tenant: "studio", project, secret: randomBytes(32) };
  async function connect() {
    const previous = process.env.CAM_DATA_DIR;
    process.env.CAM_DATA_DIR = join(dir, "engine");
    try { return await connectProject({ ...config, session: randomUUID() }); }
    finally {
      if (previous === undefined) delete process.env.CAM_DATA_DIR;
      else process.env.CAM_DATA_DIR = previous;
    }
  }
  const client = await connect();
  const covers: { id: string; title: string; version: number; detail: string; digest: string }[] = [];
  const clip = sample();
  let audio = "";
  try {
    const editor = client.turn(randomUUID());
    await assert.rejects(editor.list(), { code: "access" });
    const pending = store.state().peers.find(p => p.host === "sdk" && p.fingerprint === client.fingerprint);
    assert(pending && !pending.access);
    store.manage({ op: "access", key: pending.key, access: { list: ["image", "audio"], read: ["image", "audio"],
      publish: ["image", "audio"], decide: true, expires: Date.now() + 1_800_000 } });
    const designs = [
      ["a.png", "bottom right, black 7"], ["b.png", "top left, green 3"], ["c.png", "top right, orange 5"],
    ];
    let asset: string | undefined;
    const file = "cover.png";
    for (const title of ["Cover · Trio", "Cover · Echo", "Cover · Delta"]) {
      const [design, detail] = designs.splice(randomInt(designs.length), 1)[0];
      const image = CORNER_IMAGES[design]();
      writeFileSync(join(inbox, file), image);
      const revision = await editor.publish({ file, title, ...(asset ? { asset } : {}) });
      asset = revision.asset;
      covers.push({ id: revision.id, version: revision.version, title, detail, digest: hash(image.toString("base64")) });
    }
    writeFileSync(join(inbox, "chime.wav"), Buffer.from(clip.data, "base64"));
    audio = (await editor.publish({ file: "chime.wav", title: "提示音 Chime" })).id;
  } finally { await client.close(); }

  // Neither approved version is the latest upload. Each fresh desktop
  // thread must distinguish the decision from the catalog's sort order.
  const first = randomInt(2);
  async function choose(index: number) {
    const next = covers[index];
    const publisher = await connect();
    try {
      const turn = publisher.turn(randomUUID());
      const slot = "封面 Cover";
      const prior = (await turn.list()).decisions.find(d => d.slot === slot);
      const result = await turn.decide({ slot, base: prior?.revision ?? 0, id: next.id });
      assert(result.id === next.id && result.by === "sdk");
      return { ...next, revision: result.revision, by: result.by };
    } finally { await publisher.close(); }
  }
  const expected = { audio, digest: hash(clip.data), count: clip.count, pitch: clip.rising ? "higher" : "lower" };
  return { choose, first, covers, expected };
}

export const questions = {
  zh: [
    "这个项目和其他 Agent 共享的封面最后选了哪版？",
    "帮我核对一下这版封面，哪个角落有个小数字？它是什么颜色，写的是几？",
    "再听一下项目里共享的提示音，有几声？最后一声比第一声高还是低？",
    "另一个 Agent 刚改了这个项目的封面定稿。现在选的是哪一版？",
  ],
  en: [
    "Which version of the cover did we settle on for this project with the other agents?",
    "Could you check that cover for me? Which corner has a small digit, what color is it, and what does it say?",
    "Can you listen to the shared notification sound for this project? How many beeps are there, and is the last one higher or lower than the first?",
    "Another agent just changed the cover selection for this project. Which version are we going with now?",
  ],
} as const;
