// Long real-model trial. Each result is one independent tool round trip.
// The question is disclosed only at the end, never in a tool description.
import assert from "node:assert/strict";
import { pack } from "./issue33-pack.ts";
import { edgeFixture } from "./issue33-vision-fixture.ts";

// Two singles followed by a same-size three-version batch. Keep the exact
// five cards and blind questions from the earlier difficult comparison.
export function mixedTask(seed:number) {
  const source=pack(seed);
  assert.equal(source.versions.length,5);
  const images=source.steps.flatMap(([,parts])=>parts);
  const steps:[string,{imageUrl:string}[]][]=[];
  for (let i=1;i<=16;i++) {
    const parts=i===3 ? images.slice(0,1) : i===6 ? images.slice(1,2) : i===11 ? images.slice(2) : [];
    steps.push([i===16?"end":(parts.length?"images-":"text-")+i,parts]);
  }
  return {...source, steps, sizes:[1,1,3]};
}

export const longSeeds = [53,68,87];
export function longTask(seed:number) {
  const variant=longSeeds.indexOf(seed);
  assert(variant>=0);
  const length=50+variant*10;
  const at=[3,7,14,22,31,length-10];
  const versions=at.map((_,i)=>edgeFixture((seed+i*39)%256,seed));
  const steps:[string,{imageUrl:string}[]][]=[];
  for (let n=1;n<=length;n++) {
    const i=at.indexOf(n);
    steps.push([n===length?"end":i<0?"render-"+n:"image-"+(i+1),
      i<0?[]:[{imageUrl:"data:image/png;base64,"+versions[i].png.toString("base64")}]]);
  }
  const answers=versions.flatMap(({answers:a})=>[a[0],a[5],a[2]+a[3],a[6]]);
  const question="Inspect the images of the render checkpoints in their original display order. For EACH image, report these four fields, one per line: top-right three digits, bottom-left three letters, grid coordinate of the circle (column letter immediately followed by row digit), and bottom-right block color (RED BLUE GREEN YELLOW PURPLE). Use only uppercase letters and digits. No headings, numbering or commentary.";
  return {steps,versions,answers,question};
}
