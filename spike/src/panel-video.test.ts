// Opt in with CAM_TEST_VIDEO_PANEL=1. Runs the packaged panel in a clean,
// offline Chrome/Edge profile. The bridge is synthetic, MP4s and PNGs are real.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { previewVideo, probeVideo } from "../../plugin/src/core/media/video-decode.ts";
import { makeVideoBank, videoEdges } from "../transport/media-video-fixture.ts";

const enabled = process.env.CAM_TEST_VIDEO_PANEL === "1";
const root = resolve(import.meta.dirname, "../..");

function fixture() {
  const { silent, multi } = videoEdges();
  const items = [makeVideoBank()[0].data, multi, silent];
  const versions = items.map((data, i) => ({
    ...probeVideo(data), file: i === 2 ? "out/silent.mp4" : "out/rain.mp4",
    id: "v" + i, revision: i === 2 ? 1 : i + 1,
    bytes: data.length, at: Date.now() - (3 - i) * 150000,
  }));
  const previews = items.map((source, i) => [0, .9].map(at => {
    const { time, data } = previewVideo(source, at);
    return { id: versions[i].id, time, url: "data:image/png;base64," + data.toString("base64") };
  }));
  return { versions, previews, movie: "data:video/mp4;base64," + silent.toString("base64") };
}

// Only the DevTools endpoint uses loopback. Disable networking for the page.
async function runBrowser(profile: string) {
  const chrome = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/chromium", "/usr/bin/google-chrome"]
    .find(path => path && existsSync(path));
  assert(chrome, "Set CHROME_PATH to Chrome or Edge");
  const child = spawn(chrome, ["--headless=new", "--disable-gpu", "--disable-background-networking",
    "--host-resolver-rules=MAP * ~NOTFOUND", "--disable-component-update", "--no-first-run",
    "--no-default-browser-check", "--remote-debugging-port=0", "--user-data-dir=" + profile, "about:blank"],
  { windowsHide: true, stdio: "ignore" });
  const done = once(child, "exit");
  try {
    const portFile = join(profile, "DevToolsActivePort");
    for (let i = 0; !existsSync(portFile) && i < 200 && child.exitCode === null; i++) await sleep(50);
    const port = parseInt(readFileSync(portFile, "utf8"), 10);
    const tabs = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json() as any[];
    const socket = new WebSocket(tabs.find(tab => tab.type === "page").webSocketDebuggerUrl);
    await once(socket, "open");
    let id = 0;
    const pending = new Map<number, (reply: any) => void>();
    const errors: string[] = [];
    socket.onmessage = event => {
      const msg = JSON.parse(String(event.data));
      if (msg.method === "Runtime.exceptionThrown") errors.push(msg.params.exceptionDetails.exception.description);
      pending.get(msg.id)?.(msg);
      pending.delete(msg.id);
    };
    const send = (method: string, params = {}) => new Promise<any>((resolve, reject) => {
      pending.set(++id, reply => reply.error ? reject(Error(reply.error.message)) : resolve(reply.result));
      socket.send(JSON.stringify({ method, params, id }));
    });
    const evaluate = async (expression: string) => {
      const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture:true });
      if (exceptionDetails) throw Error(result.description);
      return result.value;
    };
    const until = async (condition: string) => {
      for (let i = 0; i < 150; i++) {
        assert.deepEqual(errors, []);
        if (await evaluate(condition)) return;
        await sleep(40);
      }
      throw Error("Timed out waiting for " + condition + " " + await evaluate("document.body.innerText"));
    };
    await send("Page.enable");
    await send("Runtime.enable");
    await send("Network.emulateNetworkConditions", {offline:true, latency:0, downloadThroughput:0, uploadThroughput:0});
    return { send, evaluate, until, errors, async [Symbol.asyncDispose]() {
      await send("Browser.close");
      socket.close();
      await done;
    }};
  } catch (error) {
    child.kill();
    await done;
    throw error;
  }
}

test("video review is opt-in and thread-local, seeks both cuts, and discards stale replies", { skip: !enabled, timeout: 90000 }, async t => {
  const bank = fixture();
  const profile = mkdtempSync(join(tmpdir(), "cam-panel-"));
  // Chrome's Windows profile can contain read-only files and short-lived
  // locks. The async remover handles these per file after Browser.close.
  t.after(() => rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }));
  await using browser = await runBrowser(profile);
  const { send, evaluate, until } = browser;
  const viewport = (width: number, height: number) => send("Emulation.setDeviceMetricsOverride", {width, height, deviceScaleFactor:1, mobile:false});
  const screenshot = async (name: string) => {
    await evaluate("document.fonts.ready.then(() => true)");
    await sleep(200); // End the theme transition on header buttons.
    assert.equal(await evaluate("videoDialog.scrollWidth <= videoDialog.clientWidth && document.body.scrollWidth <= innerWidth"), true);
    const { data } = await send("Page.captureScreenshot", { format:"png" });
    mkdirSync(join(root, "local"), {recursive:true});
    writeFileSync(join(root, "local/video-panel-" + name + ".png"), Buffer.from(data, "base64"));
  };
  await viewport(820, 740);
  await send("Page.addScriptToEvaluateOnNewDocument", {source: "window.bank=" + JSON.stringify(bank) + ";" + `
    const state = { title: "雨夜剪辑", threadId: "01a00000-bbbb-7000-8000-000000000000", images: [], started: true };
    const tell = data => dispatchEvent(new MessageEvent("message", {data}));
    const notify = () => tell({ method:"ui/notifications/tool-result", params:{ structuredContent:state }});
    const theme = (locale, theme) => tell({ method:"ui/notifications/host-context-changed", params:{ locale, theme } });
    let calls = [], deny = false, delayed = [], count = 0, badMovie = false;
    window.postMessage = ({id, method, params}) => {
      const reply = result => tell({id, result});
      if (method === "ui/initialize") return reply({hostContext:{locale:"zh-CN", theme:"light"}});
      if (method !== "tools/call") return;
      if (params.name === "cam_panel") return reply({structuredContent:{...state}});
      if (params.name !== "cam_video_panel") throw Error("Unexpected tool " + params.name);
      const a = params.arguments;
      calls.push(a);
      const video = data => reply({_meta:{video:data}});
      const fail = reason => reply({isError:true, _meta:{video:{reason}}});
      if (deny) return fail("denied");
      if (a.action === "preview") {
        if (a.time === .5) return delayed.push(() => fail("changed"));
        return video(bank.previews[Number(a.id.slice(1))][a.time ? 1 : 0]);
      }
      if (a.action === "play") return video({id:a.id, url:badMovie ? "data:video/mp4;base64,AA==" : bank.movie});
      if (a.action === "capture") {
        if (a.file === "bad.mp4") return fail("unsupported");
        count = 3;
      }
      const versions = bank.versions.slice(0,count);
      video({active:true, versions, bytes:versions.reduce((n,v)=>n+v.bytes,0)});
    };
    const change = (el, value, event = "change") => { el.value = value; el.dispatchEvent(new Event(event)); };
  `});
  await send("Page.navigate", {url:pathToFileURL(join(root,"plugin/src/panel/panel.html")).href});
  await until("document.readyState === 'complete' && !!document.getElementById('videoOpen')");
  assert.equal(await evaluate("notify(); videoOpen.hidden"), true);
  assert.equal(await evaluate("state.videoPanel=true; notify(); !videoOpen.hidden && calls.length === 0"), true);
  const ready = "videoFrames.querySelectorAll('img').length === 2";
  await evaluate("videoOpen.click()");
  await until("!videoForm.hidden && videoReview.hidden");
  await evaluate("videoPath.value='out/rain.mp4'; videoSave.click()");
  await until(ready);
  assert.equal(await evaluate("calls[1].action === 'capture' && calls[1].file === 'out/rain.mp4'"), true);
  await evaluate("change(videoSecond,0.5)");
  await until("delayed.length === 2");
  await evaluate("change(videoRange,0.95,'input')");
  await sleep(300);
  assert.equal(await evaluate("calls.at(-1).time"), .5);
  await evaluate("delayed.forEach(f=>f())");
  await until(ready);
  assert.deepEqual(await evaluate("calls.slice(-2).map(a=>[a.action,a.id,a.time])"), [["preview","v0",.95],["preview","v1",.95]]);
  assert.equal(await evaluate("videoMessage.hidden && videoFrames.innerText.includes('0.9 秒')"), true);
  await screenshot("light");
  await viewport(390, 740);
  await evaluate("theme('zh-CN','dark')");
  await screenshot("dark");
  await evaluate("videoFrames.querySelectorAll('summary')[1].click()");
  assert.match(await evaluate("videoFrames.innerText"), /24000 Hz · 0–2 秒/);
  await evaluate("videoFrames.querySelector('.video-frame').click()");
  await until("videoPlayer.open && !!videoMedia.querySelector('img')");
  await evaluate("videoBack.click(); videoSingle.click()");
  await until("videoFrames.querySelectorAll('img').length===1");
  await evaluate("videoCompare.click()");
  await until(ready);
  await evaluate("change(videoFrames.querySelector('select'),'v1')");
  await until(ready);
  assert.deepEqual(await evaluate("calls.slice(-2).map(a=>a.id)"), ["v1","v0"]);
  await viewport(320, 680);
  await evaluate("theme('en-US','light')");
  await until(ready);
  await screenshot("en");
  await evaluate("change(videoFile,'out/silent.mp4')");
  await until("videoFrames.innerText.includes('Silent') && !!videoFrames.querySelector('img')");
  assert.equal(await evaluate("calls.some(a=>a.action==='play')"), false);
  await evaluate("videoFrames.querySelector('.video-action').click()");
  await until("videoPlayer.open && videoMedia.querySelector('video')?.readyState >= 2");
  await evaluate("videoMedia.querySelector('video').play()");
  await until("videoMedia.querySelector('video').currentTime > .25");
  await evaluate("videoMedia.querySelector('video').pause(); videoMedia.querySelector('video').currentTime = .91");
  await until("!videoMedia.querySelector('video').seeking");
  await screenshot("play");
  await evaluate("videoBack.click(); badMovie=true; videoFrames.querySelector('.video-action').click()");
  await until("!videoPlayer.open && videoMessage.innerText.includes('cannot play') && !!videoFrames.querySelector('img')");
  await evaluate("videoPath.value='bad.mp4'; videoSave.click()");
  await until("videoMessage.innerText.includes('Cannot decode')");
  await evaluate("videoPath.value='out/silent.mp4'; videoSave.click()");
  await until("videoMessage.innerText.includes('File unchanged')");
  await evaluate("deny=true; change(videoSecond,0.7)");
  await until("!videoGrant.hidden && !videoFrames.children.length && !videoMedia.children.length");
  await evaluate("theme('ja-JP','dark'); videoReload.click()");
  await until("!videoGrant.hidden && !videoFrames.children.length && !videoMedia.children.length");
  await screenshot("grant");
  assert.equal(await evaluate("videoCommand.textContent === 'cam video grant ' + state.threadId"), true);
  await evaluate("deny=false; videoReload.click()");
  await until(ready);
  await evaluate("state.threadId='0000'; notify()");
  await until("!videoDialog.open && !videoFrames.children.length && videoPath.value===''");
  assert.deepEqual(browser.errors, []);
});
