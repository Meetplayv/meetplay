import { updateRoom, getParticipantsByRoom, listPointAwards, recordPointAward, hasPointAward } from './db/queries.js';
import { getGameEngine, destroyGameEngine } from './games/engine.js';
import { deleteLiveKitRoom } from './livekit/moderation.js';
import { stopRecordingForRoomEnd } from './livekit/recording.js';
import { channelManager } from './ws/channels.js';
import { omniClient } from './intelligence/omniClient.js';
import { closeCall } from './usage/meter.js';
import { computeAward, type AwardResult } from './ranks.js';

/**
 * Hard-end a meeting (host power). This is the single source of truth for
 * "end meeting" used by both the WS `room:end` handler and the
 * POST /api/rooms/:id/end route:
 *
 *   1. Mark the room ended (blocks new joins, sends clients to recap)
 *   2. Resolve the Word Count market (broadcast final odds + scores)
 *   3. Generate + persist the recap quiz (needs the in-memory buffer)
 *   4. STOP the game engine timers (transcripts are KEPT — the recap page
 *      and its transcript download need them; abandoned-room cleanup purges
 *      them later via FK cascade)
 *   5. Award points from the final leaderboard (accounts only, see below)
 *   6. DELETE the LiveKit room — this disconnects every media participant
 *      immediately, even clients that missed the WS signal
 *   7. Broadcast `room:ended` and close all WS sockets
 *
 * Idempotent: safe to call twice (e.g. WS + HTTP fallback in parallel).
 * Market resolution, quiz generation and point awards are all internally
 * guarded.
 */
export async function endMeetingRoom(roomId: string): Promise<void> {
  await updateRoom(roomId, { state: 'ended', ended_at: new Date().toISOString() });
  // Resolve the call-long market + generate the recap quiz while the engine
  // and its utterance buffer are still alive.
  const engine = getGameEngine(roomId);
  await engine.resolveMarket();
  // Resolving re-arms the flash timer, and destroyGameEngine does NOT clear it
  // (it deletes the map entry, but the timer closure keeps the engine alive).
  // Mark the engine disposed BEFORE resolving so scheduleNextFlash refuses to
  // arm a new timer — otherwise every ended meeting leaks a loop that writes a
  // flash round every ~3 minutes forever, into a room nothing can resolve.
  engine.markDisposed();
  await engine.resolveFlashRound();
  await engine.resolveUserMarkets();
  await engine.saveRecapQuiz();
  // NOTE: transcripts are intentionally NOT deleted here. The recap page
  // shows the full searchable transcript and offers a .txt download, and it
  // loads AFTER the meeting ends. The 24h abandoned-room cleanup purges
  // them (FK ON DELETE CASCADE) when the room eventually goes away.
  // Flush this meeting's pending utterances to the Omnilearn graph so the
  // recap's graph section has everything. Do NOT delete the nodes here —
  // same reasoning as the transcript: the recap loads after end, and it
  // reads the graph. `cleanup.ts` purges the nodes when the abandoned room
  // is finally dropped (ROOM_RETENTION_HOURS, default 24h), which is the
  // same moment the transcripts go. Best-effort and non-blocking.
  //
  // This is deliberately NOT `deleteMeeting()`: that method flushes first,
  // so calling it here would empty the graph the recap is about to read.
  // The privacy purge lives in exactly one place, cleanup.ts, alongside
  // the transcript purge — one retention policy, not two.
  omniClient.flushRoom(roomId).catch(() => {});

  // Points are computed from the FINAL leaderboard, so this must run after
  // every market has resolved but before the engine is destroyed. It never
  // throws: a scoring failure must not prevent the room from closing.
    //
    // It must NOT be silent either. `.catch(console.error)` hid a schema
    // mismatch for as long as it existed: every award write threw 42703 and
    // points simply never landed, with the only trace in a log nobody reads.
    // The failure is now returned to the caller so it can be surfaced.
    let awardError: string | null = null;
    try {
      await awardPointsForRoom(roomId, engine);
    } catch (e) {
      awardError = e instanceof Error ? e.message : String(e);
      console.error(`[points:${roomId}] AWARD FAILED, no points recorded: ${awardError}`);
    }

  destroyGameEngine(roomId);
  // Finalize any live recording before the room is deleted (egress needs the
  // room alive to finish writing the file).
  await stopRecordingForRoomEnd(roomId);
  await deleteLiveKitRoom(roomId);
  channelManager.broadcast(roomId, { type: 'room:ended', payload: {} });
  channelManager.closeRoom(roomId);
  closeCall(roomId);
    // The room IS closed at this point, so throwing would turn a partial
    // failure into a "meeting failed to end" response from HTTP callers and
    // an unhandled rejection from the WS path. Surface it instead.
    if (awardError) {
      console.error(`[points:${roomId}] room closed WITHOUT awarding: ${awardError}`);
    }
}

/**
 * Award call points to signed-in participants.
 *
 * RULES (see server/src/ranks.ts for the numbers):
 *
 *  - Only accounts earn. A guest can play the whole call; there is simply no
 *    row to credit. This is the main anti-abuse lever, because making a fresh
 *    account has a real cost and a leaderboard entry follows it forever.
 *  - One award per (user, room), enforced by a UNIQUE index. A retried end or
 *    a racing second path pays nothing extra.
 *  - "Players" is the number of DISTINCT people who actually played a round,
 *    not the join count. Eight people who joined and one who plays is a
 *    one-player game, and the competition multiplier says so.
 *  - Rounds are read from the leaderboard, so a spectator who joined but never
 *    submitted is neither counted as an opponent nor paid.
 */
async function awardPointsForRoom(
  roomId: string,
  engine: Awaited<ReturnType<typeof getGameEngine>>,
): Promise<void> {
  const leaderboard = await engine.buildLeaderboard();
  if (leaderboard.length === 0) return; // nobody played a round: nothing to pay

  const participants = await getParticipantsByRoom(roomId);
  const byId = new Map(participants.map((p: any) => [p.id, p]));

  // Opponents = distinct people with at least one played round.
  const players = leaderboard.length;
  const endedAt = Date.now();

  for (let i = 0; i < leaderboard.length; i++) {
    const entry = leaderboard[i];
    const participant = byId.get(entry.participantId) as any;
    const userId: string | null = participant?.user_id ?? null;
    if (!userId) continue; // guest: plays, but banks nothing

    if (await hasPointAward(userId, roomId)) continue;

    const joinedAt = participant?.joined_at ? new Date(participant.joined_at).getTime() : endedAt;
    const award: AwardResult = computeAward({
      place: i + 1,
      players,
      roundsPlayed: entry.roundsPlayed,
      msInRoom: Math.max(0, endedAt - joinedAt),
    });

    if (award.points <= 0) continue; // too short / no rounds: no ledger row

    await recordPointAward({
      userId,
      roomId,
      points: award.points,
      place: i + 1,
      players,
      roundsPlayed: entry.roundsPlayed,
      base: award.base,
      competition: award.competition,
      depth: award.depth,
    });
  }
}

/** Exported for the profile route: recent award history. */
export { listPointAwards };
