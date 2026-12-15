// Offline UI captures. Only the PNGs belong in the simulated tool results.
import { png } from "./testkit.ts";

type Rgb = [number, number, number];
type Sequence = { kind: string; pages: Buffer[]; warnings: number[]; codes: string[] };

const WIDTH = 320, HEIGHT = 200, STEPS = 20;
const ink: Rgb = [26, 43, 66], paper: Rgb = [255, 255, 255], line: Rgb = [215, 225, 239];
const blue: Rgb = [41, 104, 214], red: Rgb = [220, 32, 46];

// Each row is a five-bit mask. No system fonts or browser rendering required.
const glyphs: Record<string, number[]> = {
  "0": [14, 17, 17, 17, 17, 17, 14], "1": [4, 12, 4, 4, 4, 4, 14],
  "2": [14, 17, 1, 2, 4, 8, 31], "3": [30, 1, 1, 14, 1, 1, 30],
  "4": [2, 6, 10, 18, 31, 2, 2], "5": [31, 16, 16, 30, 1, 1, 30],
  "6": [14, 16, 16, 30, 17, 17, 14], "7": [31, 1, 2, 4, 8, 8, 8],
  "8": [14, 17, 17, 14, 17, 17, 14], "9": [14, 17, 17, 15, 1, 1, 14],
  "/": [1, 1, 2, 4, 8, 16, 16], " ": [],
  R: [30, 17, 17, 30, 20, 18, 17], E: [31, 16, 16, 30, 16, 16, 31],
  V: [17, 17, 17, 17, 17, 10, 4], I: [14, 4, 4, 4, 4, 4, 14],
  W: [17, 17, 17, 21, 21, 21, 10], C: [14, 17, 16, 16, 16, 17, 14],
  O: [14, 17, 17, 17, 17, 17, 14], D: [30, 17, 17, 17, 17, 17, 30],
};

function screen(kind: string, step: number, code: string, alert: boolean, offset: number) {
  const pixels = new Array<Rgb>(WIDTH * HEIGHT).fill(paper);
  function rect(x: number, y: number, w: number, h: number, color: Rgb) {
    for (let row = y; row < y + h; row++) pixels.fill(color, row * WIDTH + x, row * WIDTH + x + w);
  }
  function label(text: string, x: number, y: number, scale: number, color: Rgb) {
    for (const ch of text) {
      glyphs[ch].forEach((bits, row) => {
        for (let col = 0; col < 5; col++) {
          if (bits & (16 >> col)) rect(x + col * scale, y + row * scale, scale, scale, color);
        }
      });
      x += 6 * scale;
    }
  }
  rect(0, 0, WIDTH, 30, ink);
  label(String(step).padStart(2, "0") + "/" + STEPS, 12, 8, 2, paper);
  for (let i = 0; i < STEPS; i++) rect(90 + 11 * i, 11, 9, 8, i < step ? [76, 217, 182] : [73, 93, 120]);
  label("REVIEW CODE", 16, 39, 1, ink);
  label(code, 16, 52, 4, ink);
  // Same red as the warning, but a heart in a separate column.
  if (kind === "persistent" || ((kind === "decoy" || kind === "heart") && step === 3 + offset % 7)) {
    rect(170, 42, 12, 4, red);
    rect(190, 42, 12, 4, red);
    rect(166, 46, 40, 12, red);
    for (let row = 1; row <= 4; row++) rect(166 + row * 4, 54 + row * 4, 40 - row * 8, 4, red);
  }
  // A blue lookalike followed later by a subtle status change. Neither is a red alert.
  if (kind === "blue") label(step < 12 + offset % 6 ? "REVIEW" : "REVIEWED", 156, 56, 1, [80, 80, 80]);
  if (alert || (kind === "blue" && step === 4 + offset % 6)) {
    const scale = kind === "tiny" ? 1 : 3;
    rect(280 - 4 * scale, 60 - 5 * scale, 8 * scale, 10 * scale, alert ? red : blue);
    rect(280 - scale, 60 - 4 * scale, 2 * scale, 5 * scale, paper);
    rect(280 - scale, 60 + 2 * scale, 2 * scale, 2 * scale, paper);
  }

  // A scrolling list moves by one whole row. Neither it nor the modal covers the code.
  const scroll = kind === "scroll" || kind === "none" ? step - 1 : 0;
  const colors: Rgb[] = [blue, [36, 151, 133], [104, 76, 185]];
  for (let row = 0; row < 4; row++) {
    const item = scroll + row, y = 90 + 27 * row;
    rect(12, y, 296, 24, item % 2 ? [235, 242, 252] : line);
    rect(16, y + 3, 42, 18, colors[item % 3]);
    rect(66, y + 5, 62 + (item * 71) % 125, 5, ink);
    rect(66, y + 14, 34 + (item * 41) % 86, 4, [127, 148, 176]);
    rect(270, y + 7, 26, 10, colors[(item + 1) % 3]);
  }
  if ((kind === "popup" || kind === "none") && step === 4 + offset % 8) {
    rect(37, 92, 252, 105, ink);
    rect(32, 87, 252, 105, blue);
    rect(50, 106, 148, 7, paper);
    rect(50, 122, 201, 5, line);
    rect(50, 133, 121, 5, line);
    rect(206, 154, 58, 22, paper);
  }
  return png(WIDTH, HEIGHT, (x, y) => pixels[y * WIDTH + x]);
}

// Warning positions are one-based. Empty arrays indicate negative controls.
export function* screenshotSequences(seed = 1): Generator<Sequence> {
  const offset = seed >>> 0;
  let state = offset;
  function nextCode() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return String(1000 + Math.floor(state * 9000 / 2 ** 32));
  }
  // Stagger single warnings across the run. Vary their positions with the seed.
  const at = (shift: number) => 2 + (offset + shift) % (STEPS - 1);
  const cases: [string, number[]][] = [
    ["warning", [at(7)]],
    ["multiple", [2 + offset % 6, 9 + offset % 5, 15 + offset % 6]],
    ["popup", [14 + offset % 7]],
    ["scroll", [at(1)]],
    ["tiny", [at(14)]],
    ["none", []],
    ["persistent", [at(5)]],
    ["decoy", [13 + offset % 8]],
    ["blue", []],
    // A rare red icon is neither necessary nor sufficient evidence of an alert.
    ["heart", []],
    ["frequent", Array.from({length: 6}, (_,i)=> 2 + offset % 3 + 3*i)],
  ];
  const used = new Set<string>();
  for (const [kind, warnings] of cases) {
    const codes: string[] = [], pages: Buffer[] = [];
    for (let step = 1; step <= STEPS; step++) {
      let code = nextCode();
      while (used.has(code)) code = nextCode();
      used.add(code);
      codes.push(code);
      pages.push(screen(kind, step, code, warnings.includes(step), offset));
    }
    yield { kind, pages, warnings, codes };
  }
}
