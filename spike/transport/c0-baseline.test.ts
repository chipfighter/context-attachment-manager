// Freeze both the original 0.20.0 (1343c5a484b3) and the current wire format.
// The offline suite needs no installation. A child process owns the synthetic homes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./c0-baseline.ts", import.meta.url));
const report = JSON.parse(execFileSync(process.execPath, [script], { encoding: "utf8", windowsHide: true, timeout: 30000 }));
const rows = Object.fromEntries(report.rows.map((row: { name: string }) => [row.name, row]));

test("C0 preserves reader declarations and the new project control is app-only", () => {
  assert.equal(report.installed, null);
  const snapshot = (d: any) => [d.lang, d.toolsArrayBytes, d.publicArrayBytes, d.sha256];
  assert.deepEqual(report.baselineDeclarations.map(snapshot), [
    ["en", 4872, 802, "8465f4f5f70f8d741f2c75c14c651c29e3bf1bd562288eda0aa76ddb77bd6336"],
    ["zh", 4975, 811, "4cf014a0b6edf0f968f96e4ee7f5622044c03843e72d97a64d52adc0bbd489ed"],
  ]);
  assert.deepEqual(report.beforeProjectPanel.map(snapshot), [
    ["en", 5841, 1771, "abbbac96e79b978d4e971c0926252110e48b5ffb1320ee058d499bebaad78192"],
    ["zh", 5921, 1757, "273208677f9535c69dfc4e9a86c288401a174e04078c499286f465f0b0654c35"],
  ]);
  assert.deepEqual(report.beforeBatching.map(snapshot), [
    ["en", 6199, 1771, "d000a0dafc2da9386924af0d8708a575f7f957e7ed3817e0cba25689f213f5ff"],
    ["zh", 6269, 1757, "a0a2473f15228d19ef64f18844f646b72ff680c11254f2433694bf581752280e"],
  ]);
  assert.deepEqual(report.declarations.map(snapshot), [
    ["en", 6343, 1915, "e8d4634a9ee83f9a0f392cdfd30e95e496e881cd39c315fe05e89394620301fe"],
    ["zh", 6381, 1869, "cf9621c207de0a09d2c6425a8569912e21ecedd3d755d782ff27d3740dd8f0be"],
  ]);
  for (const [i, d] of report.beforeProjectPanel.entries()) {
    const today = report.beforeBatching[i];
    const batching = report.declarations[i];
    assert.deepEqual(batching.names, today.names);
    assert.deepEqual(batching.publicNames, today.publicNames);
    assert.equal(batching.toolsArrayBytes - today.toolsArrayBytes, batching.publicArrayBytes - today.publicArrayBytes);
    assert.deepEqual(today.names.filter((name: string) => name !== "cam_panel_project"), d.names);
    assert.deepEqual(today.publicNames, d.publicNames);
    assert.equal(today.publicArrayBytes, d.publicArrayBytes);
    assert.equal(today.toolsArrayBytes - d.toolsArrayBytes, i === 0 ? 358 : 348);
    const original = report.baselineDeclarations[i];
    assert.deepEqual(d.names, [...original.names, "cam_read_audio"]);
    assert.deepEqual(d.publicNames, ["cam_view_image", "cam_read_log", "cam_read_audio"]);
    assert(d.toolsArrayBytes > original.toolsArrayBytes);
    assert.equal(d.toolsArrayBytes - original.toolsArrayBytes, d.publicArrayBytes - original.publicArrayBytes);
  }
});

test("C0 HTTP content including every label, tool item, image and audio byte", () => {
  // Compare decoded bodies. The replay independently checks zstd round trips.
  assert.deepEqual(report.rows.map((row: any) => [row.name, row.baselineSha256]), [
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
  const changed = report.rows.filter((row: any) => row.sha256 !== row.baselineSha256);
  assert.deepEqual(changed.map((row: any) => [row.name, row.beforeBatchSha256]), [
    ["upload", "f57d481b8193919c7ded0d5746b0c2a0d8fe54b715e4702379b0273ce96df24a"],
    ["auto", "9f25fe290bf166a2cd4c4057b8ebe6f4b370e08890e828272a8aca537fc2179b"],
    ["pin", "7f8498f5349517519caee4773a84249f20f97ca198beb380b5f38465f3dfb40c"],
    ["unpin", "9f25fe290bf166a2cd4c4057b8ebe6f4b370e08890e828272a8aca537fc2179b"],
    ["disabled", rows.disabled.baselineSha256],
    ["mixed", "e87631e14e7f1704a8400e9a33b673c176cf481c6e2e451e0cd1e4adfbe41c0c"],
    ["mixed-later", "316d83cdfa03de9dc278f1b4db78aef57d1e8fe9ccc18938db457dc81bb42864"],
  ]);
  assert.deepEqual(changed.map((row: any) => [row.name, row.sha256]), [
    ["upload", "e821e4296de9e448a46a39239580b6234eb32097b5847015d25de1bed3411955"],
    ["auto", "674433cfa7324b0f175770b4bae7510db5f25a253add15f5c61b2c804173b78f"],
    ["pin", "69fc5c16912df1966b491abe687d94b523ba787d414bc1293fdb446b48b001a4"],
    ["unpin", "674433cfa7324b0f175770b4bae7510db5f25a253add15f5c61b2c804173b78f"],
    // Unmodified user upload, assistant reply and follow-up, with no CAM text.
    ["disabled", "fe8fd205d1bd18129b45ea80ba0757836d1bb10446cd80dd5e97a08208785886"],
    ["mixed", "008711dbd8eb4d5bac71144354998f375d739f706df023d8c8ff436af85a3dd9"],
    ["mixed-later", "ff9303ce03aa8dca77fc190bb14d95e2e1699a976b64431494cef0ddcba142e6"],
  ]);
  assert.deepEqual(report.rows.filter((row: any) => row.unchanged).map((row: any) => row.name), ["empty", "text", "disabled", "wav"]);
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
  assert.deepEqual(rows.disabled.replaced, []);
  assert.equal(rows.disabled.labeled, 0);
  assert.equal(rows.disabled.outputBytes, rows.disabled.inputBytes);
});

test("C0 native WAV order survives image omission, managed WS refuses before sending", () => {
  assert.deepEqual(rows.wav.order, ["low", "high"]);
  assert.deepEqual(rows.mixed.order, ["low", "B", "high"]);
  assert.deepEqual(rows["mixed-later"].order, rows.wav.order);
  assert.deepEqual(rows["mixed-later"].replaced, ["IMG-001"]);
  for (const key of ["wav", "mixed", "mixed-later"]) assert.equal(rows[key].ws, "media requires HTTP");
});
