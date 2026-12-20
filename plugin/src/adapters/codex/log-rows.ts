// Optional space savings only on repetitive measurements, never arbitrary
// prose, source listings or diagnostics. Return original lines (not a model
// summary). Rare rows and breaks in a numeric trend often carry the finding.
const alarm=/\b(?:warn(?:ing)?|failed|failure|error|exception|panic|fatal|timeout|assertionerror|traceback)\b|(?:process exited with code |exit code: )(?!0\b)|警告|失败|报错|异常|错误|超时/i;
const shape=(s:string)=>s.replace(/[0-9]+/g,"#");
function fieldsAtEnd(s:string) {
  let fields=0;
  for(const word of s.trim().split(/\s+/).reverse()) {
    if(!/^[a-zA-Z_][\w.-]*=[\p{L}#.,:_/%+-]+$/u.test(word))break;
    fields++;
  }
  return fields;
}

export function measurementRows(text:string) {
  if(text.length<4096||text.length>256*1024||alarm.test(text))return;
  const lines=text.split("\n",4098);
  if(lines.at(-1)==="")lines.pop();
  if(lines.length<48||lines.length>4096||lines.some(s=>s.length>240))return;
  const template=shape(lines[Math.floor(lines.length/2)]);
  // The middle row can itself be an outlier. Require a majority among
  // three separated examples, then check the whole series.
  const a=shape(lines[Math.floor(lines.length/4)]),b=shape(lines[Math.floor(3*lines.length/4)]);
  const common=a===b?a:template;
  if((a!==b&&template!==a&&template!==b)||fieldsAtEnd(common)<3||/[<>{}"';`]/.test(common))return;
  const selected=new Set<number>([0,lines.length-1]);
  const values:{i:number;fields:number[]}[]=[];
  for(const [i,line] of lines.entries()) {
    if(shape(line)!==common) {
      if(selected.size>=12)return;
      selected.add(i);
      continue;
    }
    const fields=line.match(/[0-9]+/g)?.map(Number);
    if(!fields?.length||fields.length>16||fields.some(n=>!Number.isSafeInteger(n)))return;
    // A literal # must not make two different field counts look equal.
    if(values.length&&fields.length!==values[0].fields.length)return;
    values.push({i,fields});
  }
  if(values.length<0.9*lines.length)return;
  selected.add(values[0].i);
  selected.add(values.at(-1)!.i);
  // For a mostly constant or uniformly increasing column keep both sides
  // of rare jumps. Do not interpret a noisy column as a trend.
  for(let k=0;k<values[0].fields.length;k++) {
    const jumps=new Map<number,number>();
    const changes:number[]=[];
    for(let j=1;j<values.length;j++) {
      if(values[j].i!==values[j-1].i+1)continue;
      const d=values[j].fields[k]-values[j-1].fields[k];
      changes[j]=d;
      jumps.set(d,(jumps.get(d)??0)+1);
    }
    // A regular counter can also wrap. Repeated reset steps are ordinary,
    // a unique jump inside the cycle is worth keeping.
    const most=[...jumps].find(([,count])=>count>=values.length*0.75);
    if(!most)continue;
    changes.forEach((d,j)=>{
      if(d!==most[0]&&jumps.get(d)!<=2) {
        selected.add(values[j-1].i);
        selected.add(values[j].i);
      }
    });
    if(selected.size>16)return;
  }
  return [...selected].sort((a,b)=>a-b).map(i=>(i+1)+" | "+lines[i].trimEnd());
}
