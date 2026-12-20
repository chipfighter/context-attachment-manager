// The only measured units here are wire bytes and item counts. Model input
// includes inherited WS history, even when only the last result went over the wire.
import assert from "node:assert/strict";
import { ledger, type LedgerEvent } from "./eval-v20-ledger.ts";
import { relative } from "./eval-v20-upload.ts";
import { wirePolicy, type Delivered } from "./eval-v20-wire-policy.ts";

type Quantity = { text: number; images: number };
type Part = Quantity & { key: string };
type Frame = { step: number; kind: Delivered["row"]["kind"]; bytes: number;
  input: Quantity; prefix: Quantity; output: number };
type Mode = Delivered["mode"];

function part(item: Delivered["call"]): Part {
  let images = 0;
  const text = JSON.stringify(item, (k, v) => {
    if (k !== "image_url") return v;
    images++;
    return "";
  });
  // Compare the actual URL too. Never charge base64 as ordinary text.
  return { key: JSON.stringify(item), text: Math.ceil(Buffer.byteLength(text) / 4), images };
}
function size(parts: Part[]): Quantity {
  return parts.reduce((a, p) => ({ text: a.text + p.text, images: a.images + p.images }), { text: 0, images: 0 });
}

export class Meter {
  frames: Frame[] = [];
  private previous: Part[] = [];

  accept({ row, call, items, mode }: Delivered) {
    assert.equal(row.step, this.frames.length + 1);
    const last = this.frames.at(-1);
    if (last) {
      // The call that led to this result was the previous assistant output.
      // The first call is already in the initial fixture. The final output is empty.
      const action = part(call);
      last.output = action.text;
      this.previous.push(action);
    }
    const sent = items.map(part);
    assert.equal(size(sent).images, row.originals);
    const effective = row.kind === "delta" ? this.previous.concat(sent) :
      [{ key: "base", text: mode === "native" ? 7000 : 7100, images: 0 }, ...sent];
    let first = 0;
    while (first < this.previous.length && this.previous[first].key === effective[first]?.key) first++;
    this.frames.push({ step: row.step, kind: row.kind, bytes: row.encoded, input: size(effective),
      prefix: size(effective.slice(0, first)), output: 0 });
    this.previous = effective;
  }

  sameEnd(other: Meter) {
    return this.previous.length === other.previous.length &&
      this.previous.every((p, i) => p.key === other.previous[i].key);
  }
}

export function priceFrames(frames: Frame[], image: number, loss: number, ceiling = Infinity) {
  assert(loss >= 0 && loss <= 1 && Number.isSafeInteger(image) && image >= 0);
  const events: LedgerEvent[] = [];
  const tokens = (x: Quantity) => x.text + x.images * image;
  for (const r of frames) {
    if (r.bytes > ceiling) return null;
    const reconnect = r.kind === "rollover" || r.kind === "drop";
    const warm = tokens(r.prefix);
    events.push({ attemptId: String(r.step), step: r.step, source: "estimate", status: "completed",
      input: tokens(r.input), cached: warm - (reconnect ? Math.round(warm * loss) : 0),
      output: r.output, bytes: r.bytes, write: 0 });
  }
  return ledger(events, relative).total;
}

export function decompose(input: number, uncached: number, output: number, cost: number) {
  const rates = relative.base;
  const parts = { volume: input * rates.cached, miss: uncached * (rates.plain - rates.cached),
    generation: output * rates.output };
  assert.equal(parts.volume + parts.miss + parts.generation, cost);
  return { ...parts, cost };
}

// Endpoints of an affine stress test. Interpolate expected loss, ignoring
// per-event rounding. Outside the interval there is no reversal.
export function crossing(warm: number, cold: number) {
  return warm === cold || warm * cold > 0 ? null : warm / (warm - cold);
}

export async function wireCosts(full = false, screens = 54) {
  const meters = () => ({ native: new Meter(), current: new Meter(), bounded: new Meter(), absolute: new Meter() });
  const continuous = meters(), interrupted = meters();
  const wire = await wirePolicy({ screens, observe: event =>
    (event.interrupted ? interrupted : continuous)[event.mode].accept(event) });
  function study(all: typeof continuous, physical: typeof wire.continuous) {
    for (const mode of Object.keys(all) as Mode[]) {
      const f = all[mode].frames;
      assert.equal(f.length, wire.scene.steps);
      assert.equal(f.reduce((n, r) => n + r.input.images, 0), physical[mode].originalSteps);
      assert.equal(f.reduce((n, r) => n + r.bytes, 0), physical[mode].totalEncoded);
    }
    const avoided = physical.current.rollovers.length - physical.bounded.rollovers.length;
    const extra = physical.bounded.originalSteps - physical.current.originalSteps;
    const scenarios = [64, 250, 700, 1500].map(image => {
      const trials = [0, 0.1, 1].map(loss => {
        const price = (mode: Mode) => priceFrames(all[mode].frames, image, loss)!;
        const native = price("native"), current = price("current"), bounded = price("bounded");
        const diff = decompose(bounded.input! - current.input!, bounded.uncached! - current.uncached!,
          bounded.output! - current.output!, bounded.cost! - current.cost!);
        return { loss, native: native.cost, current: current.cost, bounded: bounded.cost, diff,
          vsCurrent: 100 * diff.cost / current.cost!, vsNative: 100 * (bounded.cost! / native.cost! - 1),
          ...(full ? { totals: { native, current, bounded } } : {}) };
      });
      return { image, extraImageInput: image * extra, trials,
        equalLoss: crossing(trials[0].diff.cost, trials.at(-1)!.diff.cost) };
    });
    const eligible = [640 * 1024, 1024 ** 2].map(ceiling => ({ ceiling,
      complete: (["native", "current", "bounded"] as const).filter(k => !!priceFrames(all[k].frames, 700, 0, ceiling)) }));
    return { avoided, extra, sameEnd: all.current.sameEnd(all.bounded), eligible, scenarios,
      ...(full ? { frames: { native: all.native.frames, current: all.current.frames, bounded: all.bounded.frames } } : {}) };
  }
  return { scene: wire.scene, continuous: study(continuous, wire.continuous),
    interrupted: study(interrupted, wire.interrupted) };
}

if (import.meta.main) {
  process.env.CAM_LANG = "zh";
  process.env.CAM_MAX_BODY_MIB = "256";
  console.log(JSON.stringify(await wireCosts(process.argv.includes("--full")), null, 2));
}
