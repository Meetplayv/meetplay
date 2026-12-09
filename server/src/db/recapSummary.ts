/**
 * Shared recap summary computation — the SINGLE source of truth for
 * leaderboard + key quotes scoring.
 *
 * Both DB backends (memory.ts and pgQueries.ts) fetch raw rows, assemble the
 * same `RecapBase` shape, and call `withSummary()` here. A scoring change is
 * made once, never twice, so the backends can't drift.
 *
 * Pure function: no I/O, no imports from either backend.
 */

import { ATTENDANCE_MIN_SHARE } from '../attendance/rules.js';

export interface RoomRecording {
  id: string;
  /** Directly playable/downloadable URL when the bucket is public. */
  downloadUrl: string | null;
  /** Object key inside the bucket (always present; the URL may be null). */
  filepath: string | null;
  audioOnly: boolean;
  durationSec: number;
  startedAt: string | null; // ISO
  createdAt: string; // ISO
}

export interface RecapBase {
  room: {
    id: string;
    name: string | null;
    createdAt: string; // ISO
    endedAt: string | null; // ISO
    duration: number;
  };
  participants: Array<{
    id: string;
    name: string;
    isHost: boolean;
    joinedAt: string; // ISO
  }>;
  transcript: Array<{
    id: string;
    participantName: string;
    text: string;
    createdAt: string; // ISO
  }>;
  gameRounds: Array<{
    id: string;
    gameType: string;
    roundData: unknown;
    startedAt: string; // ISO
    endedAt: string | null; // ISO
    state: string;
    submissions: Array<{
      participantId: string;
      participantName: string;
      submission: unknown;
      score: number;
    }>;
  }>;
  /** Call recordings for this room, newest first ([] when never recorded). */
  recordings?: RoomRecording[];
  /**
   * Attendance sheet: one row per person who was actually present, with TOTAL
   * time in the call (summed across reconnects) and the academic fields
   * captured on the join form. Ordered by time present, longest first, so the
   * register reads the way a lecturer expects.
   *
   * Independent of `participants`: a row there is an identity record and
   * survives a closed tab, so it cannot answer "how long were they here".
   */
  attendance?: AttendanceRow[];
}

export interface AttendanceRow {
  participantId: string;
  /** Display handle — what other people saw in the call. */
  name: string;
  /** From the join form; null when the person never filled it in. */
  fullName: string | null;
  matricNumber: string | null;
  /** Total seconds present across every session in this room. */
  seconds: number;
  /** How many separate visits (a reconnect inside the grace window is 1). */
  sessions: number;
  firstJoinedAt: string;
  lastSeenAt: string;
  stillPresent: boolean;
  /** Share of the meeting's wall-clock duration, 0..1, rounded to 3dp. */
  share: number;
  /** That share as a percentage, rounded — the number shown on the sheet. */
  percent: number;
  /**
   * Whether this person's time clears the attendance floor. A student who
   * joined for two minutes has a real duration and still does not count.
   * Rows below the floor are returned but flagged, never silently dropped:
   * hiding them would make a registrar wonder where a person went.
   */
  counts: boolean;
}

export interface LeaderboardEntry {
  participantId: string;
  participantName: string;
  score: number;
  pointsPerRound: number;
  roundsPlayed: number;
}

export interface KeyQuote {
  quote: string;
  speakerName: string;
  correctGuesses: number;
  totalGuesses: number;
}

export interface RecapData extends RecapBase {
  leaderboard: LeaderboardEntry[];
  keyQuotes: KeyQuote[];
  /**
   * Summary of the register: how many people count, how many fell short, and
   * the floor that decided it. The UI reads the floor from here rather than
   * hardcoding 50%, so moving the threshold moves the label with it.
   */
  attendanceSummary?: {
    counted: number;
    belowFloor: number;
    minSharePercent: number;
  };
}

/**
 * Compute leaderboard (pointsPerRound primary, total tiebreak) and key quotes
 * (Who Said That quotes ranked by correct-guess count).
 */
export function withSummary(recap: RecapBase): RecapData {
  // ---- Leaderboard ----
  const totals = new Map<string, { total: number; roundsPlayed: number; name: string }>();
  for (const p of recap.participants) {
    totals.set(p.id, { total: 0, roundsPlayed: 0, name: p.name });
  }
  for (const round of recap.gameRounds) {
    for (const s of round.submissions ?? []) {
      const entry = totals.get(s.participantId);
      if (!entry) continue;
      entry.total += s.score ?? 0;
      if (round.state === 'scored' || round.state === 'locked') {
        entry.roundsPlayed++;
      }
    }
  }
  const leaderboard: LeaderboardEntry[] = Array.from(totals.entries())
    .filter(([_, v]) => v.roundsPlayed > 0)
    .map(([id, v]) => ({
      participantId: id,
      participantName: v.name,
      score: v.total,
      pointsPerRound: v.roundsPlayed > 0 ? Math.round((v.total / v.roundsPlayed) * 100) / 100 : 0,
      roundsPlayed: v.roundsPlayed,
    }))
    .sort((a, b) => {
      const ppr = b.pointsPerRound - a.pointsPerRound;
      return ppr !== 0 ? ppr : b.score - a.score;
    });

  // ---- Key quotes ----
  const keyQuotes: KeyQuote[] = [];
  for (const round of recap.gameRounds) {
    if (round.gameType !== 'who_said_that') continue;
    const rd = round.roundData as { quote?: string; speakerId?: string } | null;
    if (!rd?.quote) continue;
    const speaker = recap.participants.find((p) => p.id === rd.speakerId);
    const subs = round.submissions ?? [];
    const correctGuesses = subs.filter(
      (s) => (s.submission as { answer?: string } | null)?.answer === rd.speakerId
    ).length;
    keyQuotes.push({
      quote: rd.quote,
      speakerName: speaker?.name ?? 'Unknown',
      correctGuesses,
      totalGuesses: subs.length,
    });
  }
  keyQuotes.sort((a, b) => b.correctGuesses - a.correctGuesses);

  // ---- Attendance summary ----
  // Built from the rows already computed by the backend, so the counts here
  // can never disagree with what the sheet shows.
  const attendanceRows = recap.attendance ?? [];
  const attendanceSummary = {
    counted: attendanceRows.filter((a) => a.counts).length,
    belowFloor: attendanceRows.filter((a) => !a.counts).length,
    minSharePercent: Math.round(ATTENDANCE_MIN_SHARE * 100),
  };

  return { ...recap, leaderboard, keyQuotes, attendanceSummary };
}
