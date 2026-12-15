import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { Room } from '../types/meeting';
import FeedbackDialog from '../components/feedback/FeedbackDialog';
import { getRoomToken } from '../lib/api';
import { getRecapToken } from '../lib/session';
import { alreadyAnswered, getProgress, sendFeedback, updateProgress } from '../lib/callFeedback';

/** Time on the call before asking. Overridable so it can be tested without waiting. */
const ASK_AFTER_MS = Number(import.meta.env.VITE_FEEDBACK_DELAY_SEC ?? 300) * 1000;
const TICK_MS = 5000;

interface Prompt {
  roomId: string;
  /** Captured up front: leaving a call clears the stored token. */
  token: string;
  mode: 'in_call' | 'exit';
}

/**
 * Decides when to ask for feedback.
 *
 *  - In the call: once, after this person's own 5 minutes.
 *  - On the way out (left, or the host ended it): anyone who has not answered,
 *    however short their stay and even if they closed the first dialog.
 *
 * Being removed by the host is deliberately neither: the room just disappears.
 *
 * Lives above the routes so the exit dialog can sit over whichever page the
 * person lands on. They are out of the call immediately; the question never
 * holds them in it.
 */
export function useCallFeedback(room: Room | null): { dialog: ReactNode; askOnExit: () => void } {
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const ended = room?.state === 'ended';
  const liveRoomId = room && !ended ? room.id : null;

  useEffect(() => {
    // Joined or left: an unanswered dialog from inside the old call goes away.
    // An exit dialog stays, unless a new call has started underneath it.
    setPrompt((p) => (p && p.mode === 'exit' && !liveRoomId ? p : null));
    const token = liveRoomId ? getRoomToken() : null;
    if (!liveRoomId || !token) return;

    if (!getProgress(liveRoomId).done) {
      void alreadyAnswered(liveRoomId, token).then((yes) => {
        if (yes) updateProgress(liveRoomId, { done: true });
      });
    }

    let last = Date.now();
    const timer = setInterval(() => {
      const now = Date.now();
      const p = getProgress(liveRoomId);
      // Background tabs tick as rarely as once a minute, which is real call
      // time. Anything much longer means the machine was asleep.
      const elapsedMs = p.elapsedMs + Math.min(now - last, 90_000);
      last = now;
      updateProgress(liveRoomId, { elapsedMs });
      if (elapsedMs >= ASK_AFTER_MS && !p.done && !p.dismissed) {
        setPrompt((cur) => cur ?? { roomId: liveRoomId, token, mode: 'in_call' });
      }
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [liveRoomId]);

  const roomId = room?.id ?? null;
  const askOnExit = useCallback(() => {
    if (!roomId || getProgress(roomId).done) return;
    const token = getRoomToken() ?? getRecapToken(roomId);
    if (token) setPrompt({ roomId, token, mode: 'exit' });
  }, [roomId]);

  useEffect(() => {
    if (ended) askOnExit();
  }, [ended, askOnExit]);

  const dialog = prompt && (
    <FeedbackDialog
      // Same key in and after the call, so a half-written answer survives
      // the meeting ending.
      key={prompt.roomId}
      mode={prompt.mode}
      onSubmit={async (answer) => {
        await sendFeedback(prompt.roomId, prompt.token, { ...answer, source: prompt.mode });
        updateProgress(prompt.roomId, { done: true });
      }}
      onClose={() => {
        updateProgress(prompt.roomId, prompt.mode === 'exit' ? { done: true } : { dismissed: true });
        setPrompt(null);
      }}
    />
  );

  return { dialog, askOnExit };
}
