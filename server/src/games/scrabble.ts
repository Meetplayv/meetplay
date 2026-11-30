import type { UtteranceInfo } from './qualityGate.js';

export interface ScrabbleRound {
  bank: string[];
  /** Shuffled letter tiles derived from real meeting words (duplicates possible). */
  pool: string[];
}

/**
 * What the CLIENT receives. `bank` is deliberately absent: it is the answer
 * key. Shipping it meant anyone could read 367 valid words straight out of
 * the WebSocket frame and paste them in.
 */
export interface ScrabblePublicRound {
  pool: string[];
  /** Tile count only, so the UI can render "nothing to spell yet" without leaking words. */
  bankSize: number;
}

const MIN_WORD_LENGTH = 2;
// 35 tiles: the original 24 left only ~25% of spoken words spellable, so
// players could rarely form anything and submitted empty rounds.
const POOL_MAX_LETTERS = 35;

/**
 * Build a Letter Tiles round from utterances:
 *  - pool: letters harvested from real meeting words, shuffled.
 *  - bank: the words a player may spell. CRITICALLY this is narrowed to the
 *    words that can actually be built from the tiles dealt. It used to hold
 *    every word said (~367), while the pool held ~27 letters — so ~75% of
 *    "valid" words were unspellable and the game was unplayable.
 *    The bank itself is never sent to the client.
 */
export function buildScrabbleRound(utterances: UtteranceInfo[]): ScrabbleRound {
  const words = new Set<string>();
  for (const u of utterances) {
    const tokens = u.text
      .toLowerCase()
      .replace(/[^a-z0-9'-]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= MIN_WORD_LENGTH && /[a-z]/.test(w));
    for (const t of tokens) {
      words.add(t);
    }
  }

  const shuffled = Array.from(words).sort(() => Math.random() - 0.5);
  const letters: string[] = [];
  for (const w of shuffled) {
    if (letters.length >= POOL_MAX_LETTERS) break;
    letters.push(...w.split(''));
  }
  // Fisher-Yates shuffle of the tile pool
  for (let i = letters.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [letters[i], letters[j]] = [letters[j], letters[i]];
  }

  // Deal the tiles FIRST, then keep only words those tiles can spell. Word
  // values must be computed against the final pool, so this filter has to
  // come after the shuffle, not before.
  const bank = Array.from(words)
    .filter((w) => canFormWord(w, letters))
    .sort();

  return { bank, pool: letters };
}

/** The client-safe projection of a round: tiles, never the answer key. */
export function toPublicScrabbleRound(round: ScrabbleRound): ScrabblePublicRound {
  return { pool: round.pool, bankSize: round.bank.length };
}

/** A word is in the bank (word must have been said in the meeting). */
export function validateWord(word: string, bank: string[]): boolean {
  return bank.includes(word.toLowerCase().trim());
}

/** Can the word be spelled with the tiles in the pool (letter counts)? */
export function canFormWord(word: string, pool: string[]): boolean {
  const counts = new Map<string, number>();
  for (const l of pool) counts.set(l, (counts.get(l) ?? 0) + 1);
  for (const ch of word.toLowerCase()) {
    const c = counts.get(ch) ?? 0;
    if (c <= 0) return false;
    counts.set(ch, c - 1);
  }
  return true;
}

/** Points by word length: 2→100, 3→200, 4→350, 5+→500. */
export function wordPoints(word: string): number {
  const len = word.length;
  if (len <= 2) return 100;
  if (len === 3) return 200;
  if (len === 4) return 350;
  return 500;
}

/**
/**
 * Score a submission: length-based points per valid word (must be in the
 * bank AND spellable from the pool) + a uniqueness bonus if no other
 * submission played that word.
 *
 * Anti-spam, all enforced here because the client is not trustworthy:
 *  - MAX_WORDS_PER_SUBMISSION caps how many distinct words can pay out
 *  - the uniqueness bonus is capped in total, so farming many short unique
 *    words can't out-earn a couple of real ones
 */
export const MAX_WORDS_PER_SUBMISSION = 12;
export const MAX_UNIQUENESS_BONUS = 1500;
export const UNIQUENESS_BONUS_PER_WORD = 500;

export function calculateScore(
  words: string[],
  bank: string[],
  pool: string[],
  allSubmissions: Array<{ words: string[] }>
): { points: number; uniquenessBonus: number; wordDetails: Array<{ word: string; base: number; unique: boolean }>; dropped: number } {
  const uniqueWords = new Set(words.map((w) => String(w).toLowerCase().trim()));
  let totalPoints = 0;
  let totalBonus = 0;
  const wordDetails: Array<{ word: string; base: number; unique: boolean }> = [];
  let scoredCount = 0;

  // Longest first: if a client submits more words than allowed, the cap
  // should favour the words that actually take effort, not alphabetical luck.
  const ordered = Array.from(uniqueWords).sort((a, b) => b.length - a.length || a.localeCompare(b));
  let dropped = 0;

  for (const w of ordered) {
    if (!validateWord(w, bank) || !canFormWord(w, pool)) continue;
    if (scoredCount >= MAX_WORDS_PER_SUBMISSION) {
      dropped++;
      continue;
    }
    scoredCount++;
    const isUnique = !allSubmissions.some(
      (s) => s.words.some((sw) => String(sw).toLowerCase().trim() === w)
    );
    const base = wordPoints(w);
    const bonus = isUnique
      ? Math.min(UNIQUENESS_BONUS_PER_WORD, MAX_UNIQUENESS_BONUS - totalBonus)
      : 0;
    totalPoints += base + bonus;
    totalBonus += bonus;
    wordDetails.push({ word: w, base, unique: isUnique });
  }

  return {
    points: totalPoints,
    uniquenessBonus: totalBonus,
    wordDetails,
    dropped,
  };
}

export function scoreScrabble(
  submission: { words: string[] },
  roundData: ScrabbleRound,
  allSubmissions: Array<{ words: string[] }>
): number {
  const result = calculateScore(submission.words, roundData.bank, roundData.pool, allSubmissions);
  return result.points;
}
