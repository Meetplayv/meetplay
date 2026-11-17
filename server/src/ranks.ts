// Rank + points engine — PURE, no DB, no imports.
//
// The whole progression lives here so it can be tested without a database and
// so the client can render tiers from the same numbers the server awards.
//
// WHY the formula is multiplicative: a naive "1st place = 100 points" pays a
// two-person room the same as a packed one, so the optimal strategy becomes
// "make a room with one friend and win every round". Three independent
// multipliers each punish a different exploit:
//
//   base       — where you finished
//   competition — how many real opponents were there   (kills small rooms)
//   depth      — how many rounds were actually played  (kills join-and-idle)
//
// Any one of them can zero or flatten a payout on its own; together they make
// a big, long, contested call worth several times a farmed one.

export type Tier =
  | 'wood'
  | 'bronze'
  | 'silver'
  | 'gold'
  | 'platinum'
  | 'diamond'
  | 'master'
  | 'grandmaster';

export interface TierDef {
  tier: Tier;
  label: string;
  /** Points at which this tier begins. */
  min: number;
  /** Points at which the next tier begins (Infinity for the last). */
  next: number;
  divisions: number;
  /** Accent colour for UI badges (hex). */
  colour: string;
  emoji: string;
}

/**
 * Tier ladder. Each tier except Master/Grandmaster is split into four
 * divisions (IV -> I), so the progress bar visibly moves early on instead of
 * sitting still for hundreds of points.
 */
export const TIERS: TierDef[] = [
  { tier: 'wood', label: 'Wood', min: 0, next: 100, divisions: 4, colour: '#8b6b4a', emoji: '🌲' },
  { tier: 'bronze', label: 'Bronze', min: 100, next: 300, divisions: 4, colour: '#b4713a', emoji: '🥉' },
  { tier: 'silver', label: 'Silver', min: 300, next: 700, divisions: 4, colour: '#9aa5b1', emoji: '🥈' },
  { tier: 'gold', label: 'Gold', min: 700, next: 1400, divisions: 4, colour: '#d4a72c', emoji: '🥇' },
  { tier: 'platinum', label: 'Platinum', min: 1400, next: 2500, divisions: 4, colour: '#4fd1c5', emoji: '💠' },
  { tier: 'diamond', label: 'Diamond', min: 2500, next: 4000, divisions: 4, colour: '#5b9dd9', emoji: '💎' },
  { tier: 'master', label: 'Master', min: 4000, next: 6000, divisions: 1, colour: '#a78bfa', emoji: '👑' },
  { tier: 'grandmaster', label: 'Grandmaster', min: 6000, next: Infinity, divisions: 1, colour: '#f472b6', emoji: '🏆' },
];

const DIVISION_LABELS = ['IV', 'III', 'II', 'I'];

/**
 * Points for a finishing position, before multipliers.
 * Exported so the UI can show "what a win is worth" without duplicating it.
 */
export const PLACEMENT_BASE: Record<number, number> = {
  1: 100,
  2: 60,
  3: 40,
  4: 25,
  5: 25,
  6: 25,
};

export function baseForPlacement(place: number): number {
  if (place >= 1 && place <= 6) return PLACEMENT_BASE[place];
  return place > 0 ? 15 : 10; // 7th+ scores 15, unranked participation 10
}

/**
 * Multiplier by headcount. The 0.25x at two players is the load-bearing
 * anti-farm rule: duoing all evening earns a quarter of a real meeting per
 * call, so self-dealing cannot outpace genuine use.
 */
export function competitionFactor(players: number): number {
  if (players <= 1) return 0;
  if (players === 2) return 0.25;
  if (players === 3) return 0.55;
  if (players === 4) return 0.75;
  if (players <= 6) return 1;
  if (players <= 9) return 1.15;
  return 1.3;
}

/** Multiplier by rounds played. Zero rounds pays nothing at all. */
export function depthFactor(rounds: number): number {
  if (rounds <= 0) return 0;
  if (rounds <= 2) return 0.4;
  if (rounds <= 5) return 0.7;
  if (rounds <= 9) return 1;
  return 1.15;
}

/** Minimum time in the room for a payout (ms). Filters join-and-idle. */
export const MIN_MS_IN_ROOM = 5 * 60 * 1000;

export interface AwardInput {
  /** 1-based finishing position, or 0 when unranked. */
  place: number;
  players: number;
  roundsPlayed: number;
  /** Milliseconds between joining and room end. */
  msInRoom: number;
}

export interface AwardResult {
  points: number;
  base: number;
  competition: number;
  depth: number;
  /** Why zero, when zero — surfaced in the API so it is never a silent 0. */
  reason?: 'too-short' | 'no-rounds' | 'solo';
}

/**
 * The payout for one participant in one call.
 * Rounds to the nearest integer; small rooms round down to zero often, which
 * is intended — a farmed call should feel worthless.
 */
export function computeAward(input: AwardInput): AwardResult {
  const { place, players, roundsPlayed, msInRoom } = input;
  const base = baseForPlacement(place);
  const competition = competitionFactor(players);
  const depth = depthFactor(roundsPlayed);

  if (players <= 1) return { points: 0, base, competition, depth, reason: 'solo' };
  if (msInRoom < MIN_MS_IN_ROOM) return { points: 0, base, competition, depth, reason: 'too-short' };
  if (roundsPlayed <= 0) return { points: 0, base, competition, depth, reason: 'no-rounds' };

  return { points: Math.round(base * competition * depth), base, competition, depth };
}

export interface RankState {
  points: number;
  tier: Tier;
  tierLabel: string;
  division: string | null;
  /** e.g. "Gold III" or "Master". */
  label: string;
  colour: string;
  emoji: string;
  /** Points already banked inside the current tier. */
  pointsIntoTier: number;
  /** Points needed to span the current tier. */
  pointsForTier: number;
  /** Points remaining to the next tier's first division. */
  toNextTier: number;
  /** 0..1 progress through the current tier. */
  progress: number;
  /** The tier above, or null at the top. */
  nextTier: Tier | null;
}

/** Resolve a point total into tier, division and progress. Never throws. */
export function rankFor(points: number): RankState {
  const pts = Math.max(0, Number.isFinite(points) ? points : 0);

  // Last tier whose min we have reached.
  let index = 0;
  for (let i = 0; i < TIERS.length; i++) {
    if (pts >= TIERS[i].min) index = i;
  }
  const def = TIERS[index];
  const isTop = def.next === Infinity;
  const span = isTop ? 1 : def.next - def.min;
  const into = pts - def.min;

  let division: string | null = null;
  if (def.divisions > 1) {
    // Wood IV is the floor: 0 points shows as IV, not V.
    const step = span / def.divisions;
    const idx = Math.min(def.divisions - 1, Math.floor(into / step));
    division = DIVISION_LABELS[idx];
  }

  return {
    points: pts,
    tier: def.tier,
    tierLabel: def.label,
    division,
    label: division ? `${def.label} ${division}` : def.label,
    colour: def.colour,
    emoji: def.emoji,
    pointsIntoTier: into,
    pointsForTier: span,
    toNextTier: isTop ? 0 : Math.max(0, def.next - pts),
    progress: isTop ? 1 : Math.min(1, into / span),
    nextTier: isTop ? null : TIERS[index + 1].tier,
  };
}
