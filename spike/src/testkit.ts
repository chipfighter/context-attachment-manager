// Purpose: shared helpers for the P2 self-tests — synthetic PNG test images (no user material is ever sent) and a
// turn runner for our own app-server.
// Input: drawing callbacks / app-server handles. Output: PNG bytes, turn summaries.

import zlib from "node:zlib";
import type { AppServer } from "./appserver.ts";

type Json = Record<string, any>;
type Rgb = [number, number, number];

export function png(width: number, height: number, pixel: (x: number, y: number) => Rgb): Buffer {
  return encodePng(width, height, 3, pixel);
}

export function rgbaPng(width: number, height: number, pixel: (x: number, y: number) => [number, number, number, number]): Buffer {
  return encodePng(width, height, 4, pixel);
}

function encodePng(width: number, height: number, channels: 3 | 4, pixel: (x: number, y: number) => number[]): Buffer {
  const raw = Buffer.alloc((width * channels + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * channels + 1);
    for (let x = 0; x < width; x++) raw.set(pixel(x, y), row + 1 + x * channels);
  }
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(type, "ascii"), data])));
    return Buffer.concat([length, Buffer.from(type, "ascii"), data, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = channels === 4 ? 6 : 2;
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

// Each image has one large shape and one small corner mark, so a test can ask about a detail
// that a one-line description would not mention.
const SIZE = 512;
const inBox = (x: number, y: number, left: number, top: number, size: number) => x >= left && x < left + size && y >= top && y < top + size;

export const testImages = {
  // White background, red square in the middle, small black square in the bottom-right corner.
  redSquare: () => png(SIZE, SIZE, (x, y) => inBox(x, y, 440, 440, 48) ? [0, 0, 0] : inBox(x, y, 136, 136, 240) ? [220, 30, 30] : [255, 255, 255]),
  // Yellow background, blue disc in the middle, small green square in the top-left corner.
  blueCircle: () => png(SIZE, SIZE, (x, y) => inBox(x, y, 24, 24, 48) ? [30, 160, 60] : (x - 256) ** 2 + (y - 256) ** 2 < 130 ** 2 ? [40, 70, 210] : [250, 220, 60]),
  // Purple background, white upward triangle, small orange square in the top-right corner.
  whiteTriangle: () => png(SIZE, SIZE, (x, y) => inBox(x, y, 440, 24, 48) ? [250, 140, 20] : y > 120 && y < 400 && Math.abs(x - 256) < (y - 120) * 0.6 ? [255, 255, 255] : [120, 50, 160]),
  // 1024×1024 of reproducible noise (about 3 MB): shows what unchecking a large image saves, since it cannot compress.
  noise: () => {
    let state = 0x2545f491;
    const next = () => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return state & 0xff; };
    return png(1024, 1024, () => [next(), next(), next()]);
  },
};

// v0.3 self-tests (moved here for v0.7's): a background, a shape in the middle, and a digit in one corner that a
// one-line description leaves out.
const FONT: Record<string, string[]> = {
  "3": ["11111", "00010", "00100", "00010", "00001", "10001", "01110"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
};
const digit = (ch: string, left: number, top: number, scale = 8) => (x: number, y: number) => {
  const col = Math.floor((x - left) / scale);
  const row = Math.floor((y - top) / scale);
  return x >= left && y >= top && col < 5 && row < 7 && FONT[ch][row][col] === "1";
};
export const CORNER_IMAGES: Record<string, () => Buffer> = {
  // White, a red square in the middle, a black 7 in the bottom-right corner.
  "a.png": () => { const seven = digit("7", 440, 420); return png(512, 512, (x, y) => (seven(x, y) ? [0, 0, 0] : x >= 136 && x < 376 && y >= 136 && y < 376 ? [220, 30, 30] : [255, 255, 255])); },
  // Yellow, a blue disc in the middle, a green 3 in the top-left corner.
  "b.png": () => { const three = digit("3", 30, 30); return png(512, 512, (x, y) => (three(x, y) ? [20, 120, 40] : (x - 256) ** 2 + (y - 256) ** 2 < 130 ** 2 ? [40, 70, 210] : [250, 220, 60])); },
  // Purple, a white triangle pointing up, an orange 5 in the top-right corner.
  "c.png": () => { const five = digit("5", 442, 30); return png(512, 512, (x, y) => (five(x, y) ? [250, 140, 20] : y > 120 && y < 400 && Math.abs(x - 256) < (y - 120) * 0.6 ? [255, 255, 255] : [120, 50, 160])); },
};

// v0.12 (docs/history/v0.12/plan.md §5 gate 1): one image per category, for the feature line tests on both platforms. A
// heroine's three views on white; her cat; a keyframe of both in the study; four screenshots of a settings page, one
// step apart; a scanned contract page with a red stamp; a palette of five colors.
const inCircle = (x: number, y: number, cx: number, cy: number, r: number) => (x - cx) ** 2 + (y - cy) ** 2 < r * r;
const SKIN: Rgb = [235, 190, 160], HAIR: Rgb = [60, 40, 30], SHIRT: Rgb = [40, 90, 170], DARK: Rgb = [30, 30, 30], CAT: Rgb = [230, 140, 50];
const catAt = (x: number, y: number, cx: number, cy: number, s: number): Rgb | null => {
  if (inCircle(x, y, cx - 0.25 * s, cy - 0.12 * s, 0.07 * s) || inCircle(x, y, cx + 0.25 * s, cy - 0.12 * s, 0.07 * s)) return DARK;
  const ear = (ex: number) => y < cy - 0.35 * s && y > cy - 0.75 * s && Math.abs(x - ex) < (y - (cy - 0.75 * s)) * 0.6;
  if (ear(cx - 0.45 * s) || ear(cx + 0.45 * s) || inCircle(x, y, cx, cy, 0.6 * s) || (y > cy && inCircle(x, y, cx, cy + 0.9 * s, 0.75 * s))) return CAT;
  return null;
};
const screen = (step: number) => () => png(800, 500, (x, y) => {
  if (y < 36) return [60, 60, 70];
  if (x < 200) return y >= 60 + step * 40 && y < 92 + step * 40 ? [70, 120, 220] : [235, 235, 240];
  if (y >= 80 && y < 440 && (y - 80) % 60 < 30 && x > 240 && x < 740) return (y - 80) / 60 < step + 1 ? [200, 215, 240] : [245, 245, 245];
  return [252, 252, 252];
});
export const CATEGORY_IMAGES: Record<string, () => Buffer> = {
  "linxia_sheet.png": () => png(768, 512, (x, y) => {
    for (const cx of [128, 384, 640]) {
      if (inCircle(x, y, cx, 130, 45)) return y < 105 ? HAIR : SKIN;
      if (y >= 175 && y < 400 && Math.abs(x - cx) < 45 + (y - 175) * 0.12) return SHIRT;
      if (y >= 400 && y < 480 && (Math.abs(x - cx + 18) < 10 || Math.abs(x - cx - 18) < 10)) return DARK;
    }
    return [250, 250, 250];
  }),
  "cat.png": () => png(512, 512, (x, y) => catAt(x, y, 256, 200, 160) ?? [190, 220, 200]),
  "shot01.png": () => png(768, 512, (x, y) => {
    if (x >= 470 && x < 700 && y >= 60 && y < 300) return x % 115 < 6 || y % 120 < 6 ? [90, 70, 50] : [170, 200, 235];
    const kitty = catAt(x, y, 300, 330, 55);
    if (kitty) return kitty;
    if (inCircle(x, y, 230, 170, 40)) return y < 148 ? HAIR : SKIN;
    if (y >= 210 && y < 500 && Math.abs(x - 230) < 50 + (y - 210) * 0.1) return SHIRT;
    return y > 430 ? [120, 90, 60] : [215, 200, 175];
  }),
  "settings_1.png": screen(0), "settings_2.png": screen(1), "settings_3.png": screen(2), "settings_4.png": screen(3),
  "contract_p3.png": () => png(512, 724, (x, y) => {
    if ((inCircle(x, y, 380, 600, 55) && !inCircle(x, y, 380, 600, 47)) || inCircle(x, y, 380, 600, 20)) return [200, 30, 30];
    if (x > 60 && x < 452 - ((y * 7) % 90) && y > 80 && y < 520 && (y - 80) % 28 < 9) return [70, 70, 75];
    return [238, 234, 224];
  }),
  "palette.png": () => png(640, 200, (x) => ([[20, 40, 80], [40, 90, 150], [90, 150, 200], [200, 220, 235], [230, 120, 60]] as Rgb[])[Math.min(4, Math.floor(x / 128))]),
};

// A number in the reply, as a numeral or a word, ignoring image ids.
const NUMBER_WORDS: Record<number, RegExp> = { 3: /三|three/i, 5: /五|five/i, 7: /七|seven/i, 10: /十|ten\b/i, 12: /十二|twelve/i };
export const says = (reply: string, n: number) => {
  const clean = reply.replace(/IMG-\d{3}/g, "");
  return new RegExp(`(^|[^0-9])${n}([^0-9]|$)`).test(clean) || NUMBER_WORDS[n].test(clean);
};

// Defaults for Codex self-tests. See spike/README.md#live-checks for overrides and scope.
export const TEST_MODEL = process.env.CAM_TEST_MODEL?.trim() || "gpt-6.2-sol";
export const TEST_EFFORT = process.env.CAM_TEST_EFFORT?.trim() || "low";

export const text = (value: string) => ({ type: "text", text: value, text_elements: [] });

// The self-tests' tasks show up in the user's Codex; once a test is done they are archived (user 2026-09-28), and stay
// readable under Codex's archived tasks. Returns the ids that could not be archived.
export async function archiveThreads(server: AppServer, threadIds: string[]): Promise<string[]> {
  const failed: string[] = [];
  for (const threadId of threadIds) {
    try { await server.request("thread/archive", { threadId }, 30_000); } catch { failed.push(threadId); }
  }
  return failed;
}

export async function runTurn(server: AppServer, threadId: string, input: Json[], timeoutMs = 20 * 60_000): Promise<Json> {
  const started = Date.now();
  const before = server.notifications.length;
  const { turn } = await server.request<{ turn: Json }>("turn/start", { threadId, input, effort: TEST_EFFORT }, 120_000);
  const done = await server.waitFor((n) => n.method === "turn/completed" && n.params.turn?.id === turn.id, timeoutMs);
  const mine = server.notifications.slice(before).filter((n) => n.params?.turnId === turn.id || n.params?.turn?.id === turn.id);
  const items = mine.filter((n) => n.method === "item/completed").map((n) => n.params.item);
  return {
    turnId: turn.id,
    status: done.params.turn.status,
    error: done.params.turn.error ?? null,
    ms: Date.now() - started,
    tools: items.filter((item) => !["agentMessage", "reasoning", "userMessage"].includes(item.type)).map((item) => `${item.type}:${item.status ?? ""}`),
    reply: items.filter((item) => item.type === "agentMessage").map((item) => item.text).join(" "),
    errors: mine.filter((n) => n.method === "error").map((n) => ({ message: n.params.error?.message ?? "error", willRetry: n.params.willRetry ?? null })),
  };
}
