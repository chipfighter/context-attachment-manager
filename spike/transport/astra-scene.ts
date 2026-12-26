// Original, synthetic stems for a listening and mixing trial. Windows only.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const rate = 24000;
const tau = 2 * Math.PI;

function dialogue() {
  // The installed Mandarin voices are visible to WinRT even when SAPI only has English.
  const script = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$s = [Windows.Media.SpeechSynthesis.SpeechSynthesizer,Windows.Media.SpeechSynthesis,ContentType=WindowsRuntime]::new()
$voices = [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices | Where-Object Language -eq 'zh-CN'
if (!$voices) { throw 'Install an offline Windows zh-CN speech voice.' }
$s.Voice = $voices | Sort-Object { $_.DisplayName -ne 'Microsoft Huihui' } | Select-Object -First 1
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Length -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
} | Select-Object -First 1
$op = $s.SynthesizeTextToStreamAsync('公子，别开门。门外那人，三年前就死了。')
$stream = $asTask.MakeGenericMethod([Windows.Media.SpeechSynthesis.SpeechSynthesisStream]).Invoke($null, @($op)).Result
[System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($stream).CopyTo([Console]::OpenStandardOutput())
`;
  const input = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand",
    Buffer.from(script, "utf16le").toString("base64")], { windowsHide: true, timeout: 20000 });
  const pcm = execFileSync("ffmpeg", ["-v", "error", "-i", "pipe:0", "-ac", "1", "-ar", String(rate),
    "-f", "s16le", "pipe:1"], { input, windowsHide: true, timeout: 10000 });
  return Float32Array.from({ length: pcm.length / 2 }, (_, i) => pcm.readInt16LE(2 * i));
}

function writeStem(path: string, data: Float32Array, level: number) {
  const peak = data.reduce((p, x) => Math.max(p, Math.abs(x)), 0);
  assert(peak > 0 && Number.isFinite(peak), "Empty or invalid stem");
  const wav = Buffer.alloc(44 + 2 * data.length);
  wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(wav.length - 44, 40);
  const gain = 32767 * level / peak;
  data.forEach((x, i) => wav.writeInt16LE(Math.round(gain * x), 44 + 2 * i));
  writeFileSync(path, wav, { flag: "wx" });
}

export function makeScene(dir: string): void {
  mkdirSync(dir, { recursive: true });
  writeStem(join(dir, "line.wav"), dialogue(), 0.86);

  // Seeded broadband patter with slower swells and individual drops landing nearby.
  let seed = 372;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const rain = new Float32Array(10 * rate);
  let hiss = 0, rumble = 0;
  for (let i = 0; i < rain.length; i++) {
    const t = i / rate;
    hiss += 0.55 * (random() * 2 - 1 - hiss);
    rumble += 0.044 * (hiss - rumble);
    rain[i] = (hiss + 1.8 * rumble) * (1 + 0.16 * Math.sin(2.2 * t) + 0.09 * Math.sin(4 * t));
  }
  for (let drop = 0; drop < 1900; drop++) {
    const start = Math.floor(random() * rain.length);
    const hz = 600 + 3600 * random(), gain = 1.5 * random() ** 3;
    for (let j = 0; j < 720 && start + j < rain.length; j++) {
      const t = j / rate;
      rain[start + j] += gain * Math.exp(-190 * t) * (Math.sin(tau * hz * t * (1 + 4 * t)) + random() - 0.5);
    }
  }
  rain.forEach((x, i) => rain[i] = x * Math.min(1, i / 480, (rain.length - i - 1) / 480));
  writeStem(join(dir, "rain.wav"), rain, 0.74);

  // Short impact followed by differently damped wooden panel resonances.
  const knock = new Float32Array(rate);
  for (const [start, gain] of [[0.05, 1], [0.43, 0.8]]) {
    for (let i = Math.round(start * rate); i < knock.length; i++) {
      const t = i / rate - start;
      knock[i] += gain * ((random() - 0.5) * Math.exp(-340 * t)
        + Math.sin(tau * 132 * t) * Math.exp(-18 * t)
        + 0.72 * Math.sin(tau * 219 * t) * Math.exp(-29 * t)
        + 0.46 * Math.sin(tau * 517 * t) * Math.exp(-56 * t));
    }
  }
  writeStem(join(dir, "knock.wav"), knock, 0.93);
}

if (import.meta.main) {
  const local = fileURLToPath(new URL("../../local/", import.meta.url));
  mkdirSync(local, { recursive: true });
  const dir = mkdtempSync(join(local, "astra-scene-"));
  makeScene(dir);
  console.log(dir);
}
