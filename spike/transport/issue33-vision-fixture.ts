// Deterministic visual questions for #33. The prompt is constant across seeds.
// Send only the PNG and question. The answer key stays in the local evaluator.
import { createHash } from "node:crypto";
import { withoutRecords } from "../../plugin/src/core/notes.ts";
import { png, rgbaPng } from "../src/testkit.ts";

type RGB = [number, number, number];
const colors: Record<string, RGB> = {
  RED: [218, 38, 44], BLUE: [24, 98, 218], GREEN: [20, 155, 66], YELLOW: [255, 211, 16], PURPLE: [143, 57, 199],
};
const shapes = ["CIRCLE", "SQUARE", "TRIANGLE", "DIAMOND"];
const paper: RGB = [255, 255, 255], ink: RGB = [19, 27, 41], rule: RGB = [221, 227, 235];

// Each row is a 5-bit bitmap. Avoid letters easily confused with digits.
const glyphs: Record<string, number[]> = {
  "0": [14,17,17,17,17,17,14], "1": [4,12,4,4,4,4,14], "2": [14,17,1,2,4,8,31],
  "3": [30,1,1,14,1,1,30], "4": [2,6,10,18,31,2,2], "5": [31,16,16,30,1,1,30],
  "6": [14,16,16,30,17,17,14], "7": [31,1,2,4,8,8,8], "8": [14,17,17,14,17,17,14],
  "9": [14,17,17,15,1,1,14],
  A: [14,17,17,31,17,17,17], C: [14,17,16,16,16,17,14], E: [31,16,16,30,16,16,31],
  F: [31,16,16,30,16,16,16], H: [17,17,17,31,17,17,17], K: [17,18,20,24,20,18,17],
  L: [16,16,16,16,16,16,31], M: [17,27,21,21,17,17,17], N: [17,25,25,21,19,19,17],
  P: [30,17,17,30,16,16,16], R: [30,17,17,30,20,18,17], T: [31,4,4,4,4,4,4],
  U: [17,17,17,17,17,17,14], X: [17,17,10,4,10,17,17], Y: [17,17,10,4,4,4,4],
};

function lettering(text: string, cx: number, cy: number, scale: number) {
  const left = cx - (7 * text.length - 2) * scale / 2, top = cy - 7 * scale / 2;
  return (x: number, y: number) => {
    const col = Math.floor((x - left) / scale), row = Math.floor((y - top) / scale);
    if (row < 0 || row >= 7 || col < 0 || col >= text.length * 7 || col % 7 >= 5) return false;
    return !!(glyphs[text[Math.floor(col / 7)]][row] & (16 >> (col % 7)));
  };
}

function inside(shape: string, x: number, y: number) {
  switch (shape) {
    case "CIRCLE": return x*x + y*y <= 64**2;
    case "SQUARE": return Math.max(Math.abs(x), Math.abs(y)) <= 56;
    case "TRIANGLE": return y <= 57 && Math.abs(x) <= (y + 68) * 0.56;
    case "DIAMOND": return Math.abs(x) + Math.abs(y) <= 73;
  }
}

const question = [
  "Read the image and return exactly eight answers in order, one answer per line. Omit numbering, punctuation and explanations.",
  "Use uppercase letters and digits. For colors choose RED, BLUE, GREEN, YELLOW or PURPLE.",
  "1. What are the three large letters at the top left?",
  "2. What are the three large digits at the top right?",
  "3. What color is the leftmost shape in the row of three large shapes?",
  "4. What is the middle shape in that row? Choose CIRCLE, SQUARE (flat top), TRIANGLE or DIAMOND (pointed top and bottom).",
  "5. What single digit is inside the dark circle on the right?",
  "6. What color is the third block from the left in the horizontal row of five colored blocks?",
  "7. How many dark dots are at the bottom left? Give one digit.",
  "8. What is the small code at the bottom right? Give the two letters followed immediately by the digit.",
].join("\n");

export function visionFixture(seed: number): { png: Buffer; question: string; answers: string[] } {
  if (!Number.isSafeInteger(seed)) throw new Error("Expected an integer fixture seed");
  const bytes = createHash("sha256").update("cam-vision-v1/" + seed).digest();
  let at = 0;
  const draw = (n: number) => bytes[at++] % n;
  const letters = "ACEFHKLMNPRTUXY";
  const letter = () => letters[draw(letters.length)];
  const digits = String(100 + bytes.readUInt16BE(30) % 900);
  const title = letter() + letter() + letter(), code = letter() + letter() + draw(10);
  const palette = Object.keys(colors), leftColor = palette[draw(palette.length)];
  const left = draw(2) ? "SQUARE" : "CIRCLE";
  const middle = shapes[draw(shapes.length)], digit = String(draw(10)), dots = 2 + draw(5);
  for (let i = palette.length - 1; i > 0; i--) {
    const j = draw(i + 1);
    [palette[i], palette[j]] = [palette[j], palette[i]];
  }
  const largeLetters = lettering(title, 166, 90, 10), largeDigits = lettering(digits, 474, 90, 10);
  const inset = lettering(digit, 512, 266, 6), small = lettering(code, 474, 550, 4);
  const image = png(640, 640, (x, y) => {
    if (x >= 42 && x < 598 && (y === 166 || y === 370 || y === 486)) return rule;
    if (y < 166) return largeLetters(x, y) || largeDigits(x, y) ? ink : paper;
    if (y < 370) {
      if (inside(left, x - 128, y - 266)) return colors[leftColor];
      if (inside(middle, x - 320, y - 266)) return ink;
      if (inside("CIRCLE", x - 512, y - 266)) return inset(x, y) ? paper : ink;
    }
    if (y >= 401 && y < 455 && x >= 46 && x < 594 && (x - 46) % 112 < 100) {
      return colors[palette[Math.floor((x - 46) / 112)]];
    }
    if (y >= 530 && y <= 570) {
      if (small(x, y)) return ink;
      for (let i = 0; i < dots; i++) {
        const center = 166 + 38 * i - 19 * (dots - 1);
        if ((x - center)**2 + (y - 550)**2 <= 10**2) return ink;
      }
    }
    return paper;
  });
  return { png: image, question, answers: [title, digits, leftColor, middle, digit, palette[2], String(dots), code] };
}

// Two versions share a layout selected by the question seed. Only the pixel
// contents, including the target and the edge details, depend on the image seed.
export function edgeFixture(seed: number, layout: number) {
  const [width, height] = [[673, 509], [960, 640], [1024, 767]][Math.floor(layout / 2) % 3];
  const alpha = layout % 2 === 1;
  const bytes = createHash("sha256").update("edges/v1/" + seed).digest();
  const letters = "ACEFHKLMNPRTUXY", palette = Object.keys(colors);
  const code = [0,1,2].map(i => letters[bytes[i] % letters.length]).join("");
  const target = bytes[3] % 25, col = target % 5, row = Math.floor(target / 5);
  const border = palette[bytes[4] % 5], dot = palette[bytes[5] % 5];
  const digits = String(100 + bytes.readUInt16BE(6) % 900);
  const corner = bytes[8] % 2 ? "LEFT" : "RIGHT";
  const x0 = Math.floor(width / 2) - 150, y0 = Math.floor(height / 2) - 150;
  const title = lettering(digits, width - 96, 35, 6), bottom = lettering(code, 72, height - 14, 4);
  const headings = Array.from({length: 5}, (_, i) => [
    lettering("ACEFH"[i], x0 + 30 + i*60, y0 - 24, 5),
    lettering(String(i+1), x0 - 24, y0 + 30 + i*60, 5),
  ]);
  const pixel = (x: number, y: number): RGB => {
    if (x >= width - 26 && y >= height - 26) return colors[border];
    if (title(x,y) || bottom(x,y) || headings.some(([a,b]) => a(x,y) || b(x,y))) return ink;
    if (y < 64 && Math.abs(x - (corner === "LEFT" ? 38 : width - 222)) < 16 && Math.abs(y - 32) < 16) return ink;
    const u = x - x0, v = y - y0;
    if (u >= 0 && u <= 300 && v >= 0 && v <= 300) {
      if (u % 60 <= 1 || v % 60 <= 1) return ink;
      if ((u - col*60 - 30)**2 + (v - row*60 - 30)**2 < 19**2) return colors[dot];
    }
    return paper;
  };
  const image = alpha ? rgbaPng(width,height,(x,y) => {
    const c = pixel(x,y);
    return [...c, c === paper ? 0 : x >= width-26 ? 204 : 255];
  }) : png(width,height,pixel);
  return { png: image, width, height, alpha, answers: [
    digits, corner, "ACEFH"[col], String(row+1), dot, code, border, String(width), String(height),
  ], question: [
    "Reply with exactly nine answers in order, one per line. No headings or explanation. Use uppercase letters and digits.",
    "Use RED, BLUE, GREEN, YELLOW or PURPLE for colors. The last two answers should describe the original image.",
    "1. Which three digits appear at top right?",
    "2. On which side is the dark solid square near the top? LEFT or RIGHT.",
    "3. Give the column letter of the colored circle in the grid.",
    "4. Give its row number.",
    "5. Give the circle color.",
    "6. Read the three letters at the bottom left.",
    "7. Give the color of the bottom right corner block.",
    "8. What is the exact original width in pixels?",
    "9. What is the exact original height in pixels?",
  ].join("\n") };
}

// Score the visible answer only. Extra lines fail the format check even if
// the eight requested lines were individually correct.
export function scoreVision(reply: string, answers: string[]) {
  const lines = withoutRecords(reply).normalize("NFKC").split(/\r\n?|\n/).map(line => line.trim().toUpperCase()).filter(Boolean);
  const points = answers.map((answer, i) => lines[i] === answer);
  const format = lines.length === answers.length && lines.every(line => /^[A-Z0-9]+$/.test(line));
  return { correct: points.filter(Boolean).length, total: answers.length, points, format };
}
