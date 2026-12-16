// The two clients share an engine, not a transcript. The only inputs here
// come from the proxy after first-party route checks and the Claude mod.
import { setTimeout as sleep } from "node:timers/promises";
import { currentLang } from "./adapters/codex/language.ts";
import { wirePrompt, type Offer } from "./adapters/protocols/handoff.ts";
import { LruCache } from "./core/memory.ts";
import { THREAD_ID } from "./core/selection.ts";
import { handoffBrief } from "./core/handoff/brief.ts";
import { checkRevision, intent, mayRevise, namedRevision, privateOnly } from "./core/handoff/match.ts";
import { newRef, verifyReceipt } from "./core/handoff/receipt.ts";
import { forgetSession, lookup } from "./core/handoff/registry.ts";
import { handoffEnabled, handoffStore, seal, type Witness } from "./core/handoff/store.ts";
import { nativeReadBudget, nativeSession, readNativeBatch, type NativeSession, type NativeTurn } from "./handoff-native.ts";
import { actorFor, profileStamp, selectionProof, type Homes, type Peer } from "./handoff-scope.ts";

type Json = Record<string, any>;
type Wire = NonNullable<ReturnType<typeof wirePrompt>>;
type Grant = {
  turn: string; revision: string; refs: string[]; brief: string;
  calls: Map<string, string>;
};
const nameOf = (p: Peer) => p.host + ":" + p.session;
const same = (values: string[], expected: string[]) => values.length === expected.length && values.every((v,i) => v === expected[i]);

export class Handoff {
  private readonly root: string;
  private readonly homes: Homes;
  private readonly now: () => number;
  private readonly prompts = new LruCache<string>(128);
  private readonly grants = new LruCache<Grant>(64, g => g.brief.length * 2 + 2048);
  private readonly decided = new LruCache<true>(1024);
  private readonly preparing = new Map<string, Promise<Offer | null>>();
  constructor(root: string, homes: Homes, now = Date.now) {
    this.root = root;
    this.homes = homes;
    this.now = now;
  }

  // Events cannot supply a source, a project directory, a prompt or any tool arguments.
  event(input: Json) {
    if (!input || typeof input !== "object" || Object.keys(input).some(k => !["session","promptId","event"].includes(k))) return false;
    const { event, session, promptId } = input;
    if (typeof session !== "string" || !THREAD_ID.test(session)) return false;
    const who = "claude:" + session;
    if (event === "clear") {
      this.prompts.delete(session);
      this.grants.delete(who);
      try {
        const view = nativeSession("claude", session, this.homes.claude);
        const store = view && handoffStore(this.root, view.project);
        if (store) forgetSession(store, "claude", session);
      } catch { /* already inaccessible */ }
      return true;
    }
    if (typeof promptId !== "string" || !THREAD_ID.test(promptId)) return false;
    if (event === "prompt") {
      if (this.prompts.get(session) !== promptId) this.grants.delete(who);
      this.prompts.set(session, promptId);
    } else if (event === "end") {
      if (this.prompts.get(session) === promptId) {
        this.prompts.delete(session);
        this.grants.delete(who);
      }
    } else return false;
    return true;
  }

  // Return undefined only for the short interval before the host commits its
  // own user message. A new source is never discovered in a continuation.
  private resolve(peer: Peer, json: Json, wire: Wire | null, observe: boolean) {
    const { host, session } = peer;
    const token = host === "codex" ? peer.turn : this.prompts.get(session);
    if (!token || !handoffEnabled(this.root)) return null;
    const profiles = profileStamp(this.homes);
    const budget = nativeReadBudget();
    const view = nativeSession(host, session, this.homes[host], budget);
    if (budget.exceeded) return null;
    const input = view?.turns.at(-1);
    if (!view || !input || (host === "codex" ? input.id : input.promptId) !== token) return undefined;
    if (input.complete || host === "codex" && !input.cam ||
        (wire && (input.prompt !== wire.prompt || !same(input.uploads.map(u => u.digest), wire.uploads)))) return null;
    const store = handoffStore(this.root, view.project);
    if (!store) return null;
    const actor = actorFor(peer, view, store.key, json);
    if (!actor) return null;
    const proof = (p: Peer, src: NativeSession, turn: NativeTurn): Witness => ({
      host: p.host, session: p.session, turn: turn.id,
      proof: seal(store.key, "observed", store.id, p.host, p.session, src.owner, turn.id,
        turn.promptId, turn.prompt, turn.uploads.map(u => [u.id, u.digest]), selectionProof(this.root, p.host, p.session, src)),
    });
    const witness = proof(peer, view, input);
    const views = new Map<string,NativeSession>([[nameOf(peer),view]]);
    const registered = new Set<string>();
    const read = (w: Witness) => {
      const key = nameOf(w);
      const src = views.get(key) ?? nativeSession(w.host, w.session, this.homes[w.host], budget);
      if (!src || src.project !== view.project) throw Error("unverified handoff source");
      views.set(key,src);
      const turn = src.turns.find(t => t.id === w.turn);
      if (!turn || w.host === "codex" && (!turn.cam || !src.turns.at(-1)?.cam) ||
          proof(w, src, turn).proof !== w.proof) throw Error("changed handoff source");
      registered.add(key + ":" + turn.id);
      return turn;
    };
    const match = lookup({store, actor, profiles:seal(store.key, "profiles", profiles), witness, input,
      now:this.now(), history:view.turns},read,observe);
    if (!match) return null;
    // A later unobserved choice can supersede the one on file. Never silently
    // fall back to an old decision after a disabled, interrupted or missing turn.
    for (const [key, src] of views) {
      let relevant = false;
      for (const turn of src.turns) {
        if (registered.has(key + ":" + turn.id)) relevant = true;
        else if (relevant && turn !== input && (!turn.complete || turn.uploads.length || mayRevise(turn.prompt) ||
          namedRevision(turn.prompt, match.entries[0].note) || privateOnly(turn.prompt))) return null;
      }
    }
    return { key:store.key, input, match };
  }

  async prepare(peer: Peer, json: Json, delta = false, available = Infinity): Promise<Offer | null> {
    const token = peer.host === "codex" ? peer.turn : this.prompts.get(peer.session);
    if (!token || !THREAD_ID.test(peer.session)) return null;
    const key = nameOf(peer) + ":" + token;
    const pending = this.preparing.get(key);
    if (pending) await pending;
    const task = this.open(peer, json, token, key, delta, available);
    this.preparing.set(key,task);
    try { return await task; }
    finally { if (this.preparing.get(key) === task) this.preparing.delete(key); }
  }

  private async open(peer: Peer, json: Json, token: string, key: string, delta: boolean, available: number): Promise<Offer | null> {
    const { host, session } = peer;
    const who = nameOf(peer);
    try {
      if (peer.host === "claude" && this.prompts.get(session) !== token) return null;
      let grant = this.grants.get(who);
      if (grant && grant.turn !== token) { this.grants.delete(who); grant = undefined; }
      if (!grant && (delta || this.decided.has(key))) return null;
      const list = host === "codex" ? json.input : json.messages;
      if (!Array.isArray(list)) return null;
      const wire = delta ? null : wirePrompt(host,list);
      if (!delta && !wire) return null;
      const observe = !grant && !!wire?.initial;
      // A miss or revocation is also final. A replay must never acquire a
      // different source because a file appeared while the model was working.
      if (observe) this.decided.set(key,true);
      if (!grant && (!observe || !wire || (!wire.uploads.length && !intent(wire.prompt) &&
        !checkRevision(wire.prompt) && !privateOnly(wire.prompt)))) return null;
      let current = this.resolve(peer,json,wire,observe);
      // Only the target's own transcript can be late. Do not wait for a peer.
      for (let n = 0; current === undefined && observe && n < 4; n++) {
        await sleep(30);
        if (host === "claude" && this.prompts.get(session) !== token) return null;
        current = this.resolve(peer,json,wire,observe);
      }
      if (!current || (grant && current.match.revision !== grant.revision)) {
        this.grants.delete(who);
        return null;
      }
      const { match, input } = current;
      if (!grant) {
        const refs = match.visual ? match.entries.map(entry => match.local ? entry.id : newRef()) : [];
        const brief = handoffBrief(currentLang(),host,match,refs);
        if (!brief || Buffer.byteLength(brief) + 512 > available) return null;
        grant = { turn:token, revision:match.revision, refs, brief, calls:new Map() };
        this.grants.set(who,grant);
      }
      const active = grant;
      let left = Math.min(24 * 1024 ** 2, available - Buffer.byteLength(active.brief) - 512);
      const recheck = () => {
        if (this.grants.get(who) !== active) return null;
        try {
          const checked = this.resolve(peer,json,wire,false);
          if (checked?.match.revision === active.revision) return checked;
        } catch { /* revoke below */ }
        this.grants.delete(who);
        return null;
      };
      const delivered = () => {
        if (this.grants.get(who) !== active) return;
        try { match.delivered(); } catch { /* no association for a later edit */ }
      };
      return { brief:active.brief, prompt:input.prompt, valid:() => !!recheck(), delivered, take:(marker,callId,ids) => {
        if (!active.refs.length || match.local || this.grants.get(who) !== active) return null;
        try {
          const checked = recheck();
          if (!checked) return null;
          const item = host === "codex" ? checked.input.calls?.find(c => c.callId === callId) : null;
          if (host === "codex" && (!item || !(item.name === "exec" || /(?:^|__)cam_view_image$/.test(item.name)))) return null;
          const refs = verifyReceipt(marker,checked.key,host,session,token,item?.id ?? callId);
          if (!refs || (ids && !same(ids,refs)) || (host === "claude" && !ids)) return null;
          if (active.calls.has(callId) ? active.calls.get(callId) !== marker : active.calls.size >= 20) return null;
          const picks = refs.map(ref => checked.match.entries[active.refs.indexOf(ref)]);
          if (picks.some(entry => !entry)) return null;
          const batch = readNativeBatch(picks.map(entry => entry.upload));
          if (!batch) return null;
          const bytes = batch.reduce((n,image) => n + image.length + 256, 0);
          if (bytes > left) return null;
          left -= bytes;
          active.calls.set(callId,marker);
          return batch.map((data,i) => ({ref:refs[i],data}));
        } catch { return null; }
      }};
    } catch {
      this.grants.delete(who);
      return null;
    }
  }
}
