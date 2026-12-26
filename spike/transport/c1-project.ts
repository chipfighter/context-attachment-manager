// C1 probe only. The caller supplies authenticated output bindings, never
// derive them from the request marker. This is not an authorization API.
import assert from "node:assert/strict";

type Json = Record<string, any>;
export type AudioSlot = { callId: string; marker: string; wav: Buffer };

export function projectAudio(input: Json[], slots: AudioSlot[]) {
  if (!slots.length) return { input, count: 0 };
  const pending = new Map<string, AudioSlot>();
  const seen = new Set<string>();
  for (const slot of slots) {
    assert(slot.callId && slot.marker && !pending.has(slot.callId) && !seen.has(slot.marker), "ambiguous receipt");
    assert(slot.wav.length >= 44 && slot.wav.toString("ascii",0,4) === "RIFF" &&
      slot.wav.toString("ascii",8,12) === "WAVE", "invalid fixture WAV");
    pending.set(slot.callId, slot);
    seen.add(slot.marker);
  }
  let count = 0;
  const matched = new Set<string>();
  const result = input.map(item => {
    if (!["function_call_output", "custom_tool_call_output"].includes(item.type)) return item;
    const parts = typeof item.output === "string" ? [{ type: "input_text", text: item.output }] : item.output;
    const slot = pending.get(item.call_id);
    if (!Array.isArray(parts)) return item;
    const markers = parts.filter(p => p?.type === "input_text" && seen.has(p.text));
    if (!slot && !markers.length) return item;
    assert(slot && !matched.has(slot.callId) && markers.length === 1 && markers[0].text === slot.marker, "receipt position mismatch");
    assert(!parts.some(p => p?.type === "input_audio"), "unexpected original");
    matched.add(slot.callId);
    count++;
    const output = parts.flatMap(p => p === markers[0] ?
      [p, { type: "input_audio", audio_url: "data:audio/wav;base64," + slot.wav.toString("base64") }] : [p]);
    return { ...item, output };
  });
  assert.equal(count, pending.size, "missing audio output");
  return { input: result, count };
}
