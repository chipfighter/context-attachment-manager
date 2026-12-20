// Fully synthetic controls. Only one aspect changes per step. The dynamic
// tool name, arguments and text it returns stay the same up to the last call.
import { png, rgbaPng } from "../src/testkit.ts";

// Same RGB values with and without an alpha channel. Neither re-encoding
// nor adding an opaque alpha channel changes the visual dimensions.
export function formats() {
  const w = 673, h = 509;
  const pattern = (x: number, y: number): [number, number, number] =>
    ((x >> 5) + (y >> 5)) % 2 ? [220, 135, 15] : [55, 12, 202];
  const part = (data: Buffer) => [{ type: "inputImage", imageUrl: "data:image/png;base64," + data.toString("base64") }];
  const rgb = part(png(w,h,pattern));
  const alpha = (extra: number, edge: number) => part(rgbaPng(w,h+extra,
    (x,y) => [...pattern(x,y), y >= h ? 0 : x < 32 ? edge : 255]));
  return [
    ["text", []], ["rgb", rgb], ["opaque", alpha(0,255)], ["rgb-return", rgb],
    ["transparent-edge", alpha(0,0)], ["translucent-edge", alpha(0,128)],
    ["transparent-row", alpha(1,128)], ["return", alpha(0,128)], ["end", []],
  ] as const;
}

function page(width: number, height: number, changed = 0, invert = false) {
  const pixels = png(width, height, (x, y) => {
    if (y < 32 && x < 32 * changed) return [188, 22, 55];
    const dark = ((x >> 5) + (y >> 5)) % 2 === 0;
    return dark !== invert ? [15, 52, 198] : [233, 238, 240];
  });
  return { type: "inputImage", imageUrl: "data:image/png;base64," + pixels.toString("base64") };
}

// Vary geometry independently from the image contents. The one-row change
// can cross a 32px grid boundary or leave the candidate grid unchanged.
export function geometry() {
  return [
    ["text", []], ["unaligned", [page(640, 638)]], ["unmoved-grid", [page(640, 639)]],
    ["same-grid-return", [page(640, 638)]], ["aligned", [page(640, 640)]],
    ["across-grid", [page(640, 641)]], ["return", [page(640, 640)]],
    ["repeat-across-grid", [page(640, 641)]], ["repeat-return", [page(640, 640)]],
    ["large", [page(1536, 1024)]], ["large-one-patch", [page(1536, 1024, 1)]],
    ["large-one-row", [page(1536, 1025, 2)]], ["large-return", [page(1536, 1024, 3)]], ["end", []],
  ] as const;
}

export function details() {
  return [
    ["text", []],
    ...["first","original","auto","high","original","unset","gap","following","transparent","after"].map(
      (label,i)=>[label,[page(640,640,i)]] as const),
    ["end", []],
  ] as const;
}

export function boundary() {
  return ["base","normal","normal","gap","gap","gap","normal","normal","normal","normal","normal","normal","normal","normal"]
    .map((label,i)=>[label,[page(640,640,i)]] as const);
}

export function groupEnd() {
  // Label describes the text AFTER this image. Observe the NEXT image.
  return ["id","id","id","plain","empty","empty","plain","id","id","plain","plain"]
    .map((label,i)=>[label,[page(640,640,i)]] as const);
}

export function blank() {
  return Array.from({length:15},(_,i)=>["control-"+i, []] as const);
}

export function matrix() {
  const a = page(640, 640);
  return [
    ["text", []], ["first", [a]], ["repeat", [a]],
    ["one-patch", [page(640, 640, 1)]], ["ten-more", [page(640, 640, 11)]],
    ["invert", [page(640, 640, 0, true)]], ["return", [a]],
    ["one-row", [page(640, 641)]], ["one-column-less", [page(639, 640)]],
    ["small", [page(320, 320)]], ["large", [page(960, 960)]],
    ["two-identical-new", [page(512, 512), page(512, 512)]],
    ["two-different-new", [page(576, 576), page(576, 576, 0, true)]],
    ["two-textured-new", [page(704, 704), page(704, 704, 8)]], ["end", []],
  ] as const;
}
