// node spike/src/project-demo.ts [--panel]  ·  No model or installed client.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createReadStream, mkdirSync, mkdtempDisposableSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { systemLang } from "../../plugin/src/core/language.ts";
import { ProjectStore } from "../../plugin/src/core/project/store.ts";
import { ownerTerminal } from "../../plugin/src/project-control.ts";
import { startProjectPanel } from "../../plugin/src/project-panel.ts";
import { connectProject } from "../../sdk/src/index.ts";
import { testImages } from "./testkit.ts";

const zh = systemLang() === "zh";
const t = (cn: string, en: string) => zh ? cn : en;

async function inspect(owner: ProjectStore) {
  const panel = await startProjectPanel(owner);
  const stop = () => { void panel.close(); };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    console.log(t("在浏览器打开下方私密链接，点「对比」和「当前决定」。请勿分享链接或导入个人文件。按 Ctrl+C 清理演示。",
      "Open this private link to compare the versions and check the decision. Keep the link private, use only sample files and press Ctrl+C to clean up."));
    console.log(panel.url);
    await panel.closed;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    await panel.close();
  }
}

async function demo(panel: boolean) {
  // Leave room for the project key and SQLite journal under long Windows temp paths.
  using dir = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-"));
  const project = join(dir.path, "CAM-Demo"), data = join(dir.path, "db");
  mkdirSync(project);
  process.env.CAM_DATA_DIR = data;
  using owner = new ProjectStore(data, project, true);
  const options = { camRoot: join(import.meta.dirname, "../../plugin"), project,
    app: "demo", tenant: "studio", secret: randomBytes(32) };
  const file = "cover.png", path = join(project, file);
  const slot = t("首页主图", "Homepage cover");
  const note = t("上线用蓝色圆形。", "Use the blue circle at launch.");
  const blue = testImages.blueCircle(), red = testImages.redSquare();
  console.log(t("CAM 离线演示 · 同一身份的两个独立 SDK 会话，使用合成图片，不调用模型。",
    "CAM offline demo · Two independent SDK sessions under one identity. Synthetic images, no model calls."));

  writeFileSync(path, blue);
  const first = await owner.upload(file, createReadStream(path));
  const a = await connectProject({ ...options, session: "A" });
  let key: string;
  try {
    const turn = a.turn("review");
    await assert.rejects(turn.list(), { code: "access" });
    const peer = owner.state().peers.find(p => p.fingerprint === a.fingerprint);
    assert.ok(peer && !peer.access);
    key = peer.key;
    owner.manage({ op: "access", key, access: {
      list: ["image"], read: ["image"], publish: [], decide: false, expires: Date.now() + 600_000,
    } });
    owner.manage({ op: "share", id: first.id, sharing: { hosts: ["sdk"] } });
    const [cover] = (await turn.list()).versions;
    assert.ok(cover.readable && cover.version === 1);
    assert.ok((await buffer(turn.original(cover.id))).equals(blue));
    owner.manage({ op: "decide", slot, note, id: cover.id, base: 0 });
    console.log(t("会话 A 获得只读授权。用户选定 cover.png 第 1 版（蓝色圆形）作为首页主图。",
      "Session A received read-only access. The owner chose cover.png v1 (blue circle) for the homepage."));
  } finally { await a.close(); }

  writeFileSync(path, red);
  const draft = await owner.upload(file, createReadStream(path), { asset: first.asset });
  owner.manage({ op: "share", id: draft.id, sharing: { hosts: ["sdk"] } });
  const b = await connectProject({ ...options, session: "B" });
  try {
    assert.equal(b.fingerprint, a.fingerprint);
    const turn = b.turn("handoff");
    const { versions, decisions } = await turn.list();
    const [latest, previous] = versions;
    assert.ok(latest.version === 2 && previous.version === 1 && latest.asset === previous.asset);
    assert.equal(latest.title, previous.title);
    assert.ok((await buffer(turn.original(latest.id))).equals(red));
    console.log(t("同名文件已被红色方块试稿覆盖。新会话 B 看到最新版是第 2 版。",
      "A red square draft replaced the file. New session B sees cover.png v2 as the latest version."));
    const choice = decisions.find(d => d.slot === slot);
    assert.ok(choice && choice.by === "owner" && choice.id === previous.id && choice.note === note);
    const original = await buffer(turn.original(choice.id));
    assert.ok(original.equals(blue));
    console.log(t(`B 查到「${choice.slot}」的备注写着“${choice.note}”\nB 按决定取回第 1 版，${original.length} 字节与蓝色原图完全一致。`,
      `B found the owner's note for “${choice.slot}” — “${choice.note}”\nB retrieved the selected v1. All ${original.length} bytes match the original blue image.`));
    owner.manage({ op: "access", key, access: null });
    await assert.rejects(buffer(turn.original(choice.id)), { code: "access" });
    await assert.rejects(turn.read(choice.id), { code: "access" });
    console.log(t("用户撤销授权后，B 即使知道版本 ID，也无法再从 CAM 读取预览或原件。",
      "After revocation, CAM denied B both the preview and the original, even with the version ID."));
  } finally { await b.close(); }
  if (panel) await inspect(owner);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const panel = args[0] === "--panel";
  if (args.length > 1 || (args.length && !panel)) {
    console.error("node spike/src/project-demo.ts [--panel]");
    process.exitCode = 1;
  } else if (panel && !ownerTerminal(process.env, !!process.stdin.isTTY, !!process.stdout.isTTY)) {
    console.error(t("请在独立交互终端中运行 --panel。", "Run --panel in a separate interactive terminal."));
    process.exitCode = 1;
  } else {
    await demo(panel);
    console.log(t("已清理临时项目和演示图片。", "The temporary project and sample images have been removed."));
  }
}
