// Frozen against both the working tree and the installed 0.20.0 (1343c5a484b3).
// The offline suite needs no installation. A child process owns the synthetic homes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./c0-baseline.ts", import.meta.url));
const report = JSON.parse(execFileSync(process.execPath, [script], { encoding: "utf8", windowsHide: true, timeout: 30000 }));
const rows = Object.fromEntries(report.rows.map((row: { name: string }) => [row.name, row]));

test("C0 retains every original declaration and adds only the public conversation audio reader", () => {
  assert.equal(report.installed, null);
  assert.deepEqual(report.baselineDeclarations.map((d: any) => [d.lang, d.toolsArrayBytes, d.publicArrayBytes, d.sha256]), [
    ["en", 4872, 802, "8465f4f5f70f8d741f2c75c14c651c29e3bf1bd562288eda0aa76ddb77bd6336"],
    ["zh", 4975, 811, "4cf014a0b6edf0f968f96e4ee7f5622044c03843e72d97a64d52adc0bbd489ed"],
  ]);
  for (const [i, d] of report.declarations.entries()) {
    const original = report.baselineDeclarations[i];
    assert.deepEqual(d.names, [...original.names, "cam_read_audio"]);
    assert.deepEqual(d.publicNames, ["cam_view_image", "cam_read_log", "cam_read_audio"]);
    assert(d.toolsArrayBytes > original.toolsArrayBytes);
    assert.equal(d.toolsArrayBytes - original.toolsArrayBytes, d.publicArrayBytes - original.publicArrayBytes);
  }
});

test("C0 HTTP content including every label, tool item, image and audio byte", () => {
  // Compare decoded bodies. The replay independently checks zstd round trips.
  assert.deepEqual(report.rows.map((row: any) => [row.name, row.sha256]), [
    ["empty", "2e9f3051b6bc1c12a5711b7c73d9557fe833813761ec0cfb795d04666409bb21"],
    ["text", "8a03101c07bc74830d12b05c0fcc1ce12751cdcbb0951d7323d26b24a4095168"],
    ["upload", "58e4afaaffa919bf13541be2ec4e1333b4ec70c5cab34f21343a73de12a486e4"],
    ["auto", "33c08c97b1ff59f1a3f153723bd7605b138870d970f4786a5b513470fd6e5655"],
    ["manual", "3f475e6b94e0479b1a65ba473b897110114a4370b5f4ee39cb194a68a85218d8"],
    ["pin", "8b54af182db45efa4ad0aad953c9f750ed00013d61c0933f1599dfcbb12bfec8"],
    ["unpin", "33c08c97b1ff59f1a3f153723bd7605b138870d970f4786a5b513470fd6e5655"],
    ["manual-again", "3f475e6b94e0479b1a65ba473b897110114a4370b5f4ee39cb194a68a85218d8"],
    ["disabled", "fba003900a5bd7cba130c02b0bd62c148fa481bc511656031456d4090c77c50e"],
    ["wav", "bf52cc7a74c8153dfe3ef63446957cb432e0a679fcde6a8cf9c8267624d02827"],
    ["mixed", "7172b390c8795f7e5037e75b204c34d3a415ba8d94d43eb8697414368c965858"],
    ["mixed-later", "589e2f047ee14af2c8d15613e0bb91f2ddd025a0f54efdca92917c3fc7fb4d45"],
  ]);
  assert.deepEqual(report.rows.filter((row: any) => row.unchanged).map((row: any) => row.name), ["empty", "text", "wav"]);
});

test("C0 duplicate occurrences, one-pixel change, manual exclusion, pin and turn disable", () => {
  const all = ["IMG-001", "IMG-002", "IMG-003"];
  assert.deepEqual(rows.upload.order, ["A", "A", "B"]);
  assert.equal(rows.upload.labeled, 3);
  assert.deepEqual(rows.auto.replaced, all);
  assert.deepEqual(rows.manual.replaced, ["IMG-002"]);
  assert.deepEqual(rows.manual.order, ["A", "B"]);
  assert.deepEqual(rows.pin.checked, ["IMG-003"]);
  assert.deepEqual(rows.pin.order, ["B"]);
  assert.equal(rows.unpin.sha256, rows.auto.sha256);
  assert.equal(rows["manual-again"].sha256, rows.manual.sha256);
  assert.deepEqual(rows.disabled.order, rows.upload.order);
});

test("C0 native WAV order survives image omission, managed WS refuses before sending", () => {
  assert.deepEqual(rows.wav.order, ["low", "high"]);
  assert.deepEqual(rows.mixed.order, ["low", "B", "high"]);
  assert.deepEqual(rows["mixed-later"].order, rows.wav.order);
  assert.deepEqual(rows["mixed-later"].replaced, ["IMG-001"]);
  for (const key of ["wav", "mixed", "mixed-later"]) assert.equal(rows[key].ws, "media requires HTTP");
});
