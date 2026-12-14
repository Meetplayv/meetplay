// Permanent usage record: who was in a call, for how long, with which features.
//
// Separate from participant_sessions (attendance), which is deleted with the
// room. Nothing in here may ever fail a call, so every write is fire-and-forget
// with a logged error.
import { getUserById } from '../db/queries.js';
import { adminStore } from '../db/adminStore.js';
import type { CallFeature } from '../db/adminTypes.js';
import { isUuid } from '../utils/ids.js';

export interface Person {
  personKey: string;
  userId: string | null;
}

interface ParticipantLike {
  id: string;
  name?: string | null;
  is_host?: boolean;
  user_id?: string | null;
}

/**
 * Who is behind a participant row. `participants.user_id` holds an account id
 * for signed-in people and a random browser id for guests; only a match in
 * `users` tells them apart.
 */
export async function resolvePerson(p: ParticipantLike): Promise<Person> {
  if (!p.user_id) return { personKey: `anon:${p.id}`, userId: null };
  const account = isUuid(p.user_id) ? await getUserById(p.user_id) : null;
  return account
    ? { personKey: `user:${account.id}`, userId: account.id }
    : { personKey: `guest:${p.user_id}`, userId: null };
}

const TICK_MS = 30_000;

interface Meter {
  /** Open sockets for this participant. A reconnect can briefly overlap. */
  sockets: number;
  /** Time up to here has been recorded. Shared, so overlap is not counted twice. */
  last: number;
  person: Promise<Person>;
  timer: NodeJS.Timeout;
}
const meters = new Map<string, Meter>();

function warn(e: unknown) {
  console.warn('[usage] write failed:', (e as Error)?.message ?? e);
}

async function flush(roomId: string, p: ParticipantLike, m: Meter): Promise<void> {
  const seconds = Math.max(0, Math.floor((Date.now() - m.last) / 1000));
  m.last += seconds * 1000;
  const person = await m.person;
  await adminStore.addAttendance(
    {
      participant_id: p.id,
      day: new Date().toISOString().slice(0, 10),
      room_id: roomId,
      person_key: person.personKey,
      user_id: person.userId,
      display_name: p.name ?? null,
      is_host: Boolean(p.is_host),
    },
    seconds,
  );
}

/** Start timing a connected participant. Call the result when the socket closes. */
export function startMeter(roomId: string, p: ParticipantLike): () => void {
  let m = meters.get(p.id);
  if (m) {
    m.sockets++;
  } else {
    const created: Meter = {
      sockets: 1,
      last: Date.now(),
      person: resolvePerson(p),
      timer: setInterval(() => void flush(roomId, p, created).catch(warn), TICK_MS),
    };
    created.timer.unref();
    meters.set(p.id, created);
    m = created;
    void adminStore.recordCallStart(roomId).catch(warn);
    // Zero-second write now, so even a visit shorter than one tick is counted.
    void flush(roomId, p, created).catch(warn);
  }
  const meter = m;
  return () => {
    void flush(roomId, p, meter).catch(warn);
    if (--meter.sockets <= 0) {
      clearInterval(meter.timer);
      meters.delete(p.id);
    }
  };
}

// Features are a yes/no per call, so only the first use needs a write.
const seen = new Map<string, Set<CallFeature>>();

export function noteFeature(roomId: string, feature: CallFeature): void {
  let set = seen.get(roomId);
  if (!set) seen.set(roomId, (set = new Set()));
  if (set.has(feature)) return;
  set.add(feature);
  void adminStore.markCallFeature(roomId, feature).catch((e) => {
    set.delete(feature); // let the next use retry
    warn(e);
  });
}

/** The room is gone (ended or purged). */
export function closeCall(roomId: string): void {
  seen.delete(roomId);
  void adminStore.recordCallEnd(roomId).catch(warn);
}
