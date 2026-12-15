import { v4 as uuid } from 'uuid';
import { withSummary, type RecapBase, type RecapData } from './recapSummary.js';
import { mergeTurnRows } from '../stt/turnText.js';
import { attendancePercent, countsAsAttended } from '../attendance/rules.js';

// ─── Types ──────────────────────────────────────────────────

export interface RoomRow {
  id: string;
  name: string | null;
  password_hash: string | null;
  host_participant_id: string | null;
  /** Stable client identity of the room's owner (survives row churn). */
  host_user_id: string | null;
  /**
   * Durable ACCOUNT link: `users.id` of the signed-in creator, or null for a
   * guest-created room. Distinct from host_user_id, which still governs
   * in-call host powers (see routes/rooms.ts owner-heal). Set on create only.
   */
  owner_user_id: string | null;
  transcription_enabled: boolean;
  state: 'active' | 'locked' | 'ended';
  created_at: string;
  ended_at: string | null;
}

export interface ParticipantRow {
  id: string;
  room_id: string;
  name: string;
  is_host: boolean;
  is_muted: boolean;
  is_camera_off: boolean;
  /**
   * Host granted this person a microphone. Above the room-size gate a mic is
   * only heard when it is unmuted AND allowed, so this is the flag the host's
   * "allow mic" button sets. Defaults false, including for the host.
   */
  mic_allowed: boolean;
  joined_at: string;
  livekit_identity: string | null;
  user_id: string | null;
  /** Attendance record — distinct from `name`, which is only a display handle. */
  full_name: string | null;
  matric_number: string | null;
}

/**
 * One continuous stretch of presence. `left_at === null` means still in the
 * call. A reconnect extends this row (see openParticipantSession) so total
 * attendance is never split by a dropped socket.
 */
export interface ParticipantSessionRow {
  id: string;
  room_id: string;
  participant_id: string;
  joined_at: string;
  last_seen_at: string;
  left_at: string | null;
}

export interface ChatMessageRow {
  id: string;
  room_id: string;
  participant_id: string;
  content: string;
  created_at: string;
}

export interface TranscriptEventRow {
  id: string;
  room_id: string;
  participant_id: string;
  text: string;
  is_final: boolean;
  /** Full text of the turn this row belongs to (resumed turns); display only. */
  turn_text: string | null;
  /** Identity of that turn (see Utterance.turnSeq); display only. */
  turn_seq: number | null;
  /** NaijaVox's re-hearing, when it overrode Deepgram for this span. */
  corrected_text: string | null;
  /** Why the override fired (e.g. marker_strong); null when it did not. */
  correction_reason: string | null;
  created_at: string;
}

export interface GameRoundRow {
  id: string;
  room_id: string;
  game_type: string;
  state: string;
  round_data: unknown;
  started_at: string;
  ended_at: string | null;
}

export interface GameSubmissionRow {
  id: string;
  round_id: string;
  participant_id: string;
  submission: unknown;
  score: number;
  created_at: string;
}

export interface RoomBanRow {
  room_id: string;
  user_id: string;
  participant_name: string | null;
  removed_by: string | null;
  created_at: string;
}

export interface RoomRecordingRow {
  id: string;
  room_id: string;
  egress_id: string | null;
  download_url: string | null;
  filepath: string | null;
  audio_only: boolean;
  duration_sec: number;
  started_at: string | null;
  created_at: string;
}

// ─── In-memory store ────────────────────────────────────────

class InMemoryStore {
  rooms = new Map<string, RoomRow>();
  participants = new Map<string, ParticipantRow>();
  chatMessages = new Map<string, ChatMessageRow>();
  transcriptEvents = new Map<string, TranscriptEventRow>();
  gameRounds = new Map<string, GameRoundRow>();
  gameSubmissions = new Map<string, GameSubmissionRow>();
  roomRecordings = new Map<string, RoomRecordingRow>();
  users = new Map<string, UserRow>();
  // Points ledger. Append-only; UserRow.points is a cache of the sum.
  pointAwards = new Map<string, PointAwardRow>();
  // Keyed `${roomId}:${userId}` — a host kick must survive the reload that
  // follows it, or the join route simply recreates the participant row.
  roomBans = new Map<string, RoomBanRow>();
  // Presence/attendance sessions. Mirrors participant_sessions in Postgres so
  // dev (memory) and prod (Postgres) behave identically — the divergence that
  // hid earlier bugs in this project.
  participantSessions = new Map<string, ParticipantSessionRow>();
}

const store = new InMemoryStore();

function nowISO(): string {
  return new Date().toISOString();
}

// ─── Users (accounts, Clerk) ──────────────────────────
//
// The accounts slice sits ON TOP of guest identity (README decision #5: a link
// joins you with just a display name). Nothing here gates joining.
//
// `clerk_user_id` is UNIQUE in the schema and is the join key. There is no
// webhook yet, so rows are created lazily on the first authenticated request;
// the UNIQUE constraint is what makes that safe when two requests race —
// insert-one-wins, the loser re-reads instead of creating a duplicate account.

export interface UserRow {
  id: string;
  clerk_user_id: string;
  email: string | null;
  name: string | null;
  image_url: string | null;
  /**
   * Running points total, incremented by savePointAward.
   *
   * Optional because a freshly-created user row has not been awarded anything
   * yet; every reader must treat `undefined` as 0. savePointAward already wrote
   * this field -- the type was simply missing it, which `tsc` caught.
   */
  points?: number;
  created_at: string;
  updated_at: string;
}

/**
 * One payout for one user in one call. Mirrors the `point_awards` table.
 * `room_id` is nullable because the ledger outlives the room (see migrate.ts).
 */
export interface PointAwardRow {
  id: string;
  user_id: string;
  room_id: string | null;
  points: number;
  place: number;
  players: number;
  rounds_played: number;
  base: number;
  competition: number;
  depth: number;
  created_at: string;
}

export async function upsertUserByClerkId(opts: {
  clerkUserId: string;
  email?: string | null;
  name?: string | null;
  imageUrl?: string | null;
}): Promise<UserRow> {
  const existing = await getUserByClerkId(opts.clerkUserId);
  if (existing) {
    // Refresh the cached profile copy. Clerk stays the source of truth.
    const updated: UserRow = {
      ...existing,
      email: opts.email ?? existing.email,
      name: opts.name ?? existing.name,
      image_url: opts.imageUrl ?? existing.image_url,
      updated_at: nowISO(),
    };
    store.users.set(existing.id, updated);
    return updated;
  }
  const id = uuid();
  const ts = nowISO();
  const row: UserRow = {
    id,
    clerk_user_id: opts.clerkUserId,
    email: opts.email ?? null,
    name: opts.name ?? null,
    image_url: opts.imageUrl ?? null,
      // The award path bumps this; without it every memory-mode award writes
      // undefined + n -> NaN and the rank badge reads 0 forever.
      points: 0,
    created_at: ts,
    updated_at: ts,
  };
  store.users.set(id, row);
  return row;
}

export async function getUserByClerkId(clerkUserId: string): Promise<UserRow | null> {
  for (const u of store.users.values()) {
    if (u.clerk_user_id === clerkUserId) return u;
  }
  return null;
}

export async function getUserById(id: string): Promise<UserRow | null> {
  return store.users.get(id) ?? null;
}

/** Every account, for the admin area (see adminMemory.ts). */
export async function listUsers(): Promise<UserRow[]> {
  return [...store.users.values()];
}

// ─── Rooms ──────────────────────────────────────────────────

export async function createRoom(opts: {
  name?: string;
  passwordHash?: string;
  hostUserId?: string;
  ownerUserId?: string | null;
}) {
  const id = uuid();
  const row: RoomRow = {
    id,
    name: opts.name ?? null,
    password_hash: opts.passwordHash ?? null,
    host_participant_id: null,
    host_user_id: opts.hostUserId ?? null,
    owner_user_id: opts.ownerUserId ?? null,
    transcription_enabled: true,
    state: 'active',
    created_at: nowISO(),
    ended_at: null,
  };
  store.rooms.set(id, row);
  return row;
}

export async function getRoomById(id: string) {
  return store.rooms.get(id) ?? null;
}

/**
 * Rooms owned by one account, newest first.
 *
 * Mirrors pgQueries.listRoomsByOwner: same filter column, same ordering, same
 * limit semantics. The two stores MUST stay behaviourally identical — dev runs
 * on memory while prod runs on Postgres, and a divergence here would show up as
 * "my rooms list works locally but not in prod".
 */
export async function listRoomsByOwner(ownerUserId: string, limit = 20) {
  return [...store.rooms.values()]
    .filter((r) => r.owner_user_id === ownerUserId)
    .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
    .slice(0, limit);
}

export async function updateRoom(id: string, updates: Record<string, unknown>) {
  const row = store.rooms.get(id);
  if (!row) return;
  for (const [key, value] of Object.entries(updates)) {
    (row as any)[key] = value;
  }
  return row;
}

export async function setRoomHost(roomId: string, participantId: string, hostUserId?: string | null) {
  const row = store.rooms.get(roomId);
  if (!row) return;
  row.host_participant_id = participantId;
  if (hostUserId) row.host_user_id = hostUserId;
  return row;
}

// ─── Participants ───────────────────────────────────────────

/** The in-memory backend is always "up" — keeps /health backend-agnostic. */
export async function pingDb(): Promise<boolean> {
  return true;
}

export async function addParticipant(opts: {
  roomId: string;
  name: string;
  isHost: boolean;
  userId?: string;
  fullName?: string | null;
  matricNumber?: string | null;
}) {
  const id = uuid();
  const row: ParticipantRow = {
    id,
    room_id: opts.roomId,
    name: opts.name,
    is_host: opts.isHost,
    is_muted: false,
    is_camera_off: false,
    mic_allowed: false,
    joined_at: nowISO(),
    livekit_identity: uuid(),
    user_id: opts.userId ?? null,
    full_name: opts.fullName ?? null,
    matric_number: opts.matricNumber ?? null,
  };
  store.participants.set(id, row);
  return row;
}

/**
 * Fill in attendance fields on an existing participant row (memory backend).
 *
 * Mirrors the Postgres COALESCE version: a later join may supply a missing
 * value, but a stored matric number is never reassigned. Here the uniqueness
 * rule is enforced in code because there is no index — the route also checks,
 * this is the belt to that braces.
 */
export async function updateParticipantAttendance(
  participantId: string,
  opts: { fullName?: string | null; matricNumber?: string | null }
) {
  const row = store.participants.get(participantId);
  if (!row) return undefined;

  if (!row.matric_number && opts.matricNumber) {
    const clash = [...store.participants.values()].find(
      (p) =>
        p.room_id === row.room_id &&
        p.id !== row.id &&
        p.matric_number != null &&
        p.matric_number.toLowerCase() === opts.matricNumber!.toLowerCase()
    );
    if (clash) {
      throw new Error('matric_number_conflict');
    }
    row.matric_number = opts.matricNumber;
  }
  if (!row.full_name && opts.fullName) {
    row.full_name = opts.fullName;
  }
  return row;
}

export async function getParticipantsByRoom(roomId: string) {
  const rows: ParticipantRow[] = [];
  for (const p of store.participants.values()) {
    if (p.room_id === roomId) rows.push(p);
  }
  rows.sort((a, b) => a.joined_at.localeCompare(b.joined_at));
  return rows;
}

export async function getParticipantByRoomAndUser(roomId: string, userId: string) {
  for (const p of store.participants.values()) {
    if (p.room_id === roomId && p.user_id === userId) return p;
  }
  return null;
}

export async function getParticipantById(id: string) {
  return store.participants.get(id) ?? null;
}

/**
 * Durable record that a host removed someone on purpose (in-memory mirror of
 * the Postgres room_bans table). Without this a kicked user simply reloads and
 * the join route recreates their participant row.
 */
export async function banParticipant(opts: {
  roomId: string;
  userId: string;
  participantName?: string | null;
  removedBy?: string | null;
}) {
  const key = `${opts.roomId}:${opts.userId}`;
  store.roomBans.set(key, {
    room_id: opts.roomId,
    user_id: opts.userId,
    participant_name: opts.participantName ?? null,
    removed_by: opts.removedBy ?? null,
    created_at: nowISO(),
  });
}

export async function isBannedFromRoom(roomId: string, userId: string) {
  return store.roomBans.has(`${roomId}:${userId}`);
}

// ─── Presence sessions (attendance) ──────────────────────────

/**
 * Grace window that keeps a session attachable after the socket drops.
 *
 * Attendance is TOTAL time in the call, so a student whose wifi blinks for a
 * few minutes must not have their 2-hour lecture split into two shorter
 * visits. Within this window a reconnect REOPENS the same row instead of
 * starting a new one. Outside it the person really left, and a later return
 * is a genuinely separate visit.
 * Env: SESSION_RECONNECT_GRACE_SEC (default 300 = 5 minutes).
 */
function reconnectGraceSec(): number {
  return Number(process.env.SESSION_RECONNECT_GRACE_SEC ?? 300) || 300;
}

/**
 * Called when a socket attaches. Reopens a just-closed session (a reconnect)
 * or opens a new one. Returns the session row.
 */
export async function openParticipantSession(roomId: string, participantId: string) {
  return openParticipantSessionAt(roomId, participantId, nowISO());
}

/**
 * Open (or reopen) a session as if the connection had started at `joinedAt`.
 *
 * Exported for tests and proofs: attendance is measured against the meeting's
 * wall-clock length, so exercising the 50% floor otherwise means waiting an
 * hour. The production path uses now(), via `openParticipantSession` above.
 */
export async function openParticipantSessionAt(
  roomId: string,
  participantId: string,
  joinedAt: string
) {
  const open = [...store.participantSessions.values()].find(
    (s) => s.participant_id === participantId && s.left_at === null
  );
  if (open) {
    open.last_seen_at = nowISO();
    return open;
  }

  // No open row: did they just drop? Reopen the latest one so attendance stays
  // continuous across a wifi blip.
  const cutoff = Date.now() - reconnectGraceSec() * 1000;
  const recent = [...store.participantSessions.values()]
    .filter(
      (s) =>
        s.participant_id === participantId &&
        s.room_id === roomId &&
        s.left_at !== null &&
        new Date(s.left_at).getTime() > cutoff
    )
    .sort((a, b) => Date.parse(b.joined_at) - Date.parse(a.joined_at))[0];

  if (recent) {
    recent.left_at = null;
    recent.last_seen_at = nowISO();
    return recent;
  }

  const row: ParticipantSessionRow = {
    id: uuid(),
    room_id: roomId,
    participant_id: participantId,
    joined_at: joinedAt,
    last_seen_at: nowISO(),
    left_at: null,
  };
  store.participantSessions.set(row.id, row);
  return row;
}

export async function touchParticipantSession(participantId: string) {
  for (const s of store.participantSessions.values()) {
    if (s.participant_id === participantId && s.left_at === null) {
      s.last_seen_at = nowISO();
    }
  }
}

export async function closeParticipantSession(participantId: string) {
  const ts = nowISO();
  for (const s of store.participantSessions.values()) {
    if (s.participant_id === participantId && s.left_at === null) {
      s.left_at = ts;
    }
  }
}

export async function closeStaleParticipantSessions(roomId: string, staleSeconds: number) {
  const cutoff = Date.now() - staleSeconds * 1000;
  let closed = 0;
  for (const s of store.participantSessions.values()) {
    if (s.room_id !== roomId || s.left_at !== null) continue;
    if (new Date(s.last_seen_at).getTime() < cutoff) {
      s.left_at = s.last_seen_at;
      closed++;
    }
  }
  return closed;
}

export async function getRoomAttendance(roomId: string) {
  const byParticipant = new Map<
    string,
    {
      participant_id: string;
      name: string;
      full_name: string | null;
      matric_number: string | null;
      sessions: number;
      seconds: number;
      first_joined_at: string;
      last_seen_at: string;
      still_present: boolean;
    }
  >();

  for (const s of store.participantSessions.values()) {
    if (s.room_id !== roomId) continue;
    const p = store.participants.get(s.participant_id);
    if (!p) continue;
    const end = s.left_at ? new Date(s.left_at).getTime() : Date.now();
    const secs = Math.max(0, Math.round((end - new Date(s.joined_at).getTime()) / 1000));

    const acc = byParticipant.get(s.participant_id);
    if (!acc) {
      byParticipant.set(s.participant_id, {
        participant_id: s.participant_id,
        name: p.name,
        full_name: p.full_name ?? null,
        matric_number: p.matric_number ?? null,
        sessions: 1,
        seconds: secs,
        first_joined_at: s.joined_at,
        last_seen_at: s.last_seen_at,
        still_present: s.left_at === null,
      });
    } else {
      acc.sessions++;
      acc.seconds += secs;
      if (s.joined_at < acc.first_joined_at) acc.first_joined_at = s.joined_at;
      if (s.last_seen_at > acc.last_seen_at) acc.last_seen_at = s.last_seen_at;
      if (s.left_at === null) acc.still_present = true;
    }
  }

  return [...byParticipant.values()].sort((a, b) => b.seconds - a.seconds);
}

export async function removeParticipant(id: string) {
  store.participants.delete(id);
  // Mirror the Postgres ON DELETE CASCADE rules for chat/transcript/game
  // submissions (see migrate.ts). Without this the two backends diverge: the
  // recap would keep showing a removed participant's words in memory mode but
  // not in Postgres.
  for (const [key, c] of store.chatMessages) {
    if (c.participant_id === id) store.chatMessages.delete(key);
  }
  for (const [key, t] of store.transcriptEvents) {
    if (t.participant_id === id) store.transcriptEvents.delete(key);
  }
  for (const [key, s] of store.gameSubmissions) {
    if (s.participant_id === id) store.gameSubmissions.delete(key);
  }
}

export async function promoteToHost(
  participantId: string,
  opts: { claimOwnership?: boolean } = {}
) {
  const participant = await getParticipantById(participantId);
  if (!participant) return null;

  // Reset all hosts in the room
  for (const p of store.participants.values()) {
    if (p.room_id === participant.room_id) {
      p.is_host = false;
    }
  }

  // Promote the new host
  participant.is_host = true;
  // An INTERIM host (appointed because the owner dropped) must not claim
  // ownership: host_participant_id keeps pointing at the owner so they are
  // recognised — and restored — when they come back.
  if (opts.claimOwnership !== false) {
    await setRoomHost(participant.room_id, participantId);
  }
  return participant;
}

export async function getFirstParticipant(roomId: string) {
  const participants = await getParticipantsByRoom(roomId);
  return participants[0] ?? null;
}

export async function updateParticipantMuted(id: string, isMuted: boolean) {
  const p = store.participants.get(id);
  if (!p) return null;
  p.is_muted = isMuted;
  return p;
}

export async function updateParticipantCamera(id: string, isCameraOff: boolean) {
  const p = store.participants.get(id);
  if (!p) return null;
  p.is_camera_off = isCameraOff;
  return p;
}

/**
 * Host granted (or revoked) this participant's microphone.
 *
 * Separate from `is_muted`: muted is "their mic is off", allowed is "they MAY
 * have a mic on in a large room". Two different questions, and conflating them
 * is what left a lecture with no way to let anyone speak.
 */
export async function updateParticipantMicAllowed(id: string, micAllowed: boolean) {
  const p = store.participants.get(id);
  if (!p) return null;
  p.mic_allowed = micAllowed;
  return p;
}

// ─── Chat ───────────────────────────────────────────────────

export async function saveChatMessage(opts: {
  roomId: string;
  participantId: string;
  content: string;
}) {
  const id = uuid();
  const row: ChatMessageRow = {
    id,
    room_id: opts.roomId,
    participant_id: opts.participantId,
    content: opts.content,
    created_at: nowISO(),
  };
  store.chatMessages.set(id, row);
  return row;
}

export async function getChatMessages(roomId: string) {
  const rows: ChatMessageRow[] = [];
  for (const m of store.chatMessages.values()) {
    if (m.room_id === roomId) rows.push(m);
  }
  rows.sort((a, b) => a.created_at.localeCompare(b.created_at));

  // Join participant name
  return rows.map((m) => {
    const p = store.participants.get(m.participant_id);
    return { ...m, participant_name: p?.name ?? 'Unknown' };
  });
}

// ─── Transcript ─────────────────────────────────────────────

export async function saveTranscriptEvent(opts: {
  roomId: string;
  participantId: string;
  text: string;
  isFinal: boolean;
  /** Full text of the turn (resumed turns); never used for counting. */
  turnText?: string;
  /** Identity of the turn (see Utterance.turnSeq). */
  turnSeq?: number;
  /** NaijaVox's re-hearing, when it overrode Deepgram for this span. */
  correctedText?: string;
  correctionReason?: string;
}) {
  const id = uuid();
  const row: TranscriptEventRow = {
    id,
    room_id: opts.roomId,
    participant_id: opts.participantId,
    text: opts.text,
    is_final: opts.isFinal,
    turn_text: opts.turnText ?? null,
    turn_seq: opts.turnSeq ?? null,
    corrected_text: opts.correctedText ?? null,
    correction_reason: opts.correctionReason ?? null,
    created_at: nowISO(),
  };
  store.transcriptEvents.set(id, row);
  return row;
}

export async function getTranscriptEvents(roomId: string) {
  const rows: TranscriptEventRow[] = [];
  for (const t of store.transcriptEvents.values()) {
    if (t.room_id === roomId && t.is_final) rows.push(t);
  }
  rows.sort((a, b) => a.created_at.localeCompare(b.created_at));
  return rows.map((t) => {
    const p = store.participants.get(t.participant_id);
    return { ...t, participant_name: p?.name ?? 'Unknown' };
  });
}

/**
 * Attach NaijaVox's re-hearing to the transcript row it corrects.
 *
 * The correction is computed AFTER the final is persisted (it needs the audio
 * window and a round trip to the endpoint), so it cannot be passed at insert
 * time. Keyed by the turn's text, which is what the revision carries.
 * No-op when no row matches -- a dropped correction must never throw.
 */
export async function applyTranscriptCorrection(opts: {
  roomId: string;
  /** Empty when the caller cannot attribute a speaker (the STT proxy can't). */
  participantId: string;
  original: string;
  correctedText: string;
  reason: string;
}): Promise<boolean> {
  if (!opts.roomId) return false;
  const wantText = opts.original.trim();
  let best: TranscriptEventRow | null = null;
  for (const t of store.transcriptEvents.values()) {
    if (t.room_id !== opts.roomId) continue;
    if (opts.participantId && t.participant_id !== opts.participantId) continue;
    const candidates = [t.text.trim(), (t.turn_text ?? '').trim()];
    if (!candidates.includes(wantText)) continue;
    // Newest wins: identical wording can repeat across turns ("yes" twice).
    if (!best || t.created_at > best.created_at) best = t;
  }
  if (!best) return false;
  best.corrected_text = opts.correctedText;
  best.correction_reason = opts.reason;
  return true;
}
export async function deleteTranscriptEvents(roomId: string) {
  for (const [id, t] of store.transcriptEvents) {
    if (t.room_id === roomId) store.transcriptEvents.delete(id);
  }
}

/**
 * Purge rooms that were created but abandoned (never ended): state is still
 * 'active' and NO activity of any kind (chat, transcript, participant join,
 * game round) has occurred within the last maxAgeHours. Deletes the room and
 * ALL related rows (cascade semantics like Postgres FK ON DELETE CASCADE).
 * Returns the purged room ids.
 */
export async function cleanupAbandonedRooms(maxAgeHours = 24): Promise<string[]> {
  const cutoff = Date.now() - maxAgeHours * 60 * 60 * 1000;
  const stale: string[] = [];

  for (const room of store.rooms.values()) {
    if (room.state !== 'active') continue;
    let last = new Date(room.created_at).getTime();
    for (const m of store.chatMessages.values()) {
      if (m.room_id === room.id) last = Math.max(last, new Date(m.created_at).getTime());
    }
    for (const t of store.transcriptEvents.values()) {
      if (t.room_id === room.id) last = Math.max(last, new Date(t.created_at).getTime());
    }
    for (const p of store.participants.values()) {
      if (p.room_id === room.id) last = Math.max(last, new Date(p.joined_at).getTime());
    }
    for (const g of store.gameRounds.values()) {
      if (g.room_id === room.id) last = Math.max(last, new Date(g.ended_at ?? g.started_at).getTime());
    }
    if (last < cutoff) stale.push(room.id);
  }

  for (const roomId of stale) {
    store.rooms.delete(roomId);
    for (const [id, p] of store.participants) if (p.room_id === roomId) store.participants.delete(id);
    for (const [id, m] of store.chatMessages) if (m.room_id === roomId) store.chatMessages.delete(id);
    for (const [id, t] of store.transcriptEvents) if (t.room_id === roomId) store.transcriptEvents.delete(id);
    const roundIds: string[] = [];
    for (const [id, g] of store.gameRounds) {
      if (g.room_id === roomId) {
        roundIds.push(id);
        store.gameRounds.delete(id);
      }
    }
    for (const [id, s] of store.gameSubmissions) {
      if (roundIds.includes(s.round_id)) store.gameSubmissions.delete(id);
    }
  }
  return stale;
}

// ─── Game Rounds ────────────────────────────────────────────

export async function createGameRound(opts: {
  roomId: string;
  gameType: string;
  roundData: unknown;
}) {
  const id = uuid();
  const row: GameRoundRow = {
    id,
    room_id: opts.roomId,
    game_type: opts.gameType,
    state: 'open',
    round_data: opts.roundData,
    started_at: nowISO(),
    ended_at: null,
  };
  store.gameRounds.set(id, row);
  return row;
}

export async function getGameRounds(roomId: string) {
  const all: GameRoundRow[] = [];
  for (const g of store.gameRounds.values()) {
    if (g.room_id === roomId) all.push(g);
  }
  all.sort((a, b) => a.started_at.localeCompare(b.started_at));
  // Same ceiling as the Postgres path, so dev and prod agree on what a room
  // read returns (see MAX_GAME_ROUNDS_PER_ROOM in pgQueries.ts).
  return all.length > MAX_GAME_ROUNDS_PER_ROOM ? all.slice(-MAX_GAME_ROUNDS_PER_ROOM) : all;
}

const MAX_GAME_ROUNDS_PER_ROOM = 500;

export async function updateGameRound(id: string, updates: Record<string, unknown>) {
  const row = store.gameRounds.get(id);
  if (!row) return;
  for (const [key, value] of Object.entries(updates)) {
    (row as any)[key] = value;
  }
  return row;
}

// ─── Game Submissions ───────────────────────────────────────

export async function saveGameSubmission(opts: {
  roundId: string;
  participantId: string;
  submission: unknown;
  score: number;
}) {
  const id = uuid();
  const row: GameSubmissionRow = {
    id,
    round_id: opts.roundId,
    participant_id: opts.participantId,
    submission: opts.submission,
    score: opts.score,
    created_at: nowISO(),
  };
  // ON CONFLICT (round_id, participant_id) DO UPDATE — simulate upsert
  const existingKey = findSubmission(opts.roundId, opts.participantId);
  if (existingKey) {
    const existing = store.gameSubmissions.get(existingKey)!;
    existing.submission = opts.submission;
    existing.score = opts.score;
    return existing;
  }
  store.gameSubmissions.set(id, row);
  return row;
}

function findSubmission(roundId: string, participantId: string): string | null {
  for (const [key, s] of store.gameSubmissions) {
    if (s.round_id === roundId && s.participant_id === participantId) return key;
  }
  return null;
}

// ─── Room Recordings ──────────────────────────────────────

/**
 * Persist a finalized LiveKit egress recording so the recap page can play it
 * back (egress finalizes the upload after the room is deleted).
 */
export async function saveRoomRecording(opts: {
  roomId: string;
  egressId?: string | null;
  downloadUrl?: string | null;
  filepath?: string | null;
  audioOnly?: boolean;
  durationSec?: number;
  startedAt?: number | null;
}) {
  const id = uuid();
  const row: RoomRecordingRow = {
    id,
    room_id: opts.roomId,
    egress_id: opts.egressId ?? null,
    download_url: opts.downloadUrl ?? null,
    filepath: opts.filepath ?? null,
    audio_only: opts.audioOnly ?? false,
    duration_sec: opts.durationSec ?? 0,
    started_at: opts.startedAt ? new Date(opts.startedAt).toISOString() : null,
    created_at: nowISO(),
  };
  store.roomRecordings.set(id, row);
  return row;
}

/** Recordings for a room, newest first (mirrors the Postgres ordering). */
export async function getRoomRecordings(roomId: string) {
  const rows: RoomRecordingRow[] = [];
  for (const r of store.roomRecordings.values()) {
    if (r.room_id === roomId) rows.push(r);
  }
  rows.sort((a, b) => b.created_at.localeCompare(a.created_at));
  return rows;
}

export async function getGameSubmissions(roundId: string) {
  const rows: GameSubmissionRow[] = [];
  for (const s of store.gameSubmissions.values()) {
    if (s.round_id === roundId) rows.push(s);
  }
  rows.sort((a, b) => a.created_at.localeCompare(b.created_at));
  return rows.map((s) => {
    const p = store.participants.get(s.participant_id);
    return { ...s, participant_name: p?.name ?? 'Unknown' };
  });
}

// ─── Recap ───────────────────────────────────────────────────
// getRecap assembles the raw rows into the shared RecapBase shape, then
// delegates leaderboard + key-quotes scoring to the single shared
// `withSummary` in recapSummary.ts (both DB backends call the same code).

export type { RecapData, RoomRecording } from './recapSummary.js';

export async function getRecap(roomId: string): Promise<RecapData | null> {
  const room = await getRoomById(roomId);
  if (!room) return null;

  const participants = await getParticipantsByRoom(roomId);
  const transcript = await getTranscriptEvents(roomId);
  const gameRounds = await getGameRounds(roomId);
  const recordings = await getRoomRecordings(roomId);
  const attendance = await getRoomAttendance(roomId);

  const gameRoundsWithSubs: RecapBase['gameRounds'] = await Promise.all(
    gameRounds.map(async (gr) => {
      const submissions = await getGameSubmissions(gr.id);
      return {
        id: gr.id,
        gameType: gr.game_type,
        roundData: gr.round_data,
        startedAt: gr.started_at,
        endedAt: gr.ended_at,
        state: gr.state,
        submissions: submissions.map((s) => ({
          participantId: s.participant_id,
          participantName: s.participant_name,
          submission: s.submission,
          score: s.score,
        })),
      };
    })
  );

  const started = new Date(room.created_at).getTime();
  const ended = room.ended_at ? new Date(room.ended_at).getTime() : Date.now();
  const durationSec = Math.floor((ended - started) / 1000);

  const recapBase: RecapBase = {
    room: {
      id: room.id,
      name: room.name,
      createdAt: room.created_at,
      endedAt: room.ended_at,
      duration: durationSec,
    },
    participants: participants.map((p) => ({
      id: p.id,
      name: p.name,
      isHost: p.is_host,
      joinedAt: p.joined_at,
    })),
    transcript: mergeTurnRows(
      transcript.map((t) => ({
        id: t.id,
        participantName: t.participant_name,
        speakerId: t.participant_id,
        text: t.text,
        turnText: t.turn_text ?? undefined,
        turnSeq: t.turn_seq ?? undefined,
        correctedText: t.corrected_text ?? undefined,
        correctionReason: t.correction_reason ?? undefined,
        createdAt: t.created_at,
      }))
    ).map((t) => ({
      id: t.id,
      participantName: t.participantName,
      text: t.text,
      correctedText: t.correctedText,
      correctionReason: t.correctionReason,
      createdAt: t.createdAt,
    })),
    gameRounds: gameRoundsWithSubs,
    recordings: recordings.map((r) => ({
      id: r.id,
      downloadUrl: r.download_url,
      filepath: r.filepath,
      audioOnly: r.audio_only,
      durationSec: r.duration_sec,
      startedAt: r.started_at,
      createdAt: r.created_at,
    })),
    // The attendance sheet. Built from presence sessions, not from
    // `participants` (a row there is an identity record that outlives the
    // connection, so it cannot say how long anyone was actually present).
    attendance: attendance.map((a) => ({
      participantId: a.participant_id,
      name: a.name,
      fullName: a.full_name,
      matricNumber: a.matric_number,
      seconds: a.seconds,
      sessions: a.sessions,
      firstJoinedAt: a.first_joined_at,
      lastSeenAt: a.last_seen_at,
      stillPresent: a.still_present,
      share: durationSec > 0 ? Math.round((a.seconds / durationSec) * 1000) / 1000 : 0,
      percent: attendancePercent(a.seconds, durationSec),
      counts: countsAsAttended(a.seconds, durationSec),
    })),
  };

  return withSummary(recapBase);
}

// ─── Points ledger (accounts) ────────────────────────────────────────────
//
// Mirrors pgQueries' point-award functions key-for-key so the dev (memory)
// server exercises exactly the same payout path as production. The ledger is
// append-only: there is no update or delete, only "was there an award for this
// user in this room" and "append one". UserRow.points is the cached total.

/** True when this user already has an award for this room (idempotency). */
export async function hasPointAward(userId: string, roomId: string): Promise<boolean> {
  for (const a of store.pointAwards.values()) {
    if (a.user_id === userId && a.room_id === roomId) return true;
  }
  return false;
}

/**
 * Append a payout and bump the cached total in the same step.
 * Returns false when an award already exists — callers treat that as success
 * ("already paid"), never as an error, because the common cause is a second
 * end-of-meeting path firing for the same room.
 */
export async function recordPointAward(opts: {
  userId: string;
  roomId: string;
  points: number;
  place: number;
  players: number;
  roundsPlayed: number;
  base: number;
  competition: number;
  depth: number;
}): Promise<boolean> {
  if (await hasPointAward(opts.userId, opts.roomId)) return false;
  const row: PointAwardRow = {
    id: uuid(),
    user_id: opts.userId,
    room_id: opts.roomId,
    points: opts.points,
    place: opts.place,
    players: opts.players,
    rounds_played: opts.roundsPlayed,
    base: opts.base,
    competition: opts.competition,
    depth: opts.depth,
    created_at: nowISO(),
  };
  store.pointAwards.set(row.id, row);
  const user = store.users.get(opts.userId);
  if (user) {
    store.users.set(user.id, { ...user, points: (user.points ?? 0) + opts.points, updated_at: nowISO() });
  }
  return true;
}

/** Newest-first award history for a user, joined to the room name. */
export async function listPointAwards(
  userId: string,
  limit = 50,
): Promise<Array<PointAwardRow & { room_name: string | null }>> {
  return Array.from(store.pointAwards.values())
    .filter((a) => a.user_id === userId)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, limit)
    .map((a) => ({ ...a, room_name: a.room_id ? store.rooms.get(a.room_id)?.name ?? null : null }));
}

/** Aggregates for the profile header. Derived: never stored. */
export async function getUserStats(userId: string): Promise<{
  calls: number;
  wins: number;
  roundsPlayed: number;
  pointsEarned: number;
  bestCall: number;
}> {
  const mine = Array.from(store.pointAwards.values()).filter((a) => a.user_id === userId);
  return {
    calls: mine.length,
    wins: mine.filter((a) => a.place === 1).length,
    roundsPlayed: mine.reduce((n, a) => n + a.rounds_played, 0),
    pointsEarned: mine.reduce((n, a) => n + a.points, 0),
    bestCall: mine.reduce((n, a) => Math.max(n, a.points), 0),
  };
}
