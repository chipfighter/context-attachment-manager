import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { audioMarker, emptyWindow, projectAudio } from "../../plugin/src/adapters/codex/media-wire.ts";
import type { VideoGroup } from "../../plugin/src/adapters/codex/video-group.ts";
import type { AudioCall, AudioGroup } from "../../plugin/src/core/media/types.ts";
import { renderWav } from "../../plugin/src/core/media/wav.ts";
import { sample } from "../transport/astra-clips.ts";

type Json = Record<string, any>;
const budget = 16 * 1024 ** 2;
const size = (input: Json[]) => Buffer.byteLength(JSON.stringify(input));
const part = (text: string) => ({type: "input_text", text});
const header = part("Script completed\nWall time 0.01 seconds\nOutput:\n");
const status = {chunk_id:"done", exit_code:0, output:"", wall_time_seconds:0.7};
const ffmpeg = part(JSON.stringify(status));
const sounds = (input: Json[]) => input.flatMap(i => Array.isArray(i.output) ? i.output : [])
  .filter(p => p.type === "input_audio").map(p => Buffer.from(p.audio_url.split(",")[1],"base64"));

function fixture(n = 1) {
  const call: AudioCall = {host:"codex", actor:"local", project:"/private", epoch:"grant", thread:"main",
    turn:"current", window:"history", cutoff:2*n, item:"ctc_"+n, call:"outer_"+n, nested:"nested_"+n,
    route:"official", model:"test", engine:"engine"};
  const sounds = [1, 2].map((revision, i) => {
    const source = Buffer.from(sample().data, "base64");
    const { data, ...facts } = renderWav(source, i ? {start:1, end:2.5} : {});
    return { data, view: { ...facts, part:i, revision, file:"private/take.wav", bytes:source.length,
      cutoff:call.cutoff, version:"v"+i, at:100, occurrence:"occ-"+i, recovery:"snapshot" as const,
      digest:createHash("sha256").update(data).digest("hex") } };
  });
  const group: AudioGroup = { receipt:"CAM-AUDIO-"+String(n).padStart(32,"0"),
    expires:Date.now()+60_000, views:sounds.map(r => r.view) };
  const marker = audioMarker(group);
  const item: Json = {type:"custom_tool_call", name:"exec", id:call.item, call_id:call.call,
    input:"text((await tools.cam_listen(opts)).content[0].text)",
    internal_chat_message_metadata_passthrough:{turn_id:call.turn}};
  const output: Json = {type:"custom_tool_call_output", id:"result_"+n, call_id:call.call, status:"completed",
    output:[header, ffmpeg, {...part(marker), unknown:"preserve"}], unknown:{lang:"合成"}};
  const binding = {call, group, item, output};
  const input = [item, output];
  function restore(c: AudioCall, ref: string) {
    assert.deepEqual(c, call);
    assert.equal(ref, group.receipt);
    return sounds;
  }
  return {binding, item, output, input, marker, restore, clips:sounds};
}

test("one short reference survives bypass and previous turns without exposing a path", () => {
  const {marker, input, restore} = fixture();
  assert.match(marker, /Reference only.*No sound.*#1 revision 1.*#2 revision 2.*file and revision.*CAM-AUDIO-[a-f0-9]{32}$/);
  assert.doesNotMatch(marker, /private|take.wav|grant|\n/);
  const out = projectAudio(input, input, [], restore, budget);
  assert.equal(out.input, input);
  assert.equal(out.bytes, 0);
});

test("a completed exec and FFmpeg status deliver both WAVs at their original output in order", () => {
  const {input, restore, binding, clips} = fixture();
  const original = structuredClone(input);
  const extra = {role:"developer", type:"message", content:[part("保留")]};
  const sent:Json[] = [extra,...structuredClone(input)];
  const out = projectAudio(input, sent, [binding], restore, budget);
  assert.deepEqual([out.groups, out.clips, out.missing], [1,2,0]);
  assert.equal(out.bytes, size(out.input) - size(sent));
  assert.equal(out.input[0], extra);
  assert.equal(out.input[1], sent[1]);
  assert.equal(out.input[2].unknown, sent[2].unknown);
  const result = out.input[2].output;
  assert.equal(result[0], sent[2].output[0]);
  assert.equal(result[1], sent[2].output[1]);
  assert.equal(result[2].unknown, "preserve");
  assert.match(result[2].text, /Attached #1 revision 1 \[0,4\)s WAV/);
  assert.match(result[4].text, /Attached #2 revision 2 \[1,2.5\)s WAV \(repacked\)/);
  assert.deepEqual(sounds(out.input), clips.map(c => c.data));
  assert.deepEqual(input, original);
  assert.deepEqual(sent.slice(1), original);
  assert.deepEqual(projectAudio(input, sent, [binding], restore, out.bytes), out);
});

test("string output, bare part and timer use exact JSON budgets, including the last byte", () => {
  const {marker, input, output, restore, binding} = fixture();
  for (const value of [marker, [part(marker)], [header, part(marker)]]) {
    output.output = value;
    const full = projectAudio(input, input, [binding], restore, budget);
    assert.equal(full.clips, 2);
    assert.equal(full.bytes, size(full.input) - size(input));
    for (const max of [0, full.bytes-1]) {
      let reads = 0;
      const fail = projectAudio(input, input, [binding], () => { reads++; return []; }, max);
      assert.equal(reads, 0);
      assert.equal(fail.missing, 1);
      assert.match(JSON.stringify(fail.input), /Audio unavailable.*limit/);
      assert.deepEqual(sounds(fail.input), []);
      assert(size(fail.input) <= size(input) + max);
    }
  }
});

test("both request versions must agree with the unique host call and output", () => {
  const {item, output, input, marker, binding} = fixture();
  const changed: Json[][] = [
    [], [item], [output], [output,item], [item,output,output], [item,item,output],
    [item,{role:"user"},output], [item,{type:"compaction"},output],
    [item,output,{type:"message",content:[part("copy "+marker)]}],
    [item,output,{type:"message",metadata:{copy:binding.group.receipt}}],
    [item,output,{id:item.id}], [item,output,{call_id:binding.call.nested}],
    ...[{name:"wait"},{input:"different"},{namespace:"other"},{role:"developer"},
      {id:"other"},{turn_id:"expired"},{status:"failed"}].map(p => [{...item,...p}, output]),
    ...[{output:"no marker"},{output:[header,part(marker)]},{output:[part(marker),part(marker)]},
      {output:"copied "+marker},{call_id:"other"},{id:"other"},{role:"user"},{isError:true},
      {type:"function_call_output"},{internal_chat_message_metadata_passthrough:{turn_id:"other"}}]
      .map(p => [item,{...output,...p}]),
  ];
  let reads = 0;
  const deny = () => { reads++; return []; };
  for (const bad of changed) {
    for (const [original, sent] of [[bad,input],[input,bad]]) {
      const out = projectAudio(original, sent, [binding], deny, budget);
      assert.equal(out.missing, 1);
      assert.deepEqual(sounds(out.input), []);
    }
  }
  for (const host of [{...binding, output:undefined}, {...binding, output:{...output, output:"lost"}},
      {...binding, item:{...item, input:"different"}}]) {
    const out = projectAudio(input, input, [host], deny, budget);
    assert.equal(out.unknownMedia, false);
    assert.match(JSON.stringify(out.input), /Audio unavailable.*original tool call and result/);
  }
  assert.equal(reads, 0);
});

test("omitted markers, waits, failed commands and mixed output cannot become receipts", () => {
  const {marker, input, output, binding, restore} = fixture();
  for (const value of ["missing", [part("Script running with cell ID 42"), part(marker)],
      [part(marker), part("extra")], [{type:"input_image"}, part(marker)], [part("copied "+marker)],
      ...[{exit_code:1}, {error:true}, {output:"other"}, {chunk_id:null}, {session_id:42}].map(change =>
        [header, part(JSON.stringify({...status,...change})), part(marker)])]) {
    output.output = value;
    const out = projectAudio(input, input, [binding], restore, budget);
    assert.equal(out.missing, 1);
    assert.match(JSON.stringify(out.input), /Audio unavailable.*original tool call and result/);
    assert.deepEqual(sounds(out.input), []);
  }
});

test("independent sequential groups replay, overlapping and interchanged results fail closed", () => {
  const a = fixture(1), b = fixture(2);
  const bindings = [b.binding, a.binding];
  const input = [...a.input, ...b.input];
  const restore = (c: AudioCall, r: string) => c === a.binding.call ? a.restore(c,r) : b.restore(c,r);
  const full = projectAudio(input, input, bindings, restore, budget);
  assert.equal(full.groups, 2);
  assert.deepEqual(sounds(full.input), [...a.clips,...b.clips].map(c => c.data));
  for (const bad of [[a.item,b.item,a.output,b.output],[a.item,b.item,b.output,a.output],
      [...b.input,...a.input],[a.item,b.output,b.item,a.output]]) {
    for (const [original, sent] of [[bad,input],[input,bad]]) {
      const out = projectAudio(original, sent, bindings, restore, budget);
      assert.equal(out.missing, 2);
      assert.deepEqual(sounds(out.input), []);
    }
  }
  const extra = {...a.binding, call:{...a.binding.call, nested:"another"}};
  assert.equal(projectAudio(a.input,a.input,[a.binding, extra],restore,budget).groups,0);
});

test("failed verification and expiry report distinct reasons without leaking paths", () => {
  const {binding, clips, input, restore} = fixture();
  for (const read of [() => {throw Error("private/take.wav");}, () => clips.slice(1), () => clips.toReversed()]) {
    const out = projectAudio(input,input,[binding],read,budget);
    assert.equal(out.groups, 0);
    assert.equal(out.unknownMedia, false);
    assert.match(JSON.stringify(out.input), /Audio unavailable.*project access or the saved snapshot/);
    assert.doesNotMatch(JSON.stringify(out.input), /private|CAM-AUDIO-|input_audio/);
  }
  binding.group.expires = Date.now();
  const expired = projectAudio(input,input,[binding],restore,budget);
  assert.match(JSON.stringify(expired.input), /Replay ticket expired/);
});

test("discovery checks both inputs for incompatible media even before the first receipt", () => {
  let reads = 0;
  const image = {type:"input_image", get image_url(){ reads++; throw Error("deferred"); }};
  const clean = [{role:"user", content:[image, part("input_audio in prose is not an attachment")]}];
  const deny = () => { reads++; return []; };
  for (const input of [[], clean]) {
    const out = projectAudio(input,input,[],deny,budget);
    assert.equal(out.unknownMedia, false);
    assert.equal(out.input, input);
  }
  for (const row of [
    {role:"user", content:[{type:"input_audio", get audio_url(){ reads++; throw Error("deferred"); }}]},
    {type:"function_call_output", output:[{type:"input_file"}]},
    {type:"function_call", name:"video_read"},
    {type:"message", content:[{type:"input_video"}]},
    null,
  ]) {
    const mixed = [row] as Json[];
    for (const [original, sent] of [[clean,mixed],[mixed,clean],[mixed,mixed]]) {
      const out = projectAudio(original,sent,[],deny,budget,emptyWindow());
      assert.equal(out.unknownMedia, true);
      assert.equal(out.input, sent);
      assert.equal(out.next, undefined);
      assert.equal(out.bytes, 0);
    }
  }
  assert.equal(reads, 0);
});

test("incompatible media explains blocked project results without touching native parts or spending bytes", () => {
  const {binding, item, output} = fixture();
  const video: VideoGroup = {kind:"video", receipt:"CAM-VIDEO-"+"a".repeat(32), expires:Date.now()+60000,
    views:[{version:"v1", revision:1, file:"private/take.mp4", start:0, end:1, count:1}],
    parts:[part("Attached video")], frames:1, pixels:1, decoded:0, bytes:100};
  const native = {role:"user", content:[{type:"input_audio", audio_url:"preserve"}]};
  let reads = 0;
  for (const group of [binding.group, video]) {
    const result = {...output, output:audioMarker(group)};
    const input = [item, result], mixed = [native, ...input];
    for (const [original,sent] of [[mixed,input],[input,mixed],[mixed,mixed]]) {
      const out = projectAudio(original,sent,[{...binding,group,output:result}],() => {
        reads++;
        return [];
      },0,emptyWindow());
      assert.equal(out.unknownMedia, true);
      assert.deepEqual([out.groups,out.missing,out.bytes,out.next], [0,1,0,undefined]);
      assert.equal(out.input[0], sent[0]);
      assert.match(out.input.at(-1)!.output, group===video ? /^Video unavailable/ : /^Audio unavailable/);
      assert.match(out.input.at(-1)!.output, /existing media.*project clips/i);
      assert.doesNotMatch(out.input.at(-1)!.output, /private|CAM-|retry|cam_listen|cam_view_clip/i);
      assert(size(out.input) <= size(sent));
    }
  }
  assert.equal(reads, 0);
});

test("streaming image getters stay deferred and existing audio/video prevents unknown total size", () => {
  const {binding, input, restore} = fixture();
  let reads = 0;
  const image = {type:"input_image", get image_url(){ reads++; throw Error("deferred"); }};
  const original = [{role:"user",content:[image]}, ...input];
  const sent = [{role:"user",content:[part("image")]}, ...input];
  assert.equal(projectAudio(original,sent,[binding],restore,budget).groups, 1);
  assert.equal(projectAudio(original,original,[binding],restore,budget).groups, 1);
  const deferred = Object.getOwnPropertyDescriptor(image, "image_url")!;
  const extended = structuredClone(input);
  Object.defineProperty(extended[1], "image_url", deferred);
  Object.defineProperty(extended[1].output.at(-1), "image_url", deferred);
  const projected = projectAudio(input,extended,[binding],restore,budget);
  assert.equal(projected.groups, 1);
  assert.equal(Object.getOwnPropertyDescriptor(projected.input[1],"image_url")?.get, deferred.get);
  assert.equal(Object.getOwnPropertyDescriptor(projected.input[1].output[2],"image_url")?.get, deferred.get);
  assert.equal(reads, 0);
  for (const type of ["input_audio","input_video","input_file"]) {
    const native = {role:"user", content:[{type, source:"preserve"}]};
    const mixed = [native,...input];
    const out = projectAudio(mixed,mixed,[binding],restore,budget);
    assert.equal(out.groups, 0);
    assert.equal(out.input[0], native);
    assert.match(JSON.stringify(out.input[2]), /Audio unavailable.*media/);
  }
});

// A low sample rate exercises the local duration guard without allocating a
// 64 MiB fixture. Each 24 Hz mono frame costs 2,000 bytes at 24 kHz PCM16.
function mono(n: number, frames: number) {
  const f = fixture(n);
  const data = Buffer.from(f.clips[0].data.subarray(0, 44 + frames * 2));
  data.writeUInt32LE(data.length-8, 4);
  data.writeUInt32LE(24, 24);
  data.writeUInt32LE(48, 28);
  data.writeUInt32LE(data.length-44, 40);
  const { data: pcm, ...facts } = renderWav(data);
  const view = {...f.clips[0].view, ...facts, bytes:data.length,
    digest:createHash("sha256").update(data).digest("hex")};
  f.binding.group.views = [view];
  f.output.output = [part(audioMarker(f.binding.group))];
  return {...f, restore:() => [{view, data:pcm}]};
}

test("the duration guard includes previous groups and rejects a single excess source frame", () => {
  const boundary = Math.floor(64 * 1024 ** 2 / 2000);
  const a = mono(1, 1);
  for (const extra of [0, 1]) {
    const b = mono(2, boundary-1+extra);
    const input = [...a.input, ...b.input];
    let reads = 0;
    const out = projectAudio(input,input,[a.binding,b.binding],call => {
      reads++;
      return call === a.binding.call ? a.restore() : b.restore();
    },budget);
    assert.equal(out.groups, 2-extra);
    assert.equal(out.missing, extra);
    assert.equal(reads, 2-extra);
    assert(out.bytes >= 0);
    if (extra) assert.match(JSON.stringify(out.input[3]), /Audio unavailable.*limit/);
  }
  const tiny = projectAudio(a.input,a.input,[a.binding],a.restore,0);
  assert.equal(tiny.groups, 0);
  assert.equal(tiny.bytes, 0);
});

test("an expired action cannot stall a long turn or resurrect an exited position", () => {
  const rows = Array.from({ length: 24 }, (_, i) => mono(i + 1, 80));
  let window = emptyWindow("batch");
  for (let n = 1; n <= rows.length; n++) {
    const current = rows.slice(0, n), input = current.flatMap(r => r.input);
    if (n === 3) rows[0].binding.group.expires = Date.now() - 1;
    const out = projectAudio(input, input, current.map(r => r.binding), call => {
      const row = rows[call.cutoff / 2 - 1];
      assert(!window.exited.has(row.binding.group.receipt));
      assert(row.binding.group.expires > Date.now());
      return row.restore();
    }, budget, window);
    assert.equal(out.missing, Number(n >= 3));
    if (n >= 3) assert.match(JSON.stringify(out.input[1]), /expired/);
    assert(out.groups <= 6);
    assert.equal(sounds([out.input.at(-1)!]).length, 1);
    assert(out.next);
    window = out.next;
  }
  assert.equal(window.confirmed.size, 24);
  assert.equal(window.exited.size, 19);
});

test("old audio may leave for a fresh pair, keeping image and log positions and the full ordered pair", () => {
  const old = mono(1, 100), pair = fixture(2);
  const first = projectAudio(old.input, old.input, [old.binding], old.restore, budget, emptyWindow());
  assert(first.next);
  const image = { type: "message", role: "developer", content: [{ type: "input_image", image_url: "preserve" }] };
  const log = { type: "function_call_output", call_id: "other", output: "unchanged" };
  const input = [image, ...old.input, log, ...pair.input];
  const cost = projectAudio(pair.input, pair.input, [pair.binding], pair.restore, budget).bytes;
  const run = (hard: number, soft: number) => projectAudio(input, input, [old.binding, pair.binding],
    (call, receipt) => call === old.binding.call ? old.restore() : pair.restore(call, receipt), hard, first.next, soft);
  for (const out of [run(cost, cost), run(budget, cost - 1)]) {
    assert.deepEqual([out.groups, out.omitted, out.missing], [1, 1, 0]);
    assert(out.next?.exited.has(old.binding.group.receipt));
    for (const i of [0, 1, 3, 4]) assert.equal(out.input[i], input[i]);
    assert.match(out.input[2].output[0].text, /Audio attached here in an earlier completed request/);
    assert(size(out.input) <= size(input) + cost);
    assert.deepEqual(sounds(out.input), pair.clips.map(c => c.data));
  }
  const denied = run(cost - 1, cost - 1);
  assert.match(JSON.stringify(denied.input.at(-1)), /Request limit/);
  assert.equal(sounds([denied.input.at(-1)!]).length, 0);
  assert(!denied.next?.confirmed.has(pair.binding.group.receipt));
});
