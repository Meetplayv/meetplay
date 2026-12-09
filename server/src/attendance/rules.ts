/**
 * Attendance rules — the single source of truth for "did this count?".
 *
 * A presence session says how many SECONDS someone was connected. It does not
 * say whether that adds up to attendance: a student who joins for two minutes,
 * waves, and leaves has a row with a duration, and an examiner does not want
 * them on the register. The rule is a floor on the share of the meeting.
 *
 * Measured against the meeting's WALL-CLOCK duration, not against the longest
 * attendee: 30 min of a 60 min lecture is half the class. Comparing to the
 * most-present person instead would let one very long connection push everyone
 * else under the floor.
 *
 * Pure functions, no I/O — both DB backends and the UI use the same code, so
 * the number in the sheet can never disagree with the number in the badge.
 */

/** Share of the meeting a participant must be present for to be counted. */
export const ATTENDANCE_MIN_SHARE = 0.5;

/** Rounded percentage used for display and for the ruling. */
export function attendancePercent(seconds: number, durationSec: number): number {
  if (!durationSec || durationSec <= 0) return 0;
  return Math.round((seconds / durationSec) * 100);
}

/**
 * Does this person count as present for the meeting?
 *
 * `durationSec` is the meeting's wall-clock length. A zero or unknown duration
 * cannot produce a meaningful percentage, so it never counts — the recap falls
 * back to showing "length unknown" rather than admitting everyone.
 */
export function countsAsAttended(seconds: number, durationSec: number): boolean {
  if (!durationSec || durationSec <= 0) return false;
  if (seconds <= 0) return false;
  return seconds / durationSec >= ATTENDANCE_MIN_SHARE;
}
