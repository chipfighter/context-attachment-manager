// Synthetic order details. Only capturePages starts a browser. Keep the returned
// records in the evaluator, and give the model just the individual PNGs.
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { decodePng } from "../../plugin/src/core/png.ts";
import { png } from "./testkit.ts";

const cities = ["Salem", "Bend", "Albany", "Eugene", "Ashland", "Portland"];
const skus = ["FK-218-S", "FK-218-M", "FK-281-S", "FK-281-M"];
const statuses = ["Picking", "Packing", "Picked", "Packed"];
type Order = { order: string; pin: string; city: string; status: string; sku: string };

// Each pair differs only in the last order digit and the PIN. Each block of
// eight includes two same-color status pairs. Separate seeds for PINs and
// visible order fields keep the PIN independent of the question's clues.
export function pageFacts(count: number, seed: number): Order[] {
  const groups = cities.flatMap(city => skus.map(sku => ({ city, sku })));
  if (!Number.isSafeInteger(seed)) throw new RangeError("Expected an integer seed");
  if (!Number.isInteger(count) || count < 1 || count > groups.length * statuses.length * 2) {
    throw new RangeError("Expected 1–192 pages");
  }
  const draw = (key: string, limit: number) =>
    createHash("sha256").update(`${seed}/${key}`).digest().readUInt32BE() % limit;
  for (let i = groups.length - 1; i > 0; --i) {
    const j = draw(`group:${i}`, i + 1);
    [groups[i], groups[j]] = [groups[j], groups[i]];
  }
  const start = draw("start", 900);
  const rows = groups.flatMap(({ city, sku }, g) => statuses.flatMap((status, s) => {
    const pair = g * statuses.length + s;
    const prefix = 4100 + ((start + pair * 37) % 900);
    const last = draw(`order:${pair}`, 10);
    return [last, (last + 1) % 10].map(digit =>
      ({ city, sku, status, order: `FL-${prefix}${digit}` }));
  }));
  // Exclude visible four-digit decoys and even embedded order substrings.
  const used = new Set(["2026", "4038", "4083"]);
  for (const { order } of rows) {
    used.add(order.slice(-4));
    used.add(order.slice(-5, -1));
  }
  return rows.slice(0, count).map((row, i) => {
    let pin: string;
    let attempt = 0;
    do { pin = String(1000 + draw(`pin:${i}:${attempt++}`, 9000)); } while (used.has(pin));
    used.add(pin);
    return { ...row, pin };
  });
}

export function revisionFacts(count: number, seed: number): Order[] {
  if (count !== 24) throw new RangeError("The revision study needs three batches of eight");
  const rows = pageFacts(count, seed);
  for (const i of [10, 20]) rows[i] = { ...rows[1], pin: rows[i].pin };
  return rows;
}

const width = 920, height = 568;
const style = `
*{box-sizing:border-box}
body{margin:0;color:#202d32;background:#f4f6f6;font:14px/1.4 "Segoe UI",Arial,sans-serif;font-variant-numeric:tabular-nums}
article{width:${width}px;height:${height}px;overflow:hidden}
nav,header,section,footer,.row,.item,.brand{display:flex;align-items:center}
nav{background:#173839;color:#c5d6d5;height:54px;padding:0 30px;gap:26px;font-weight:500}
.brand{gap:8px;font-size:19px;color:white;letter-spacing:-.5px;font-weight:700;margin-right:12px}
nav strong{height:54px;line-height:54px;border-bottom:3px solid #90dfbc;color:white}
.avatar{border-radius:50%;color:#22423f;background:#cae9dd;font-size:12px;font-weight:700;padding:6px}
.end{margin-left:auto}
main{padding:0 30px}
header{height:92px;gap:12px}
h1{margin:0;font-size:24px;letter-spacing:-.6px}
small,.muted{color:#5b6a70}
small{font-size:13px}
.button{background:#fff;border:1px solid #cfd8d8;border-radius:7px;font-weight:600;padding:8px 15px}
.primary{background:#166554;color:white;border-color:#166554}
section{gap:16px;align-items:stretch}
.card{background:white;border-radius:12px;border:1px solid #dce3e4;box-shadow:0 2px 3px #1c354509;overflow:hidden}
.items{flex:1}
aside{width:300px}
h2{margin:0;font-size:16px;letter-spacing:-.2px}
.row{justify-content:space-between}
.top{padding:0 20px;height:54px;border-bottom:1px solid #e5eaeb}
.pill{font-size:13px;font-weight:600;padding:3px 10px;border-radius:16px;background:#dbf4ea;color:#08624b}
.pill:before{content:"";display:inline-block;margin:0 6px 2px 0;width:7px;height:7px;background:currentColor;border-radius:50%}
.pending{background:#fff0cc;color:#8c510a}
.item{height:83px;gap:14px;margin:0 20px;border-bottom:1px solid #e5eaeb}
.item b{display:block;margin-bottom:3px;font-size:15px}
.item svg{border-radius:8px}
.amount{width:75px;text-align:right;font-weight:600}
.totals{padding:10px 20px;line-height:27px}
.total{font-size:16px;font-weight:600;border-top:1px solid #e5eaeb;margin-top:7px;padding-top:7px}
.payment{padding:0 20px;height:50px;background:#f8faf9;border-top:1px solid #e5eaeb;gap:10px}
.visa{font:bold italic 12px Arial;color:#284591;background:white;padding:3px 6px;border-radius:4px;border:1px solid #dfe5e5}
.details{padding:16px 20px;line-height:23px}
.details b{font-size:15px}
.ship{border-block:1px solid #e5eaeb;padding:11px 0;margin:13px 0;line-height:28px}
footer{margin:0 20px;padding-top:12px;border-top:1px dashed #c8d2d1}
.pin{font-size:19px;font-weight:650;letter-spacing:2px}
`;

// Inline product illustrations keep the render independent of network and files.
const gradients = `<svg width="0" height="0" style="position:absolute">
  <defs><linearGradient id="steel"><stop stop-color="#293d38"/><stop offset=".35" stop-color="#759589"/>
  <stop offset=".75" stop-color="#42665c"/><stop offset="1" stop-color="#29423a"/></linearGradient></defs></svg>`;
const flask = `<svg width="54" height="54" viewBox="0 0 54 54">
  <rect width="54" height="54" fill="#e4ebe7"/><ellipse cx="27" cy="47" rx="13" ry="2" fill="#c1cfc7"/>
  <path fill="url(#steel)" d="M21 11h12v4q4 2 4 6v22q0 4-4 4H21q-4 0-4-4V21q0-4 4-6Z"/>
  <rect x="20" y="6" width="14" height="7" rx="2" fill="#253531"/><path d="M21 14h12" stroke="#999d91" stroke-width="2"/>
  <path d="M23 36l4-5 4 5" fill="none" stroke="#cee2d8" stroke-width="1.5"/></svg>`;
const pouch = `<svg width="54" height="54" viewBox="0 0 54 54">
  <rect width="54" height="54" fill="#f2ebe1"/><g transform="rotate(-12 27 27)">
  <rect x="7" y="16" width="40" height="26" rx="5" fill="#cbbca7"/>
  <rect x="7" y="14" width="40" height="26" rx="5" fill="#d39754"/>
  <path d="M8 20h38" stroke="#754723" stroke-width="2"/><path d="M12 20v6" stroke="#453d34" stroke-width="3"/>
  <rect x="30" y="27" width="12" height="7" rx="1" fill="#fff1cc"/></g></svg>`;

function render({ order, pin, city, status, sku }: Order): string {
  const express = sku.endsWith("M");
  const shipping = express ? "8.40" : "4.80";
  return `<article>
    <nav><div class="brand"><svg width="26" height="26" viewBox="0 0 26 26">
      <path d="M1 20L10 4H17L8 20ZM11 20L18 8L25 20Z" fill="#91e0b8"/></svg>Fieldline</div>
      Overview <strong>Orders</strong> <span>Products</span> Customers
      <svg class="end" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2">
        <circle cx="8" cy="8" r="6"/><path d="M13 13l5 5"/></svg><span class="avatar">JL</span></nav>
    <main>
      <header><div><h1>Order #${order}</h1><small>Dec 14, 2026 at 10:38 AM &nbsp;·&nbsp; Online store</small></div>
        <span class="button end">Print invoice</span><span class="button primary">Create label</span></header>
      <section><div class="card items">
        <div class="row top"><h2>Order items</h2><small>3 units</small></div>
        <div class="item">${flask}<div><b>Trail insulated flask</b><small>Juniper &nbsp;·&nbsp; SKU ${sku}</small></div>
          <span class="end muted">$32.00 × 2</span><span class="amount">$64.00</span></div>
        <div class="item">${pouch}<div><b>Canvas zip pouch</b><small>Ochre &nbsp;·&nbsp; SKU ZP-128-S</small></div>
          <span class="end muted">$16.00 × 1</span><span class="amount">$16.00</span></div>
        <div class="totals"><div class="row"><span class="muted">Subtotal</span>$80.00</div>
          <div class="row"><span class="muted">Shipping</span>$${shipping}</div>
          <div class="row total"><span>Total</span> $${express ? "88.40" : "84.80"}</div></div>
        <div class="row payment"><span class="visa">VISA</span>Card ending in ${sku.includes("218") ? "4038" : "4083"}
          <span class="pill end">Paid</span></div>
      </div>
      <aside class="card">
        <div class="row top"><h2>Fulfillment</h2><span class="pill ${status.endsWith("ing") ? "pending" : ""}">${status}</span></div>
        <div class="details"><small>Ship to</small><br><b>Alex Morgan</b><br>184 Alder Lane<br>${city}, OR<br>United States
          <div class="ship"><div class="row"><span class="muted">Service</span>${express ? "Express" : "Standard"}</div>
            <div class="row"><span class="muted">Warehouse</span>North dock</div>
            <div class="row"><span class="muted">Ship by</span>Dec 16, 2026</div></div>
        </div>
        <footer>Dispatch PIN <span class="end pin">${pin}</span></footer>
      </aside></section>
    </main></article>`;
}

function browser(): string {
  if (process.env.CAM_BROWSER) return process.env.CAM_BROWSER;
  if (process.platform === "win32") {
    for (const root of [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA]) {
      if (!root) continue;
      for (const app of ["Google/Chrome/Application/chrome.exe", "Microsoft/Edge/Application/msedge.exe"]) {
        const file = join(root, app);
        if (existsSync(file)) return file;
      }
    }
  }
  return "google-chrome";
}

export async function capturePages(dir: string, count: number, seed: number, revisions = false): Promise<Array<Order & { path: string }>> {
  const rows = revisions ? revisionFacts(count, seed) : pageFacts(count, seed);
  const out = resolve(dir);
  await mkdir(out, { recursive: true });
  const work = await mkdtemp(join(out, ".render-"));
  const result: Array<Order & { path: string }> = [];
  try {
    // Render a short strip per launch, then re-encode crops as pixel-only PNGs.
    const html = join(work, "orders.html");
    for (let offset = 0; offset < count; offset += 10) {
      const batch = rows.slice(offset, offset + 10);
      const strip = join(work, `strip-${offset}.png`);
      await writeFile(html, `<!doctype html><meta charset="utf-8"><style>${style}</style>
        ${gradients}${batch.map(render).join("")}`);
      await promisify(execFile)(browser(), [
        "--headless=new", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1",
        "--disable-background-networking", "--disable-component-update", "--no-first-run",
        "--no-default-browser-check", "--host-resolver-rules=MAP * ~NOTFOUND",
        `--user-data-dir=${join(work, "profile")}`, `--window-size=${width},${height * batch.length}`,
        `--screenshot=${strip}`, pathToFileURL(html).href,
      ], { windowsHide: true, timeout: 60_000 });
      const image = decodePng(await readFile(strip));
      if (image.width !== width || image.height !== height * batch.length) throw new Error("Unexpected capture dimensions");
      for (const [index, row] of batch.entries()) {
        const bytes = png(width, height, (x, y) => {
          const p = ((index * height + y) * width + x) * 4;
          return [image.pixels[p], image.pixels[p + 1], image.pixels[p + 2]];
        });
        // Even a coincidental PIN in a filename would be a bad clue.
        const name = Array.from(randomBytes(20), byte => String.fromCharCode(97 + byte % 26)).join("");
        const path = join(out, name + ".png");
        await writeFile(path, bytes, { flag: "wx" });
        result.push({ ...row, path });
      }
    }
    return result;
  } finally {
    await rm(work, { recursive: true, force: true, maxRetries: 4 });
  }
}
