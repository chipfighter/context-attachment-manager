// A clean headless profile shared by the offline project UI tests.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const root = resolve(import.meta.dirname, "../..");
export async function openBrowser(profile: string, prefix = "project-panel-") {
  const path = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/chromium", "/usr/bin/google-chrome"]
    .find(file => file && existsSync(file));
  assert(path, "Set CHROME_PATH to Chrome or Edge");
  const child = spawn(path, ["--headless=new", "--disable-background-networking", "--disable-component-update",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "--no-first-run", "--no-default-browser-check",
    "--remote-debugging-port=0", "--user-data-dir=" + profile, "about:blank"], {windowsHide:true, stdio:"ignore"});
  const done = once(child,"exit");
  try {
    const portFile = join(profile, "DevToolsActivePort");
    for (let i=0; !existsSync(portFile) && i<200 && child.exitCode === null; i++) await sleep(50);
    const port = parseInt(readFileSync(portFile, "utf8"), 10);
    const tabs = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json() as any[];
    const socket = new WebSocket(tabs.find(t => t.type === "page").webSocketDebuggerUrl);
    await once(socket,"open");
    let id = 0;
    const pending = new Map<number,(data:any)=>void>();
    const errors: string[] = [];
    socket.onmessage = event => {
      const msg = JSON.parse(String(event.data));
      if (msg.method === "Runtime.exceptionThrown") errors.push(msg.params.exceptionDetails.exception.description);
      if (msg.method === "Log.entryAdded" && msg.params.entry.source === "security") errors.push(msg.params.entry.text);
      pending.get(msg.id)?.(msg);
      pending.delete(msg.id);
    };
    const send = (method: string, params = {}) => new Promise<any>((resolve,reject) => {
      pending.set(++id, reply => reply.error ? reject(Error(reply.error.message)) : resolve(reply.result));
      socket.send(JSON.stringify({id,method,params}));
    });
    const evaluate = async (expression: string) => {
      const {result,exceptionDetails} = await send("Runtime.evaluate", {expression, awaitPromise:true, returnByValue:true,userGesture:true});
      if (exceptionDetails) throw Error(result.description);
      return result.value;
    };
    const until = async (expression: string) => {
      for (let i=0; i<150; i++) {
        assert.deepEqual(errors, []);
        if (await evaluate(expression)) return;
        await sleep(40);
      }
      throw Error("Timed out on " + expression + " " + await evaluate("document.body.innerText"));
    };
    const viewport = (width:number,height:number) => send("Emulation.setDeviceMetricsOverride",{width,height,mobile:false,deviceScaleFactor:1});
    const shot = async (name:string) => {
      await evaluate("document.fonts.ready.then(()=>true)");
      await sleep(120);
      assert.equal(await evaluate("document.body.scrollWidth <= innerWidth && [...document.querySelectorAll('dialog[open]')].every(d=>d.scrollWidth<=d.clientWidth)"),true);
      const {data} = await send("Page.captureScreenshot",{format:"png"});
      mkdirSync(join(root,"local"),{recursive:true});
      writeFileSync(join(root,"local",prefix + name + ".png"),Buffer.from(data,"base64"));
    };
    await send("Page.enable");
    await send("Runtime.enable");
    await send("Log.enable");
    return {send, evaluate, until, errors, shot, viewport, async [Symbol.asyncDispose]() {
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
