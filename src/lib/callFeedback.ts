// What this browser knows about asking for feedback, per call.
//
// Kept in sessionStorage so a refresh neither restarts the timer nor asks
// again, with an in-memory copy for browsers that block storage. The server
// holds the authoritative "already answered" (one answer per person per call).
import { getServerUrl } from './api';

export interface FeedbackProgress {
  /** Time spent on this call so far. */
  elapsedMs: number;
  /** Closed the in-call dialog: don't reopen it, but still ask on the way out. */
  dismissed: boolean;
  /** Answered, or declined on the way out: never ask again for this call. */
  done: boolean;
}

const cache = new Map<string, FeedbackProgress>();
const key = (roomId: string) => `meetplay_feedback:${roomId}`;

export function getProgress(roomId: string): FeedbackProgress {
  let p = cache.get(roomId);
  if (!p) {
    p = { elapsedMs: 0, dismissed: false, done: false };
    try {
      p = { ...p, ...JSON.parse(sessionStorage.getItem(key(roomId)) ?? '{}') } as FeedbackProgress;
    } catch {
      /* blocked or corrupt storage: start fresh */
    }
    cache.set(roomId, p);
  }
  return p;
}

export function updateProgress(roomId: string, patch: Partial<FeedbackProgress>): void {
  const next = { ...getProgress(roomId), ...patch };
  cache.set(roomId, next);
  try {
    sessionStorage.setItem(key(roomId), JSON.stringify(next));
  } catch {
    /* non-fatal */
  }
}

export const ISSUES = [
  { id: 'audio', label: 'Audio' },
  { id: 'video', label: 'Video' },
  { id: 'connection', label: 'Connection' },
  { id: 'hard_to_use', label: 'Hard to use' },
  { id: 'other', label: 'Something else' },
] as const;

export interface FeedbackAnswer {
  rating: number;
  issues: string[];
  comment: string;
  source: 'in_call' | 'exit';
}

const url = (roomId: string) => `${getServerUrl()}/api/rooms/${roomId}/feedback`;

/** False when unknown: worst case someone is asked twice, and the server drops the repeat. */
export async function alreadyAnswered(roomId: string, token: string): Promise<boolean> {
  try {
    const res = await fetch(url(roomId), { headers: { Authorization: `Bearer ${token}` } });
    return res.ok && (await res.json()).submitted === true;
  } catch {
    return false;
  }
}

export async function sendFeedback(roomId: string, token: string, answer: FeedbackAnswer): Promise<void> {
  const res = await fetch(url(roomId), {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(answer),
  });
  if (!res.ok) throw new Error(`Feedback failed (${res.status})`);
}
