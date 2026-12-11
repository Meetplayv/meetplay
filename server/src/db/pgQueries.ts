import { withSummary, type RecapBase, type RecapData } from './recapSummary.js';
import { attendancePercent, countsAsAttended } from '../attendance/rules.js';
import { createPool } from './pool.js';
import { mergeTurnRows } from '../stt/turnText.js';

export const pool = createPool();

// ─── Row shapes (typed — pg returns untyped rows, so name them explicitly) ──

interface RoomRow {
  id: string;
  name: string | null;
  password_hash: string | null;
  host_participant_id: string | null;
  /** Stable client identity of the room's owner (survives row churn). */
  host_user_id: string | null;
  transcription_enabled: boolean;
  state: 'active' | 'locked' | 'ended';
  created_at: Date | string;
  ended_at: Date | string | null;
}

interface ParticipantRow {
  id: string;
  room_id: string;
  name: string;
  is_host: boolean;
  is_muted: boolean;
  is_camera_off: boolean;
  joined_at: Date | string;
  livekit_identity: string | null;
  user_id: string | null;
  /** Attendance record — separate from `name`, which is only a display handle. */
  full_name: string | null;
  matric_number: string | null;
}

interface TranscriptEventRow {
  id: string;
  room_id: string;
  participant_id: string;
  text: string;
  is_final: boolean;
  /** Full text of the turn this row belongs to (resumed turns); display only. */
  turn_text: string | null;
  /** Identity of that turn (see Utterance.turnSeq); display only. */
  turn_seq: number | null;
  created_at: Date | string;
  participant_name: string;
}

interface GameRoundRow {
  id: string;
  room_id: string;
  game_type: string;
  state: string;
  round_data: unknown;
  started_at: Date | string;
  ended_at: Date | string | null;
}

interface GameSubmissionRow {
  id: string;
  round_id: string;
  participant_id: string;
  submission: unknown;
  score: number;
  created_at: Date | string;
  participant_name: string;
}

/** Normalize pg timestamps (Date objects) or stored ISO strings to ISO. */
function toISO(value: Date | string | null): string | null {
  if (value == null) return null;
  return value instanceof Date ? value.toISOString() : value;
}

// ─── Users (accounts, Clerk) ──────────────────────────
//
// The accounts slice sits ON TOP of guest identity (README decision #5: a link
// joins you with just a display name). Nothing here gates joining.
//
// `clerk_user_id` is UNIQUE in the schema and is the join key. There is no
// webhook yet, so rows are created lazily on the first authenticated request.
// The UNIQUE constraint is what makes that safe when requests race: the insert
// that loses the race hits the constraint, and we re-read the winner's row
// instead of creating a second account for the same person.

export interface UserRow {
  id: string;
  clerk_user_id: string;
  email: string | null;
  name: string | null;
  image_url: string | null;
  /** Cached SUM(point_awards.points). The ledger is the source of truth. */
  points: number;
  created_at: Date | string;
  updated_at: Date | string;
}

export async function upsertUserByClerkId(opts: {
  clerkUserId: string;
  email?: string | null;
  name?: string | null;
  imageUrl?: string | null;
}): Promise<UserRow> {
  // Single statement, so a concurrent first request cannot interleave.
  // COALESCE keeps the cached profile when the new value is null (a token-only
  // identification must not blank out an email we already had).
  const { rows } = await pool.query<UserRow>(
    `INSERT INTO users (clerk_user_id, email, name, image_url)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (clerk_user_id) DO UPDATE SET
       email      = COALESCE(EXCLUDED.email, users.email),
       name       = COALESCE(EXCLUDED.name, users.name),
       image_url  = COALESCE(EXCLUDED.image_url, users.image_url),
       updated_at = now()
     RETURNING *`,
    [opts.clerkUserId, opts.email ?? null, opts.name ?? null, opts.imageUrl ?? null],
  );
  return rows[0];
}

export async function getUserByClerkId(clerkUserId: string): Promise<UserRow | null> {
  const { rows } = await pool.query<UserRow>(
    `SELECT * FROM users WHERE clerk_user_id = $1`,
    [clerkUserId],
  );
  return rows[0] ?? null;
}

export async function getUserById(id: string): Promise<UserRow | null> {
  const { rows } = await pool.query<UserRow>(`SELECT * FROM users WHERE id = $1`, [id]);
  return rows[0] ?? null;
}

// ─── Points ledger (accounts) ────────────────────────────────────────────
//
// The ledger is the truth and `users.points` is a cache of its sum. Every
// write goes through recordPointAward so the two can never drift except by a
// crash between the two statements — which the unique index makes harmless,
// because a retry then finds the award already present and skips the bump.
//
// Idempotency is the UNIQUE (user_id, room_id) index, not application logic.
// Two end-of-meeting paths racing (WS `room:end` + the HTTP fallback) both
// call in, both see 0 rows affected on one side, and only one bumps the total.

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
  created_at: Date | string;
}

/** True when this user already has an award for this room. */
export async function hasPointAward(userId: string, roomId: string): Promise<boolean> {
  const { rows } = await pool.query(
    `SELECT 1 FROM point_awards WHERE user_id = $1 AND room_id = $2 LIMIT 1`,
    [userId, roomId],
  );
  return rows.length > 0;
}

/**
 * Append a payout and bump the cached total atomically.
 *
 * The INSERT ... ON CONFLICT DO NOTHING returns a row only when it actually
 * inserted, so a duplicate call updates nothing and returns false. The total
 * bump is a separate statement inside one transaction — if the insert won and
 * the transaction still rolls back (crash), neither change lands.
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
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `INSERT INTO point_awards
         (user_id, room_id, points, place, players, rounds_played, base, competition, depth)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (user_id, room_id) WHERE room_id IS NOT NULL DO NOTHING
       RETURNING id`,
      [
        opts.userId,
        opts.roomId,
        opts.points,
        opts.place,
        opts.players,
        opts.roundsPlayed,
        opts.base,
        opts.competition,
        opts.depth,
      ],
    );
    if (rows.length === 0) {
      await client.query('ROLLBACK');
      return false; // already paid for this room
    }
    await client.query(`UPDATE users SET points = points + $2, updated_at = now() WHERE id = $1`, [
      opts.userId,
      opts.points,
    ]);
    await client.query('COMMIT');
    return true;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** Newest-first award history for a user, joined to the room name. */
export async function listPointAwards(
  userId: string,
  limit = 50,
): Promise<Array<PointAwardRow & { room_name: string | null }>> {
  const { rows } = await pool.query<PointAwardRow & { room_name: string | null }>(
    `SELECT a.*, r.name AS room_name
       FROM point_awards a
       LEFT JOIN rooms r ON r.id = a.room_id
      WHERE a.user_id = $1
      ORDER BY a.created_at DESC
      LIMIT $2`,
    [userId, limit],
  );
  return rows;
}

/** Aggregates for the profile header. Always derived, never stored. */
export async function getUserStats(userId: string): Promise<{
  calls: number;
  wins: number;
  roundsPlayed: number;
  pointsEarned: number;
  bestCall: number;
}> {
  const { rows } = await pool.query(
    `SELECT COUNT(*)::int                                   AS calls,
            COUNT(*) FILTER (WHERE place = 1)::int          AS wins,
            COALESCE(SUM(rounds_played), 0)::int            AS rounds_played,
            COALESCE(SUM(points), 0)::int                   AS points_earned,
            COALESCE(MAX(points), 0)::int                   AS best_call
       FROM point_awards WHERE user_id = $1`,
    [userId],
  );
  const r = rows[0] ?? {};
  return {
    calls: r.calls ?? 0,
    wins: r.wins ?? 0,
    roundsPlayed: r.rounds_played ?? 0,
    pointsEarned: r.points_earned ?? 0,
    bestCall: r.best_call ?? 0,
  };
}

// ─── Rooms ────────────────────────────────────────────

export async function createRoom(opts: {
  name?: string;
  passwordHash?: string;
  hostUserId?: string;
  ownerUserId?: string | null;
}) {
  const { rows } = await pool.query(
    `INSERT INTO rooms (name, password_hash, host_user_id, owner_user_id) VALUES ($1, $2, $3, $4) RETURNING *`,
    [opts.name ?? null, opts.passwordHash ?? null, opts.hostUserId ?? null, opts.ownerUserId ?? null]
  );
  return rows[0];
}

export async function getRoomById(id: string): Promise<RoomRow | null> {
  const { rows } = await pool.query<RoomRow>(`SELECT * FROM rooms WHERE id = $1`, [id]);
  return rows[0] ?? null;
}

/**
 * Rooms owned by one account, newest first.
 *
 * Filters on `owner_user_id`, which is set ONLY from a verified Bearer token at
 * creation (see rooms.ts) — so this cannot be spoofed by a guest hint. Limit is
 * clamped by the caller; the SQL mirrors the in-memory implementation exactly.
 */
export async function listRoomsByOwner(ownerUserId: string, limit = 20): Promise<RoomRow[]> {
  const { rows } = await pool.query<RoomRow>(
    `SELECT * FROM rooms WHERE owner_user_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [ownerUserId, limit]
  );
  return rows;
}

export async function updateRoom(id: string, updates: Record<string, unknown>) {
  const keys = Object.keys(updates);
  if (keys.length === 0) return;
  const setClauses = keys.map((k, i) => `${k} = $${i + 2}`);
  const values = keys.map((k) => updates[k]);
  const { rows } = await pool.query(
    `UPDATE rooms SET ${setClauses.join(', ')} WHERE id = $1 RETURNING *`,
    [id, ...values]
  );
  return rows[0];
}

export async function setRoomHost(roomId: string, participantId: string, hostUserId?: string | null) {
  const { rows } = await pool.query(
    hostUserId === undefined
      ? `UPDATE rooms SET host_participant_id = $2 WHERE id = $1 RETURNING *`
      : `UPDATE rooms SET host_participant_id = $2, host_user_id = COALESCE($3, host_user_id) WHERE id = $1 RETURNING *`,
    hostUserId === undefined ? [roomId, participantId] : [roomId, participantId, hostUserId]
  );
  return rows[0];
}

// ─── Participants ─────────────────────────────────────

export async function addParticipant(opts: {
  roomId: string;
  name: string;
  isHost: boolean;
  userId?: string;
  fullName?: string | null;
  matricNumber?: string | null;
}) {
  const { rows } = await pool.query(
    `INSERT INTO participants
       (room_id, name, is_host, livekit_identity, user_id, full_name, matric_number)
     VALUES ($1, $2, $3, gen_random_uuid()::text, $4, $5, $6)
     RETURNING *`,
    [
      opts.roomId,
      opts.name,
      opts.isHost,
      opts.userId ?? null,
      opts.fullName ?? null,
      opts.matricNumber ?? null,
    ]
  );
  return rows[0];
}

/**
 * Fill in attendance fields on an existing participant row.
 *
 * Deliberately COALESCE, not overwrite: the matric number is the identity the
 * attendance sheet is keyed on, so a later join can supply a missing value but
 * can never silently reassign a participant to a different student.
 *
 * Throws on unique violation (23505) so the route can answer 409 — the partial
 * unique index is what stops the same matric number appearing twice.
 */
export async function updateParticipantAttendance(
  participantId: string,
  opts: { fullName?: string | null; matricNumber?: string | null }
) {
  const { rows } = await pool.query<ParticipantRow>(
    `UPDATE participants
        SET full_name     = coalesce(full_name, $2),
            matric_number = coalesce(matric_number, $3)
      WHERE id = $1
      RETURNING *`,
    [participantId, opts.fullName ?? null, opts.matricNumber ?? null]
  );
  return rows[0];
}

export async function getParticipantsByRoom(roomId: string): Promise<ParticipantRow[]> {
  const { rows } = await pool.query<ParticipantRow>(
    `SELECT * FROM participants WHERE room_id = $1 ORDER BY joined_at`,
    [roomId]
  );
  return rows;
}

export async function getParticipantByRoomAndUser(roomId: string, userId: string) {
  const { rows } = await pool.query(
    `SELECT * FROM participants WHERE room_id = $1 AND user_id = $2 LIMIT 1`,
    [roomId, userId]
  );
  return rows[0] ?? null;
}

export async function getParticipantById(id: string) {
  const { rows } = await pool.query(`SELECT * FROM participants WHERE id = $1`, [id]);
  return rows[0] ?? null;
}

/** Liveness probe for /health: is the database actually answering?
 *
 * One round-trip, no state, and it never throws — the caller turns `false` into a
 * 503. Small enough to survive a saturated pool, so a busy database still reads
 * "up" rather than timing out into a false alarm.
 */
const PING_TIMEOUT_MS = Number(process.env.DB_PING_TIMEOUT_MS ?? 3000) || 3000;

// Ceiling on how many game rounds a single room read can return. Real
// meetings produce dozens; the cap only exists so an abandoned room that
// accumulated thousands of passive rounds can never make a recap view pull
// megabytes of egress out of Supabase.
const MAX_GAME_ROUNDS_PER_ROOM = Number(process.env.MAX_GAME_ROUNDS_PER_ROOM ?? 500) || 500;

export async function pingDb(): Promise<boolean> {
  try {
    await Promise.race([
      pool.query('select 1'),
      new Promise((_resolve, reject) => {
        const t = setTimeout(() => reject(new Error('ping timeout')), PING_TIMEOUT_MS);
        // Do not keep the event loop alive just for a health probe.
        (t as { unref?: () => void }).unref?.();
      }),
    ]);
    return true;
  } catch {
    return false;
  }
}

export async function removeParticipant(id: string) {
  await pool.query(`DELETE FROM participants WHERE id = $1`, [id]);
}

// ─── Presence sessions (attendance) ──────────────────────────
//
// `participants` answers "who was in this room", never "who is here now" or
// "for how long" — the row survives the connection. These helpers record the
// time dimension so capacity AND attendance can both be answered truthfully.

/**
 * Grace window that keeps a session attachable after the socket drops.
 *
 * Attendance is TOTAL time in the call, so a student whose wifi blinks for a
 * few minutes must not have their 2-hour lecture split into two shorter
 * visits. Within this window a reconnect REOPENS the same row (left_at is
 * cleared) instead of starting a new one. Outside it, the person really left
 * and a later return is a genuinely separate visit.
 * Env: SESSION_RECONNECT_GRACE_SEC (default 300 = 5 minutes).
 */
function reconnectGraceSec(): number {
  return Number(process.env.SESSION_RECONNECT_GRACE_SEC ?? 300) || 300;
}

/**
 * Called when a socket attaches. Reopens a just-closed session (reconnect) or
 * opens a new one. Returns the session row.
 */
export async function openParticipantSession(roomId: string, participantId: string) {
  const { rows } = await pool.query(
    `INSERT INTO participant_sessions (room_id, participant_id)
     VALUES ($1, $2)
     ON CONFLICT (participant_id) WHERE left_at IS NULL
       DO UPDATE SET last_seen_at = now()
     RETURNING *`,
    [roomId, participantId]
  );
  if (rows[0]) return rows[0];

  // No open row: did they just drop? Reopen the most recent one so the
  // attendance stays continuous.
  const reopened = await pool.query(
    `UPDATE participant_sessions
        SET left_at = NULL, last_seen_at = now()
      WHERE id = (
        SELECT id FROM participant_sessions
         WHERE participant_id = $1 AND room_id = $2
         ORDER BY joined_at DESC LIMIT 1
      )
        AND left_at > now() - ($3 || ' seconds')::interval
      RETURNING *`,
    [participantId, roomId, String(reconnectGraceSec())]
  );
  if (reopened.rows[0]) return reopened.rows[0];

  const fresh = await pool.query(
    `INSERT INTO participant_sessions (room_id, participant_id)
     VALUES ($1, $2) RETURNING *`,
    [roomId, participantId]
  );
  return fresh.rows[0];
}

/** Heartbeat while connected, so a crashed process leaves a bounded gap. */
export async function touchParticipantSession(participantId: string) {
  await pool.query(
    `UPDATE participant_sessions SET last_seen_at = now()
      WHERE participant_id = $1 AND left_at IS NULL`,
    [participantId]
  );
}

/**
 * Called when a socket closes. Stamps `left_at` so the open session closes.
 * The row is KEPT: it is the attendance record.
 */
export async function closeParticipantSession(participantId: string) {
  await pool.query(
    `UPDATE participant_sessions SET left_at = now()
      WHERE participant_id = $1 AND left_at IS NULL`,
    [participantId]
  );
}

/**
 * Safety net for sessions whose close event never arrived (process restart,
 * killed container). Closes open rows that stopped heartbeating this room.
 * `staleSeconds` should be well above the heartbeat interval.
 */
export async function closeStaleParticipantSessions(roomId: string, staleSeconds: number) {
  const { rowCount } = await pool.query(
    `UPDATE participant_sessions
        SET left_at = last_seen_at
      WHERE room_id = $1
        AND left_at IS NULL
        AND last_seen_at < now() - ($2 || ' seconds')::interval`,
    [roomId, String(staleSeconds)]
  );
  return rowCount ?? 0;
}

/**
 * Total presence per participant in a room.
 *
 * A reconnecting student keeps ONE session row (see openParticipantSession),
 * so `sum` of the durations is their real attendance — a 3-minute wifi blip
 * does not carve their record into two shorter visits.
 *
 * Open sessions measure to `now()`, so attendance is live during a call.
 */
export async function getRoomAttendance(roomId: string) {
  const { rows } = await pool.query<{
    participant_id: string;
    name: string;
    full_name: string | null;
    matric_number: string | null;
    sessions: number;
    seconds: number;
    first_joined_at: string;
    last_seen_at: string;
    still_present: boolean;
  }>(
    `SELECT s.participant_id,
            p.name,
            p.full_name,
            p.matric_number,
            count(*)::int AS sessions,
            coalesce(
              sum(extract(epoch FROM (coalesce(s.left_at, now()) - s.joined_at))),
              0
            )::int AS seconds,
            min(s.joined_at) AS first_joined_at,
            max(s.last_seen_at) AS last_seen_at,
            bool_or(s.left_at IS NULL) AS still_present
       FROM participant_sessions s
       JOIN participants p ON p.id = s.participant_id
      WHERE s.room_id = $1
      GROUP BY s.participant_id, p.name, p.full_name, p.matric_number
      ORDER BY seconds DESC`,
    [roomId]
  );
  return rows;
}

/**
 * Durable record that a host removed someone on purpose.
 *
 * Deleting the participant row is not enough: the join route recreates the row
 * on the next request, so a kicked user reloads straight back in. Keyed by
 * user_id (the browser's stable id) because participant ids are per-row and
 * per-join. Rooms are ephemeral, so the ban dies with the room (ON DELETE
 * CASCADE) — a new meeting starts with a clean slate.
 */
export async function banParticipant(opts: {
  roomId: string;
  userId: string;
  participantName?: string | null;
  removedBy?: string | null;
}) {
  await pool.query(
    `INSERT INTO room_bans (room_id, user_id, participant_name, removed_by)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (room_id, user_id) DO UPDATE
       SET participant_name = EXCLUDED.participant_name,
           removed_by = EXCLUDED.removed_by,
           created_at = now()`,
    [opts.roomId, opts.userId, opts.participantName ?? null, opts.removedBy ?? null]
  );
}

export async function isBannedFromRoom(roomId: string, userId: string) {
  const { rows } = await pool.query(
    `SELECT 1 FROM room_bans WHERE room_id = $1 AND user_id = $2 LIMIT 1`,
    [roomId, userId]
  );
  return rows.length > 0;
}

export async function promoteToHost(
  participantId: string,
  opts: { claimOwnership?: boolean } = {}
) {
  // First reset all hosts in the room
  const participant = await getParticipantById(participantId);
  if (!participant) return null;
  await pool.query(
    `UPDATE participants SET is_host = false WHERE room_id = $1`,
    [participant.room_id]
  );
  // Promote the new host
  const { rows } = await pool.query(
    `UPDATE participants SET is_host = true WHERE id = $1 RETURNING *`,
    [participantId]
  );
  // An INTERIM host (appointed because the owner dropped) must not claim
  // ownership: host_participant_id keeps pointing at the owner so they are
  // recognised — and restored — when they come back.
  if (opts.claimOwnership !== false) {
    await setRoomHost(participant.room_id, participantId);
  }
  return rows[0];
}

export async function getFirstParticipant(roomId: string) {
  const { rows } = await pool.query(
    `SELECT * FROM participants WHERE room_id = $1 ORDER BY joined_at LIMIT 1`,
    [roomId]
  );
  return rows[0] ?? null;
}

export async function updateParticipantMuted(id: string, isMuted: boolean) {
  const { rows } = await pool.query(
    `UPDATE participants SET is_muted = $2 WHERE id = $1 RETURNING *`,
    [id, isMuted]
  );
  return rows[0];
}

export async function updateParticipantCamera(id: string, isCameraOff: boolean) {
  const { rows } = await pool.query(
    `UPDATE participants SET is_camera_off = $2 WHERE id = $1 RETURNING *`,
    [id, isCameraOff]
  );
  return rows[0];
}

/** Host granted (or revoked) this participant's microphone (lecture mode). */
export async function updateParticipantMicAllowed(id: string, micAllowed: boolean) {
  const { rows } = await pool.query(
    `UPDATE participants SET mic_allowed = $2 WHERE id = $1 RETURNING *`,
    [id, micAllowed]
  );
  return rows[0];
}

// ─── Chat ─────────────────────────────────────────────

export async function saveChatMessage(opts: {
  roomId: string;
  participantId: string;
  content: string;
}) {
  const { rows } = await pool.query(
    `INSERT INTO chat_messages (room_id, participant_id, content)
     VALUES ($1, $2, $3) RETURNING *`,
    [opts.roomId, opts.participantId, opts.content]
  );
  return rows[0];
}

export async function getChatMessages(roomId: string) {
  const { rows } = await pool.query(
    `SELECT cm.*, p.name AS participant_name
     FROM chat_messages cm
     JOIN participants p ON p.id = cm.participant_id
     WHERE cm.room_id = $1
     ORDER BY cm.created_at`,
    [roomId]
  );
  return rows;
}

// ─── Transcript ───────────────────────────────────────

export async function saveTranscriptEvent(opts: {
  roomId: string;
  participantId: string;
  text: string;
  isFinal: boolean;
  /** Full text of the turn (resumed turns); never used for counting. */
  turnText?: string;
  /** Identity of the turn (see Utterance.turnSeq). */
  turnSeq?: number;
}) {
  const { rows } = await pool.query(
    `INSERT INTO transcript_events (room_id, participant_id, text, is_final, turn_text, turn_seq)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [opts.roomId, opts.participantId, opts.text, opts.isFinal, opts.turnText ?? null, opts.turnSeq ?? null]
  );
  return rows[0];
}

export async function getTranscriptEvents(roomId: string): Promise<TranscriptEventRow[]> {
  const { rows } = await pool.query<TranscriptEventRow>(
    `SELECT te.*, p.name AS participant_name
     FROM transcript_events te
     JOIN participants p ON p.id = te.participant_id
     WHERE te.room_id = $1 AND te.is_final = true
     ORDER BY te.created_at`,
    [roomId]
  );
  return rows;
}

export async function deleteTranscriptEvents(roomId: string) {
  await pool.query(`DELETE FROM transcript_events WHERE room_id = $1`, [roomId]);
}

/**
 * Attach NaijaVox's re-hearing to the transcript row it corrects.
 *
 * The correction is computed AFTER the final is persisted (it needs the audio
 * window and a round trip to the endpoint), so it cannot be passed at insert
 * time. Latest matching row wins, because identical wording can repeat across
 * turns ("yes" twice). No-op when nothing matches.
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
  const want = opts.original.trim();
  const { rowCount } = await pool.query(
    `UPDATE transcript_events
        SET corrected_text = $3, correction_reason = $4
      WHERE id = (
        SELECT id FROM transcript_events
         WHERE room_id = $1
           AND ($2 = '' OR participant_id = $2::uuid)
           AND (text = $5 OR turn_text = $5)
         ORDER BY created_at DESC
         LIMIT 1
      )`,
    [opts.roomId, opts.participantId, opts.correctedText, opts.reason, want]
  );
  return (rowCount ?? 0) > 0;
}

// ─── Game Rounds ──────────────────────────────────────

export async function createGameRound(opts: {
  roomId: string;
  gameType: string;
  roundData: unknown;
}) {
  const { rows } = await pool.query(
    `INSERT INTO game_rounds (room_id, game_type, round_data)
     VALUES ($1, $2, $3) RETURNING *`,
    [opts.roomId, opts.gameType, JSON.stringify(opts.roundData)]
  );
  return rows[0];
}

export async function getGameRounds(roomId: string): Promise<GameRoundRow[]> {
  // Bounded on purpose. This is the read path behind the leaderboard and the
  // recap, and it used to be `SELECT *` with no ceiling: a room with a few
  // thousand abandoned passive rounds made every recap view pull megabytes
  // back out of Supabase. Egress is billed on exactly that. The cap is well
  // above any real meeting's round count (a 2h call produces dozens).
  const { rows } = await pool.query<GameRoundRow>(
    `SELECT * FROM (
       SELECT * FROM game_rounds
        WHERE room_id = $1
        ORDER BY started_at DESC
        LIMIT $2
     ) recent
     ORDER BY started_at`,
    [roomId, MAX_GAME_ROUNDS_PER_ROOM]
  );
  return rows;
}

export async function updateGameRound(id: string, updates: Record<string, unknown>) {
  const keys = Object.keys(updates);
  if (keys.length === 0) return;
  const setClauses = keys.map((k, i) => `${k} = $${i + 2}`);
  const values = keys.map((k) => updates[k]);
  const { rows } = await pool.query(
    `UPDATE game_rounds SET ${setClauses.join(', ')} WHERE id = $1 RETURNING *`,
    [id, ...values]
  );
  return rows[0];
}

// ─── Game Submissions ─────────────────────────────────

export async function saveGameSubmission(opts: {
  roundId: string;
  participantId: string;
  submission: unknown;
  score: number;
}) {
  const { rows } = await pool.query(
    `INSERT INTO game_submissions (round_id, participant_id, submission, score)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (round_id, participant_id)
     DO UPDATE SET submission = EXCLUDED.submission, score = EXCLUDED.score
     RETURNING *`,
    [opts.roundId, opts.participantId, JSON.stringify(opts.submission), opts.score]
  );
  return rows[0];
}

export async function getGameSubmissions(roundId: string): Promise<GameSubmissionRow[]> {
  const { rows } = await pool.query<GameSubmissionRow>(
    `SELECT gs.*, p.name AS participant_name
     FROM game_submissions gs
     JOIN participants p ON p.id = gs.participant_id
     WHERE gs.round_id = $1
     ORDER BY gs.created_at`,
    [roundId]
  );
  return rows;
}

// ─── Room recordings (LiveKit Egress output) ───────────

/**
 * Persist a finalized recording. Called from both stop paths (host stops,
 * or the meeting ends while recording) so the recap page can play it back —
 * egress finishes writing AFTER the room is gone, so the result can't live
 * only in memory.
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
  const { rows } = await pool.query(
    `INSERT INTO room_recordings
       (room_id, egress_id, download_url, filepath, audio_only, duration_sec, started_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [
      opts.roomId,
      opts.egressId ?? null,
      opts.downloadUrl ?? null,
      opts.filepath ?? null,
      opts.audioOnly ?? false,
      opts.durationSec ?? 0,
      opts.startedAt ? new Date(opts.startedAt).toISOString() : null,
    ]
  );
  return rows[0];
}

interface RoomRecordingRow {
  id: string;
  download_url: string | null;
  filepath: string | null;
  audio_only: boolean;
  duration_sec: number;
  started_at: Date | string | null;
  created_at: Date | string;
}

/** Recordings for a room, newest first. Audio-only files are skipped by the
 *  video player but still returned (the recap offers them as audio). */
export async function getRoomRecordings(roomId: string): Promise<RoomRecordingRow[]> {
  const { rows } = await pool.query<RoomRecordingRow>(
    `SELECT * FROM room_recordings WHERE room_id = $1 ORDER BY created_at DESC`,
    [roomId]
  );
  return rows;
}

// ─── Recap ────────────────────────────────────────────
// getRecap assembles raw rows into the shared RecapBase shape, then delegates
// leaderboard + key-quotes scoring to the single shared `withSummary` in
// recapSummary.ts (both DB backends call the same code — one scoring source).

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
        startedAt: toISO(gr.started_at) ?? '',
        endedAt: toISO(gr.ended_at),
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
      createdAt: toISO(room.created_at) ?? '',
      endedAt: toISO(room.ended_at),
      duration: durationSec,
    },
    participants: participants.map((p) => ({
      id: p.id,
      name: p.name,
      isHost: p.is_host,
      joinedAt: toISO(p.joined_at) ?? '',
    })),
    transcript: mergeTurnRows(
      transcript.map((t) => ({
        id: t.id,
        participantName: t.participant_name,
        speakerId: t.participant_id,
        text: t.text,
        turnText: t.turn_text ?? undefined,
        turnSeq: t.turn_seq ?? undefined,
        createdAt: toISO(t.created_at) ?? '',
      }))
    ).map((t) => ({
      id: t.id,
      participantName: t.participantName,
      text: t.text,
      createdAt: t.createdAt,
    })),
    gameRounds: gameRoundsWithSubs,
    recordings: recordings.map((r) => ({
      id: r.id,
      downloadUrl: r.download_url,
      filepath: r.filepath,
      audioOnly: r.audio_only,
      durationSec: r.duration_sec,
      startedAt: toISO(r.started_at),
      createdAt: toISO(r.created_at) ?? '',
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
      firstJoinedAt: toISO(a.first_joined_at) ?? '',
      lastSeenAt: toISO(a.last_seen_at) ?? '',
      stillPresent: a.still_present,
      share: durationSec > 0 ? Math.round((a.seconds / durationSec) * 1000) / 1000 : 0,
      percent: attendancePercent(a.seconds, durationSec),
      counts: countsAsAttended(a.seconds, durationSec),
    })),
  };

  return withSummary(recapBase);
}

// ─── Abandoned-room cleanup ────────────────────────────────

/**
 * Purge rooms that were created but abandoned (never ended): state is still
 * 'active' and no activity of any kind (chat, transcript, participant join,
 * game round) occurred within maxAgeHours. FK ON DELETE CASCADE removes
 * participants, chat, transcripts, game rounds and submissions. Returns the
 * purged room ids.
 */
export async function cleanupAbandonedRooms(maxAgeHours = 24): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>(
    `DELETE FROM rooms r
     WHERE r.state = 'active'
       AND GREATEST(
         r.created_at,
         COALESCE((SELECT MAX(m.created_at) FROM chat_messages m WHERE m.room_id = r.id), r.created_at),
         COALESCE((SELECT MAX(t.created_at) FROM transcript_events t WHERE t.room_id = r.id), r.created_at),
         COALESCE((SELECT MAX(p.joined_at) FROM participants p WHERE p.room_id = r.id), r.created_at),
         COALESCE((SELECT MAX(COALESCE(g.ended_at, g.started_at)) FROM game_rounds g WHERE g.room_id = r.id), r.created_at)
       ) < NOW() - ($1::int * INTERVAL '1 hour')
     RETURNING id`,
    [maxAgeHours]
  );
  return rows.map((r) => r.id);
}
