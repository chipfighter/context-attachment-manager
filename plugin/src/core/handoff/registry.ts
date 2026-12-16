// An observed turn is only a locator until the host has actually committed it.
// The store has no titles, ratings, paths, pixel buffers or bearer references.
import { checkRevision, decisions, intent, matchesTopic, mayRevise, namedRevision, privateOnly, safeField,
  stillDiscussing, topicOf, type Design } from "./match.ts";
import { lifetime, seal, type Batch, type Host, type Ledger, type Store, type Witness } from "./store.ts";

export type Upload = { id: string; digest: string; note: string | null; supported: boolean; data: () => string | null };
export type Input = { id: string; prompt: string; uploads: Upload[]; complete: boolean };
type Located = { witness: Witness; input: Input };
type Current = Located & { actor: string; profiles: string; store: Store; now: number; history: Input[] };
type Read = (w: Witness) => Input;
type Feedback = { version: number; words: string };
export type Match = {
  revision: string; local: boolean; visual: boolean;
  entries: (Design & { upload: Upload })[];
  feedback: Feedback[];
  delivered: () => void;
};

const participant = (w: Witness) => w.host + ":" + w.session;
const same = (a: Witness, b: Witness) => participant(a) === participant(b) && a.turn === b.turn;
function evaluate(batch: Batch, read: Read, target: Witness) {
  const source = read(batch.origin);
  if (!source.complete || !source.uploads.length || source.uploads.length > 20) return null;
  const entries = source.uploads.flatMap((upload, i) => upload.note && upload.supported
    ? [{ id: upload.id, ordinal: i + 1, note: upload.note, upload }] : []);
  // Never silently renumber a missing version. The first release only transfers
  // a whole, identified set. Partial or mixed sets may conceal a rejection.
  if (entries.length !== source.uploads.length || entries.some(entry => !safeField(entry.note))) return null;
  const topic = topicOf(entries[0].note);
  if (!topic || entries.some(d => topicOf(d.note) !== topic)) return null;
  const feedback: Feedback[] = [];
  for (const w of [batch.origin, ...batch.changes]) {
    const turn = read(w);
    if (!turn.complete && !same(w, target)) return null;
    if (privateOnly(turn.prompt)) return null;
    const said = decisions(namedRevision(turn.prompt, entries[0].note) ?? turn.prompt, entries);
    if (!said.length && (w !== batch.origin || mayRevise(turn.prompt))) return null;
    for (const { id, text } of said) {
      const design = entries.find(d => d.id === id);
      if (!design || !safeField(text)) return null;
      feedback.push({ version: design.ordinal, words: text });
    }
  }
  return { entries, feedback, topic };
}

// Only a previously observed association may carry a user's later edit back.
// Two writers that haven't seen each other's versions cannot establish order.
function revise(batch: Batch, current: Current) {
  const who = participant(current.witness);
  if (batch.changes.some(w => same(w, current.witness))) return;
  if (batch.seen[who].revision !== batch.changes.length || batch.changes.length >= 24) {
    batch.conflict = true;
    return;
  }
  batch.changes.push(current.witness);
  batch.at = current.now;
  batch.seen[who] = { revision: batch.changes.length, turn: current.input.id };
}

function refersTo(batch: Batch, current: Current, read: Read): boolean {
  const seen = batch.seen[participant(current.witness)];
  if (!seen) return false;
  const previous = current.history.findIndex(t => t.id === seen.turn);
  if (previous < 0) return false;
  const between = current.history.slice(previous + 1, -1);
  if (between.some(t => t.uploads.length)) return false;
  const note = read(batch.origin).uploads[0]?.note;
  if (!note) return false;
  if (namedRevision(current.input.prompt, note)) return true;
  return mayRevise(current.input.prompt) && between.every(t => stillDiscussing(t.prompt) || matchesTopic(t.prompt, note));
}

// Recording a link before a successful response would let the next user
// comment edit a design the receiving model never saw.
function delivered(current: Current, candidate: Batch) {
  const { store, profiles, witness, actor } = current;
  const ledger = store.read();
  if (!ledger || ledger.profiles !== profiles || ledger.actors[witness.host] && ledger.actors[witness.host] !== actor) return;
  const batch = ledger.batches.find(b => b.origin.proof === candidate.origin.proof);
  if (!batch || batch.conflict || batch.changes.length !== candidate.changes.length) return;
  const who = participant(witness);
  if (batch.seen[who]?.turn === witness.turn || !batch.seen[who] && Object.keys(batch.seen).length >= 32) return;
  ledger.actors[witness.host] = actor;
  batch.seen[who] = {revision: batch.changes.length, turn: witness.turn};
  store.save(ledger);
}

export function lookup(current: Current, read: Read, observe: boolean): Match | null {
  const { store, profiles, actor, input, witness, now } = current;
  const { host } = witness;
  const who = participant(witness);
  let ledger: Ledger | null = store.read();
  if (ledger && (ledger.profiles !== profiles || ledger.actors[host] && ledger.actors[host] !== actor)) {
    // A new identity can start from its own fresh upload, never by inheriting
    // associations from an earlier login.
    if (!input.uploads.length || !observe) return null;
    ledger = null;
  }
  ledger ??= { profiles, actors: {}, batches: [] };
  ledger.actors[host] = actor;
  ledger.batches = ledger.batches.filter(b => now >= b.at && now - b.at < lifetime);
  const batches = ledger.batches;
  if (privateOnly(input.prompt)) {
    if (observe && batches.some(b => b.seen[who])) {
      ledger.batches = batches.filter(b => !b.seen[who]);
      store.save(ledger);
    }
    return null;
  }
  if (input.uploads.length) {
    if (!observe || !input.uploads.some(u => u.supported) || batches.some(b => same(b.origin, witness))) return null;
    // Never silently drop another possible match to make room for this one.
    if (batches.length >= 32) {
      for (const b of batches) b.conflict = true;
    } else {
      batches.push({ origin: witness, seen: { [who]: {revision: 0, turn: input.id} }, changes: [], at: now });
    }
    store.save(ledger);
    return null;
  }
  if (!batches.length) return null;
  const kind = intent(input.prompt);
  const change = checkRevision(input.prompt);
  if (observe && change) {
    // "Use version one" after a topic change cannot revise an old design.
    const linked = batches.filter(b => refersTo(b,current,read));
    if (linked.length === 1) revise(linked[0], current);
    else for (const batch of linked) batch.conflict = true;
    if (linked.length) store.save(ledger);
  }
  if (!kind || (change && kind === "decision")) return null;
  // Never backfill the receiver's history. It is only negative evidence when
  // an old local upload could already be the subject of this request.
  if (current.history.some(t => t !== input && t.uploads.length &&
      !batches.some(b => participant(b.origin) === who && b.origin.turn === t.id) &&
      t.uploads.some(u => !u.note || !safeField(u.note) || !topicOf(u.note) || matchesTopic(input.prompt, u.note)))) return null;
  let match: Match | null = null;
  let found: Batch | undefined;
  for (const batch of batches) {
    // A complete batch of other named subjects is not a competitor. Never
    // make the same assumption for a missing or partially written source.
    const source = read(batch.origin);
    if (source.complete && source.uploads.length && source.uploads.every(u =>
      u.note && safeField(u.note) && topicOf(u.note) && !matchesTopic(input.prompt, u.note))) continue;
    const candidate = evaluate(batch, read, witness);
    if (!candidate) return null; // unverified is different from no match
    const { entries, feedback } = candidate;
    if (!matchesTopic(input.prompt, entries[0].note)) continue;
    if (batch.conflict || found) return null;
    const local = participant(batch.origin) === who;
    // A → B → fresh A is a cross-agent continuation only when B contributed
    // the latest decision. An ordinary new A chat cannot search other A chats.
    if (batch.origin.host === host && (batch.changes.at(-1) ?? batch.origin).host === host) return null;
    if (kind === "decision" && !feedback.length) return null;
    const revision = seal(store.key, "match", store.id, profiles, actor, witness.proof, batch.origin, batch.changes,
      entries.map(d => [d.id, d.note, d.upload.digest]), feedback);
    match = { revision, local, visual: kind === "visual", entries, feedback, delivered: () => delivered(current, batch) };
    found = batch;
  }
  if (found && Object.keys(found.seen).length >= 32 && found.seen[who] === undefined) return null;
  return match;
}

export function forgetSession(store: Store, host: Host, session: string) {
  const ledger = store.read();
  if (!ledger) return;
  const removed = (w: Witness) => w.host === host && w.session === session;
  ledger.batches = ledger.batches.filter(b => ![b.origin,...b.changes].some(removed));
  for (const b of ledger.batches) delete b.seen[host + ":" + session];
  store.save(ledger);
}
