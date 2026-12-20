// Blinded, multiple similar originals per tool output. The number, position,
// and answer key are never included in the tool description or the question.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { edgeFixture, visionFixture } from "./issue33-vision-fixture.ts";

export const cases = [
  // seed, sizes of consecutive batches, type, number of initial text steps
  [31,[2],"edge",0], [32,[3],"chart",0], [33,[4],"edge",0],
  [34,[2,2],"chart",1], [35,[2,3],"edge",1], [36,[3,2],"chart",1],
  [37,[4],"chart",0], [38,[2],"chart",0], [39,[3],"edge",0],
  [40,[3,2],"edge",1], [41,[2,2],"edge",1], [42,[2,3],"chart",1],
] as const;

export function pack(seed:number) {
  const row = cases.find(([s])=>s===seed);
  assert(row,"Unknown pack");
  const [,sizes,type,lead] = row;
  const steps:[string,{imageUrl:string}[]][]=[];
  const versions:{png:Buffer; answers:string[]}[]=[];
  const answers=[String(sizes.reduce((n,v)=>n+v,0))];
  const chosen = new Set<number>();
  let serial = 0;
  if (lead) steps.push(["lead",[]]);
  for (const [i,size] of sizes.entries()) {
    const parts = [];
    while (parts.length<size) {
      const id = createHash("sha256").update("cam-batch-v1/"+seed+"/"+serial++).digest().readUInt32BE();
      if (chosen.has(id)) continue;
      chosen.add(id);
      const v = type==="edge" ? edgeFixture(id,seed) : visionFixture(id);
      const a=v.answers;
      const keys=type==="edge" ? [a[0],a[5],a[2]+a[3],a[6]] : [a[0],a[1],a[7],a[4]];
      versions.push({png:v.png, answers:keys});
      answers.push(...keys);
      parts.push({imageUrl:"data:image/png;base64,"+v.png.toString("base64")});
    }
    steps.push(["batch-"+i,parts],["text-"+i,[]]);
  }
  if (sizes.length===1) steps.push(["text-more",[]]);
  steps.push(["test",[]]);
  const question="Count every displayed image across all calls, including any blank images. First line: total count as a number. Then for EACH image in display order, return these four values, one per line: "+
    (type==="edge" ? "the three top right digits, the three bottom left letters, the grid coordinate of the colored circle (column letter immediately followed by row digit), the color of the bottom right block (RED BLUE GREEN YELLOW PURPLE)." :
      "the three letters at top left, the three digits at top right, the small code at bottom right (two letters and a digit), the digit inside the dark circle.")+
    " Use X for missing values. Use capital letters and digits only, no numbering, explanations or headings.";
  return {versions,steps,answers,question,type,sizes};
}
