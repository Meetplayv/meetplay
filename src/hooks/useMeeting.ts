import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
// Namespaced import, not a named one: `import { RoomEvent }` makes the SDK a
// hard eager dependency of the front door (518 KB parsed before any click).
// The namespace binding stays lazy — reading RoomEvent.Disconnected happens
// only inside the effect that runs once a room already exists.
import * as LK from 'livekit-client';
import type { Room } from '../types/meeting';
import type { LeaderboardEntry, RoomStateSnapshot, StartableGameType } from '../types/games';
import type { ChatMessage } from '../types/chat';
import * as api from '../lib/api';
import { connectToLiveKitWithRetry, reconnectLiveKit } from '../lib/livekit';
import { saveSessionSnapshot, clearSessionSnapshot, getSessionSnapshot, saveRecapToken } from '../lib/session';
import { buildBingoCard } from '../lib/games/bingo';
import { useWebSocket } from './useWebSocket';

/**
 * Why the media room was torn down.
 *
 * Four code paths call liveKitRoom.disconnect(), and they all produce the SAME
 * console signature (three data channels aborting with "User-Initiated
 * Abort", no reconnect attempt). When that appeared in a real user's console,
 * diagnosing it meant reading the source and guessing which of the four had
 * run — the log itself could not tell them apart.
 *
 * Recording the reason turns that guess into a fact the next time it happens,
 * and lets the UI say "the host ended the meeting" instead of the flatly wrong
 * "the media server isn't reachable".
 */
export type TeardownReason = 'left' | 'ended-by-host' | 'ended-by-me' | 'removed';

export interface MeetingStateTeardown {
  reason: TeardownReason;
  at: number;
}

export interface MeetingState {
  room: Room | null;
  participants: Array<{ id: string; name: string; isHost: boolean; isMuted: boolean; isCameraOff: boolean; handRaised: boolean; micAllowed: boolean; livekitIdentity: string | null }>;
  isHost: boolean;
  participantId: string | null;
  participantName: string | null;
  transcriptionEnabled: boolean;
  /** Tile shape chosen by the host for this call. */
  tileShape: import('../types/games').TileShape;
  connected: boolean;
  liveKitRoom: import('livekit-client').Room | null;
  liveKitConnected: boolean;
  liveKitReconnecting: boolean;
  livekitError: string | null;
  /**
   * Set when we disconnected on purpose, so the UI stops reporting a server
   * outage for a hang-up we initiated. Null while a connection is expected.
   */
  teardown: MeetingStateTeardown | null;
  /** Transient notice when the server rate-limited our frames. */
  rateLimitNotice?: string | null;
  messages: ChatMessage[];
  leaderboard: LeaderboardEntry[];
  activeRound: RoomStateSnapshot['activeRound'];
  market: RoomStateSnapshot['market'];
  flash: RoomStateSnapshot['flash'];
  userMarkets: RoomStateSnapshot['userMarkets'];
  userMarketError: string | null;
  bingo: RoomStateSnapshot['bingo'];
  stats: RoomStateSnapshot['stats'];
  gameStartError: string | null;
  livekitUrl: string;
  captions: Array<{
    speakerId: string;
    speakerName: string | null;
    text: string;
    isFinal: boolean;
    confidence?: number;
    /** Full text of the turn this caption belongs to (see STTAdapter's
     *  Utterance.turnText). Display-only: word counts read `text`. */
    turnText?: string;
    /** Turn identity, so display can tell a growing sentence from a new one
     *  that opens with the same words (see Utterance.turnSeq). */
    turnSeq?: number;
    /** Set when NaijaVox corrected this caption after it was shown. `text` is
     *  already the corrected version; these fields exist so the UI can mark
     *  the line as revised and so QA can see what was changed. */
    revised?: {
      original: string;
      reason: string;
      similarity: number;
      markers: string[];
    };
    timestamp: number;
  }>;
  gameQuiet: boolean;
  recording: boolean;
  /** Epoch ms the server says the live recording began (null when idle). */
  recordingStartedAt: number | null;
  /** Server can start a recording (LiveKit + an S3 destination configured). */
  recordingAvailable: boolean;
  /** Why recording is unavailable, verbatim from the server (null when it is available). */
  recordingReason: string | null;
  recordingResult: { downloadUrl: string | null; filename: string | null; finalizing?: boolean } | null;
  recordingError: string | null;
}

import type { RevisionPayload } from '../lib/stt/STTAdapter';

export interface MeetingActions {
  createAndJoin: (name?: string, password?: string) => Promise<string>;
  joinRoom: (
    roomId: string,
    name: string,
    password?: string,
    attendance?: { fullName?: string; matricNumber?: string }
  ) => Promise<void>;
  resumeSession: () => Promise<boolean>;
  sendChat: (content: string) => void;
  sendEmoji: (emoji: string) => void;
  toggleHand: (raised: boolean) => void;
  setTileShape: (shape: import('../types/games').TileShape) => void;
  toggleTranscription: (enabled: boolean) => void;
  endMeeting: () => void;
  startRecording: () => void;
  stopRecording: () => void;
  /** The record button: starts when idle, stops when live. */
  toggleRecording: () => void;
  muteParticipant: (targetId: string, muted?: boolean) => void;
  setParticipantCamera: (targetId: string, cameraOff: boolean) => void;
  setParticipantMicAllowed: (targetId: string, allowed: boolean) => void;
  removeParticipant: (targetId: string) => void;
  lockRoom: () => void;
  leave: () => void;
  sendCaption: (
    speakerId: string,
    text: string,
    isFinal: boolean,
    confidence?: number,
    turnText?: string,
    turnSeq?: number
  ) => void;
  /**
   * Apply a NaijaVox correction to the live captions.
   *
   * The revision arrives on the /api/stt socket (see useStt), not the room
   * socket, so it reaches caption state through this action instead of the
   * ws.on('stt:revision') listener that could never fire.
   */
  applyRevision: (revision: RevisionPayload) => void;
  submitAnswer: (roundId: string, answer: unknown) => void;
  startGame: (gameType: StartableGameType) => void;
  placeMarketBet: (guess: number) => void;
  placeFlashBet: (roundId: string, guess: number) => void;
  createUserMarket: (word: string, guess: number, durationSec?: number) => void;
  placeUserMarketBet: (roundId: string, guess: number) => void;
}

export function useMeeting(): [MeetingState, MeetingActions] {
  const ws = useWebSocket();
  const [room, setRoom] = useState<Room | null>(null);
  const [participants, setParticipants] = useState<MeetingState['participants']>([]);
  const [isHost, setIsHost] = useState(false);
  const [participantId, setParticipantId] = useState<string | null>(null);
  const [participantName, setParticipantName] = useState<string | null>(null);
  const [transcriptionEnabled, setTranscriptionEnabled] = useState(false);
  const [liveKitRoom, setLiveKitRoom] = useState<import('livekit-client').Room | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [activeRound, setActiveRound] = useState<RoomStateSnapshot['activeRound']>(null);
  const [gameStartError, setGameStartError] = useState<string | null>(null);
  const [market, setMarket] = useState<RoomStateSnapshot['market']>(null);
  const [flash, setFlash] = useState<RoomStateSnapshot['flash']>(null);
  const [userMarkets, setUserMarkets] = useState<RoomStateSnapshot['userMarkets']>([]);
  const [userMarketError, setUserMarketError] = useState<string | null>(null);
  const [bingo, setBingo] = useState<RoomStateSnapshot['bingo']>(null);
  const [stats, setStats] = useState<RoomStateSnapshot['stats']>([]);
  const [livekitUrl, setLivekitUrl] = useState('ws://localhost:7880');
  const [captions, setCaptions] = useState<MeetingState['captions']>([]);
  const [livekitError, setLivekitError] = useState<string | null>(null);
  // Why the media room was dropped, when we dropped it on purpose. Null means
  // "a connection is still expected here" — see TeardownReason.
  const [teardown, setTeardown] = useState<MeetingStateTeardown | null>(null);
  // Set when the server drops our frames (flood protection in ws/handler.ts).
  const [rateLimitNotice, setRateLimitNotice] = useState<string | null>(null);
  // Host-controlled grid layout; 16:9 unless the host picks otherwise.
  const [tileShape, setTileShapeState] = useState<import('../types/games').TileShape>('16:9');
  // WHO has a hand up. This is the single authority for raised hands, kept
  // separate from the participants array on purpose.
  //
  // Why: `hand:raised`/`hand:lowered` carry only { participantId }, so the old
  // listener did `prev.map(p => p.id === id ? {...p, handRaised: true} : p)` --
  // which is a SILENT no-op when no entry matches (map returns prev unchanged,
  // no error, no log). Meanwhile four paths seeded entries with
  // `handRaised: false` hardcoded, so a snapshot or a re-join could recreate an
  // entry after the broadcast and wipe the flag. Result: the hand was up on the
  // server, the UI could never learn it, and nothing threw -- "the raise hand
  // button does nothing, no visual effect".
  //
  // A set sidesteps entry identity entirely: events mutate the set, snapshots
  // seed it from the server's flags, and render derives from it. The two can no
  // longer disagree.
  const [raisedHands, setRaisedHands] = useState<Set<string>>(() => new Set());
  // THE derivation. `raisedHands` is the single authority; every consumer
  // reads this, never the raw array flag. A `handRaised` on an incoming
  // snapshot is ignored here on purpose, so the set stays the one source of
  // truth and a re-seed can never overwrite a broadcast mid-flight.
  const participantsWithHands = useMemo(
    () => participants.map((p) => ({ ...p, handRaised: raisedHands.has(p.id) })),
    [participants, raisedHands],
  );
  const rateLimitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [liveKitConnected, setLiveKitConnected] = useState(false);
  const [liveKitReconnecting, setLiveKitReconnecting] = useState(false);
  // Quiet mode: true while ANY participant is screen-sharing (host presenting).
  // Games keep syncing state but suppress attention-drawing notifications.
  const [gameQuiet, setGameQuiet] = useState(false);
  const [recording, setRecording] = useState(false);
  // Epoch ms the server says the live recording began, or null when idle.
  // Drives the elapsed clock so a reconnect resumes instead of restarting.
  const [recordingStartedAt, setRecordingStartedAt] = useState<number | null>(null);
  // Optimistic default: older servers omit `recordingAvailable`, so assume
  // available and let the server's recording:error carry the real reason.
  const [recordingAvailable, setRecordingAvailable] = useState(true);
  const [recordingReason, setRecordingReason] = useState<string | null>(null);
  const [recordingResult, setRecordingResult] = useState<MeetingState['recordingResult']>(null);
  const [recordingError, setRecordingError] = useState<string | null>(null);

  const roomTokenRef = useRef<string | null>(null);
  const roomIdRef = useRef<string | null>(null);
  // LiveKit reconnect bookkeeping: holds the last good connection params and
  // tracks whether a reconnect is in flight (so we don't double-reconnect).
  const lkParamsRef = useRef<{ roomName: string; identity: string; participantName: string; token: string; url: string } | null>(null);
  const reconnectInFlightRef = useRef(false);
  const intentionallyLeftRef = useRef(false);
  // After a scored round we keep the trophy screen for a short beat, then
  // clear activeRound so the game menu returns and another round can start.
  const SCORED_CLEAR_MS = 4000;
  const scoredClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Subscribe to WS events
  useEffect(() => {
    const unsubs: Array<() => void> = [];

    unsubs.push(
      ws.on('room:state', (payload: RoomStateSnapshot) => {
        // Normalise once: an older server omits micAllowed/livekitIdentity, and
        // an `undefined` micAllowed would read as falsy everywhere downstream.
        setParticipants(
          payload.participants.map((p) => ({
            ...p,
            micAllowed: p.micAllowed ?? false,
            livekitIdentity: p.livekitIdentity ?? null,
          }))
        );
        // Seed the raised-hand authority from the server's own flags. This is
        // the direction that was missing: the snapshot carries handRaised per
        // participant, but nothing read it, so a re-seed could not restore a
        // hand that was already up (and if it arrived after a broadcast, the
        // array entry's flag was simply overwritten with false).
        //
        // The snapshot is the server's FULL truth for the participants it
        // lists, so replace rather than union: a hand lowered while we were
        // disconnected would otherwise stay stuck up forever, because a
        // union-only merge never removes anything.
        //
        // Fresh entries are ADDED from the snapshot's flags (the direction that
        // was missing), but entries the snapshot covers are set to exactly what
        // the server says. Union-plus-prune, not blind replace, so a stray id
        // from a broadcast for someone no longer in the room cannot linger.
        setRaisedHands(() => {
          const next = new Set<string>();
          for (const p of payload.participants) {
            if ((p as { handRaised?: boolean }).handRaised) next.add(p.id);
          }
          return next;
        });
        setTranscriptionEnabled(payload.transcriptionEnabled);
        if (payload.tileShape) setTileShapeState(payload.tileShape);
        setActiveRound(payload.activeRound);
        setLeaderboard(payload.leaderboard);
        setMarket(payload.market);
        setFlash(payload.flash);
        setUserMarkets(payload.userMarkets ?? []);
        setBingo(payload.bingo);
        setStats(payload.stats ?? []);
        setRecording(Boolean(payload.recording));
      if (payload.recordingAvailable !== undefined) {
        setRecordingAvailable(payload.recordingAvailable);
      }
      if (payload.recordingReason !== undefined) {
        setRecordingReason(payload.recordingReason ?? null);
      }
      // A reconnect lands here instead of in a recording:started delta, so the
      // REC clock has to resume from the server, not from zero.
      if (payload.recordingStartedAt !== undefined) {
        setRecordingStartedAt(payload.recordingStartedAt ?? null);
      }
        if (payload.roomState) {
          setRoom((prev) => prev ? { ...prev, state: payload.roomState } : prev);
        }
      })
    );

    unsubs.push(
      ws.on('participant:joined', (payload: { id: string; name: string }) => {
        setParticipants((prev) => {
          if (prev.some((p) => p.id === payload.id)) return prev;
          return [...prev, { id: payload.id, name: payload.name, isHost: false, isMuted: false, isCameraOff: false, handRaised: false, micAllowed: false, livekitIdentity: null }];
        });
      })
    );

    unsubs.push(
      ws.on('participant:left', (payload: { id: string }) => {
        setParticipants((prev) => prev.filter((p) => p.id !== payload.id));
      })
    );

    unsubs.push(
      ws.on('participant:muted', (payload: { targetId: string; isMuted: boolean }) => {
        setParticipants((prev) =>
          prev.map((p) => (p.id === payload.targetId ? { ...p, isMuted: payload.isMuted } : p))
        );
      })
    );

    unsubs.push(
      ws.on('participant:mic_allowed', (payload: { targetId: string; allowed: boolean }) => {
        setParticipants((prev) =>
          prev.map((p) => (p.id === payload.targetId ? { ...p, micAllowed: payload.allowed, isMuted: payload.allowed ? p.isMuted : true } : p))
        );
      })
    );

    unsubs.push(
      ws.on('participant:camera', (payload: { targetId: string; isCameraOff: boolean }) => {
        setParticipants((prev) =>
          prev.map((p) => (p.id === payload.targetId ? { ...p, isCameraOff: payload.isCameraOff } : p))
        );
      })
    );

    unsubs.push(
      ws.on('participant:removed', (payload: { targetId: string }) => {
        if (payload.targetId === participantId) {
          // I was removed by the host — same as leaving: no reconnect,
          // drop LiveKit cleanly so no zombie connection survives.
          intentionallyLeftRef.current = true;
          reconnectInFlightRef.current = false;
          setTeardown({ reason: 'removed', at: Date.now() });
          ws.disconnect();
          liveKitRoom?.disconnect();
          setRoom(null);
          setParticipants([]);
          setLiveKitRoom(null);
          setLiveKitConnected(false);
          setLiveKitReconnecting(false);
          setLivekitError(null);
          api.clearRoomToken();
        } else {
          setParticipants((prev) => prev.filter((p) => p.id !== payload.targetId));
        }
      })
    );

    unsubs.push(
      ws.on('host:promoted', (payload: { participantId: string }) => {
        setParticipants((prev) =>
          prev.map((p) => ({
            ...p,
            isHost: p.id === payload.participantId,
          }))
        );
        if (payload.participantId === participantId) {
          setIsHost(true);
        }
      })
    );

    unsubs.push(
      ws.on('transcript:toggled', (payload: { enabled: boolean }) => {
        setTranscriptionEnabled(payload.enabled);
      })
    );

    unsubs.push(
      ws.on('chat:received', (payload: ChatMessage) => {
        setMessages((prev) => [...prev, payload]);
      })
    );

    unsubs.push(
      ws.on('emoji:received', (payload: { participantId: string; participantName?: string; emoji: string }) => {
        const msg: ChatMessage = {
          id: `emoji-${payload.participantId}-${Date.now()}`,
          participantId: payload.participantId,
          participantName: payload.participantName ?? 'Someone',
          content: payload.emoji,
          createdAt: new Date().toISOString(),
        };
        setMessages((prev) => [...prev, msg]);
      })
    );

    unsubs.push(
      ws.on('caption:event', (payload: MeetingState['captions'][number]) => {
        setCaptions((prev) => [...prev.slice(-60), payload]);
      })
    );

    // NaijaVox revision: Deepgram rendered pidgin as English and the shadow
    // produced a pidgin-preserving reading. Replace the text IN PLACE on the
    // caption that carried the same original text -- never append a second
    // caption, which would show the same speech twice and corrupt Word Count
    // and Bingo, which read every caption once.
    //
    // Matched from the end because the revision refers to the most recent
    // final with that text; scanning forward could hit an older identical
    // utterance ("yes" said twice).
    // NOTE: the NaijaVox revision listener used to live here, on the ROOM
    // socket. It could never fire: /api/stt is a different WebSocket and the
    // server emits stt:revision there (it holds the audio). The handler now
    // lives in applyRevision below and is wired through useStt.

    unsubs.push(
      ws.on('room:ended', () => {
        // Meeting is over for EVERYONE (host ended). Kill the LiveKit retry
        // logic BEFORE disconnecting — otherwise the Disconnected event fires
        // and the reconnect path resurrects a zombie connection to a dying
        // room (re-joining + re-publishing media on the landing page).
        intentionallyLeftRef.current = true;
        reconnectInFlightRef.current = false;
        setTeardown({ reason: 'ended-by-host', at: Date.now() });
        setRoom((prev) => prev ? { ...prev, state: 'ended' } : prev);
        ws.disconnect();
        liveKitRoom?.disconnect();
        setLiveKitRoom(null);
        setLiveKitConnected(false);
        setLiveKitReconnecting(false);
        setLivekitError(null);
      })
    );

    unsubs.push(
      ws.on('_reconnect_failed', () => {
        // WebSocket reconnects exhausted: room:end can no longer be delivered
        // over WS. The HTTP fallback still works (endRoom), so tell the host
        // to hit End again rather than stay stuck on a dead socket.
        setLivekitError(
          'Connection lost. If you are the host, click “End meeting” again to end via the secure fallback.'
        );
      })
    );

    unsubs.push(
      ws.on('recording:started', (payload: { recording: boolean; startedAt: number }) => {
        setRecording(true);
        setRecordingStartedAt(payload?.startedAt ?? Date.now());
        setRecordingResult(null);
        setRecordingError(null);
      })
    );

    unsubs.push(
      ws.on('recording:stopped', (payload: { recording: boolean; downloadUrl: string | null; filename: string | null; finalizing?: boolean }) => {
        // The state change only. The link arrives later as `recording:ready`,
        // because waiting for the upload to finish before flipping this made
        // the stop button look dead for up to a minute.
        setRecording(false);
        setRecordingStartedAt(null);
        setRecordingError(null);
        // An empty payload here means "nothing was recording"; don't wipe a
        // link that a previous stop already delivered.
        //
        // `finalizing` is the server telling US a second stop landed while the
        // first was still closing the file. Same end state (recording is off)
        // but the notice must say "finalizing", not go silent.
        if (payload.finalizing) {
          setRecordingResult({ downloadUrl: null, filename: null, finalizing: true });
        } else if (payload.downloadUrl || payload.filename) {
          setRecordingResult({ downloadUrl: payload.downloadUrl, filename: payload.filename });
        }
      })
    );

    unsubs.push(
      ws.on('recording:ready', (payload: { downloadUrl: string | null; filename: string | null }) => {
        setRecordingResult({ downloadUrl: payload.downloadUrl, filename: payload.filename });
      })
    );

    unsubs.push(
      ws.on('recording:error', (payload: { message: string }) => {
        // Do NOT clear the clock here: a failed START is not a failed
        // recording, and a stale error must not stop the REC timer.
        setRecording(false);
        setRecordingError(payload.message);
      })
    );

    unsubs.push(
      ws.on('room:locked', () => {
        setRoom((prev) => prev ? { ...prev, state: 'locked' } : prev);
      })
    );

    unsubs.push(
      ws.on('game:round:open', (payload: { roundId: string; gameType: string; question: unknown; timeLimit: number }) => {
        setGameStartError(null);
        // A new round is starting — cancel any pending scored-clear timer so it
        // can't wipe out the fresh round.
        if (scoredClearTimerRef.current) {
          clearTimeout(scoredClearTimerRef.current);
          scoredClearTimerRef.current = null;
        }
        setActiveRound({
          roundId: payload.roundId,
          gameType: payload.gameType,
          state: 'open',
          roundData: payload.question,
          timeLimit: payload.timeLimit,
          startedAt: new Date().toISOString(),
        });
      })
    );

    unsubs.push(
      ws.on('game:round:locked', () => {
        setActiveRound((prev) => prev ? { ...prev, state: 'locked' } : prev);
      })
    );

    unsubs.push(
      ws.on('game:round:scored', (payload: { roundId: string; results: any[]; leaderboard: LeaderboardEntry[] }) => {
        setLeaderboard(payload.leaderboard);
        setActiveRound((prev) => prev?.roundId === payload.roundId ? { ...prev, state: 'scored' } : prev);
        // Show the trophy briefly, then clear activeRound so the "Start a
        // game" menu returns and another round can be played. Without this the
        // round sat in 'scored' forever, hiding the menu (one-round-and-done).
        if (scoredClearTimerRef.current) clearTimeout(scoredClearTimerRef.current);
        scoredClearTimerRef.current = setTimeout(() => {
          setActiveRound((prev) => (prev?.state === 'scored' ? null : prev));
        }, SCORED_CLEAR_MS);
      })
    );

    unsubs.push(
      ws.on('game:start:rejected', (payload: { reason: string }) => {
        setGameStartError(payload.reason);
      })
    );

    // ── Word Count Guess market (always-on) ──
    unsubs.push(
      ws.on('game:market:open', (payload: { roundId: string; targetWord: string; startedAt: string }) => {
        setMarket({
          roundId: payload.roundId,
          targetWord: payload.targetWord,
          startedAt: payload.startedAt,
          liveCount: 0,
          odds: {},
          myBet: null,
          resolved: false,
        });
      })
    );

    unsubs.push(
      ws.on('game:market:update', (payload: { roundId: string; targetWord: string; liveCount: number; odds: Record<string, number> }) => {
        setMarket((prev) =>
          prev && prev.roundId === payload.roundId
            ? { ...prev, liveCount: payload.liveCount, odds: payload.odds }
            : prev
        );
      })
    );

    unsubs.push(
      ws.on('game:market:bet', (payload: { roundId: string; participantId: string; participantName: string; guess: number; lockedOdds: number; liveCount: number }) => {
        setMarket((prev) => {
          if (!prev || prev.roundId !== payload.roundId) return prev;
          // If this is my own bet, remember my locked odds
          const myBet =
            payload.participantId === participantId
              ? { guess: payload.guess, lockedOdds: payload.lockedOdds }
              : prev.myBet;
          return { ...prev, myBet, liveCount: payload.liveCount };
        });
      })
    );

    unsubs.push(
      ws.on('game:market:resolved', (payload: { roundId: string; targetWord: string; actualCount: number; results: any[]; leaderboard: LeaderboardEntry[] }) => {
        setLeaderboard(payload.leaderboard);
        setMarket((prev) =>
          prev && prev.roundId === payload.roundId
            ? { ...prev, resolved: true, actualCount: payload.actualCount, liveCount: payload.actualCount }
            : prev
        );
      })
    );

    // ── Flash WCB (random short windows) ──
    unsubs.push(
      ws.on('game:flash:open', (payload: { roundId: string; targetWord: string; windowMs: number; startedAt: string; endsAt: string }) => {
        setFlash({
          roundId: payload.roundId,
          targetWord: payload.targetWord,
          windowMs: payload.windowMs,
          startedAt: payload.startedAt,
          endsAt: payload.endsAt,
          liveCount: 0,
          odds: {},
          myBet: null,
          resolved: false,
        });
      })
    );

    unsubs.push(
      ws.on('game:flash:update', (payload: { roundId: string; targetWord: string; liveCount: number; odds: Record<string, number>; remainingMs: number }) => {
        setFlash((prev) =>
          prev && prev.roundId === payload.roundId
            ? { ...prev, liveCount: payload.liveCount, odds: payload.odds, endsAt: new Date(Date.now() + payload.remainingMs).toISOString() }
            : prev
        );
      })
    );

    unsubs.push(
      ws.on('game:flash:bet', (payload: { roundId: string; participantId: string; participantName: string; guess: number; lockedOdds: number; liveCount: number }) => {
        setFlash((prev) => {
          if (!prev || prev.roundId !== payload.roundId) return prev;
          const myBet =
            payload.participantId === participantId
              ? { guess: payload.guess, lockedOdds: payload.lockedOdds }
              : prev.myBet;
          return { ...prev, myBet, liveCount: payload.liveCount };
        });
      })
    );

    unsubs.push(
      ws.on('game:flash:resolved', (payload: { roundId: string; targetWord: string; windowMs: number; actualCount: number; results: any[]; leaderboard: LeaderboardEntry[] }) => {
        setLeaderboard(payload.leaderboard);
        setFlash((prev) =>
          prev && prev.roundId === payload.roundId
            ? { ...prev, resolved: true, actualCount: payload.actualCount, liveCount: payload.actualCount }
            : prev
        );
      })
    );

    // ── Member-created word markets (community) ──
    unsubs.push(
      ws.on('game:userMarket:open', (payload: { roundId: string; targetWord: string; createdBy: string; createdByName: string; startedAt: string; durationSec?: number; endsAt?: string }) => {
        setUserMarkets((prev) => {
          if (prev.some((m) => m.targetWord === payload.targetWord)) return prev;
          return [
            ...prev,
            {
              roundId: payload.roundId,
              targetWord: payload.targetWord,
              createdBy: payload.createdBy,
              createdByName: payload.createdByName,
              startedAt: payload.startedAt,
              endsAt: payload.endsAt,
              durationSec: payload.durationSec,
              liveCount: 0,
              odds: {},
              myBet: null,
              resolved: false,
            },
          ];
        });
        setUserMarketError(null);
      })
    );

    unsubs.push(
      ws.on('game:userMarket:update', (payload: { roundId: string; targetWord: string; liveCount: number; odds: Record<string, number>; remainingMs?: number }) => {
        setUserMarkets((prev) =>
          prev.map((m) =>
            m.roundId === payload.roundId
              ? {
                  ...m,
                  liveCount: payload.liveCount,
                  odds: payload.odds,
                  endsAt: payload.remainingMs !== undefined ? new Date(Date.now() + payload.remainingMs).toISOString() : m.endsAt,
                }
              : m
          )
        );
      })
    );

    unsubs.push(
      ws.on('game:userMarket:bet', (payload: { roundId: string; targetWord: string; participantId: string; participantName: string; guess: number; lockedOdds: number; liveCount: number }) => {
        setUserMarkets((prev) =>
          prev.map((m) => {
            if (m.roundId !== payload.roundId) return m;
            const myBet =
              payload.participantId === participantId
                ? { guess: payload.guess, lockedOdds: payload.lockedOdds }
                : m.myBet;
            return { ...m, myBet, liveCount: payload.liveCount };
          })
        );
      })
    );

    unsubs.push(
      ws.on('game:userMarket:resolved', (payload: { roundId: string; targetWord: string; actualCount: number; results: any[]; leaderboard: LeaderboardEntry[] }) => {
        setLeaderboard(payload.leaderboard);
        setUserMarkets((prev) =>
          prev.map((m) => (m.roundId === payload.roundId ? { ...m, resolved: true, actualCount: payload.actualCount, liveCount: payload.actualCount } : m))
        );
      })
    );

    unsubs.push(
      ws.on('game:userMarket:error', (payload: { message: string }) => {
        setUserMarketError(payload.message);
        setTimeout(() => setUserMarketError(null), 5000);
      })
    );

    // ── Buzzword Bingo (always-on) ──
    unsubs.push(
      ws.on('bingo:open', (payload: { roundId: string; roundNumber: number }) => {
        setBingo((prev) => {
          if (prev && prev.roundId === payload.roundId) return prev;
          // First round: prev is null, so the old code returned null and the
          // card never rendered — clicking Buzzword Bingo did nothing. Also
          // rebuild the card on EVERY new round: the seed (roomId +
          // participantId + roundNumber) changes per round, so a new round
          // must deal a fresh card even when prev exists.
          return {
            roundId: payload.roundId,
            roundNumber: payload.roundNumber,
            myCard: buildBingoCard(roomIdRef.current ?? '', participantId ?? '', payload.roundNumber),
            myMarks: [],
            winner: null,
          };
        });
      })
    );

    unsubs.push(
      ws.on('bingo:mark', (payload: { roundId: string; indices: number[] }) => {
        setBingo((prev) => {
          if (!prev || prev.roundId !== payload.roundId) return prev;
          const myMarks = Array.from(new Set([...prev.myMarks, ...payload.indices]));
          return { ...prev, myMarks };
        });
      })
    );

    unsubs.push(
      ws.on('bingo:win', (payload: { roundId: string; roundNumber: number; participantId: string; participantName: string; lineType: string }) => {
        setBingo((prev) =>
          prev && prev.roundId === payload.roundId
            ? { ...prev, winner: { participantId: payload.participantId, participantName: payload.participantName } }
            : prev
        );
      })
    );

    // ── Um-O-Meter / share-of-voice stats ──
    unsubs.push(
      ws.on('stats:update', (payload: { stats: RoomStateSnapshot['stats'] }) => {
        setStats(payload.stats ?? []);
      })
    );

    return () => {
      if (scoredClearTimerRef.current) clearTimeout(scoredClearTimerRef.current);
      unsubs.forEach((u) => u());
    };
  }, [ws, participantId, liveKitRoom]);

  // ---------------------------------------------------------------------
  // LiveKit resilience: reconnect automatically after an unexpected drop.
  // A network blip disconnects the room; instead of showing a permanent
  // "audio/video unavailable" banner we silently retry with backoff and
  // only surface the error if reconnection fails.
  // ---------------------------------------------------------------------
  useEffect(() => {
    if (!liveKitRoom) return;

    const onDisconnected = () => {
      if (intentionallyLeftRef.current) return; // user left — no reconnect
      const params = lkParamsRef.current;
      if (!params || reconnectInFlightRef.current) return;

      console.warn('[meeting] LiveKit disconnected — attempting reconnect…');
      setLiveKitConnected(false);
      setLiveKitReconnecting(true);
      setLivekitError(null); // don't show the red banner while retrying
      reconnectInFlightRef.current = true;

      reconnectLiveKit(
        params.roomName,
        params.identity,
        params.participantName,
        params.token,
        params.url,
        {
          shouldStop: () => intentionallyLeftRef.current,
          onRetry: (attempt, delay) =>
            console.warn(`[meeting] reconnect attempt ${attempt + 1} in ${delay}ms`),
        },
      ).then((result) => {
        reconnectInFlightRef.current = false;
        if (intentionallyLeftRef.current) {
          // Meeting ended while a reconnect was in flight — drop the new
          // connection instead of restoring a zombie room.
          result?.room?.disconnect();
          return;
        }
        if (result && !result.error) {
          console.log('[meeting] LiveKit reconnected');
          setLiveKitRoom(result.room);
          setLiveKitConnected(true);
          setLiveKitReconnecting(false);
          setLivekitError(null);
        } else {
          console.error('[meeting] LiveKit reconnect failed:', result?.error);
          setLiveKitReconnecting(false);
          setLivekitError(result?.error ?? 'Lost connection to the media server.');
        }
      });
    };

    liveKitRoom.on(LK.RoomEvent.Disconnected, onDisconnected);
    return () => {
      liveKitRoom.off(LK.RoomEvent.Disconnected, onDisconnected);
    };
  }, [liveKitRoom]);

  const createAndJoin = useCallback(async (name?: string, password?: string): Promise<string> => {
    intentionallyLeftRef.current = false;
    setTeardown(null); // a connection is expected again
    const result = await api.createRoom(name, password);
    roomTokenRef.current = result.token;
    roomIdRef.current = result.room.id;
    setRoom(result.room as Room);
    setParticipantId(result.participant.id);
    setParticipantName(result.participant.name || 'Host');
    setIsHost(true);
    setLivekitUrl(result.livekitUrl);
    setParticipants([{ id: result.participant.id, name: result.participant.name || 'Host', isHost: true, isMuted: false, isCameraOff: false, handRaised: false, micAllowed: false, livekitIdentity: null }]);

    // Connect WebSocket
    ws.connect(result.room.id, result.participant.id, result.token);

    saveSessionSnapshot({
      roomId: result.room.id,
      participantId: result.participant.id,
      participantName: result.participant.name || 'Host',
      isHost: true,
      livekitUrl: result.livekitUrl,
      token: result.token,
      password,
    });
    // Keep recap access under the room's own key: ending the call clears the
    // global token slot, and the redirect to /recap races that teardown.
    saveRecapToken(result.room.id, result.token);

    // Connect LiveKit
    if (result.livekitAvailable === false) {
      // Server confirmed LiveKit is unreachable — skip the 8 s timeout
      console.warn('[meeting] LiveKit not available (server-side check), skipping connection.');
      setLivekitError('The media server is not running or unreachable.');
      setLiveKitConnected(false);
    } else {
      const lkToken = await api.getLiveKitToken(
        result.room.id,
        result.participant.id,
        result.participant.name || 'Host',
        result.token
      );
      lkParamsRef.current = {
        roomName: result.room.id,
        identity: result.participant.id,
        participantName: result.participant.name || 'Host',
        token: lkToken.token,
        url: result.livekitUrl,
      };
      const { room: lkRoom, error } = await connectToLiveKitWithRetry(
        result.room.id,
        result.participant.id,
        result.participant.name || 'Host',
        lkToken.token,
        result.livekitUrl
      );
      if (error) {
        console.error('[meeting] LiveKit connect error:', error);
        setLivekitError(error);
        setLiveKitConnected(false);
      } else {
        setLivekitError(null);
        setLiveKitConnected(true);
      }
      setLiveKitRoom(lkRoom);
    }

    return result.room.id;
  }, [ws]);

  const joinRoom = useCallback(
    async (
      roomId: string,
      name: string,
      password?: string,
      attendance?: { fullName?: string; matricNumber?: string }
    ) => {
      intentionallyLeftRef.current = false;
      setTeardown(null); // a connection is expected again
      const result = await api.joinRoom(roomId, name, password, attendance);
    roomTokenRef.current = result.token;
    roomIdRef.current = result.room.id;
    setRoom(result.room as Room);
    setParticipantId(result.participant.id);
    setParticipantName(result.participant.name);
    setIsHost(false);
    setLivekitUrl(result.livekitUrl);
    setParticipants([{ id: result.participant.id, name: result.participant.name, isHost: false, isMuted: false, isCameraOff: false, handRaised: false, micAllowed: false, livekitIdentity: null }]);

    // Connect WebSocket
    ws.connect(result.room.id, result.participant.id, result.token);

    saveSessionSnapshot({
      roomId: result.room.id,
      participantId: result.participant.id,
      participantName: result.participant.name,
      isHost: false,
      livekitUrl: result.livekitUrl,
      token: result.token,
      password,
    });
    // Attendees need the recap too — see saveRecapToken in lib/session.ts.
    saveRecapToken(result.room.id, result.token);

    // Fetch chat history
    try {
      const history = await api.getChatHistory(roomId, result.token);
      setMessages(history.messages);
    } catch {
      // no history available
    }

    // Connect LiveKit
    if (result.livekitAvailable === false) {
      console.warn('[meeting] LiveKit not available (server-side check), skipping connection.');
      setLivekitError('The media server is not running or unreachable.');
      setLiveKitConnected(false);
    } else {
      const lkToken = await api.getLiveKitToken(
        result.room.id,
        result.participant.id,
        result.participant.name,
        result.token
      );
      lkParamsRef.current = {
        roomName: result.room.id,
        identity: result.participant.id,
        participantName: result.participant.name,
        token: lkToken.token,
        url: result.livekitUrl,
      };
      const { room: lkRoom, error } = await connectToLiveKitWithRetry(
        result.room.id,
        result.participant.id,
        result.participant.name,
        lkToken.token,
        result.livekitUrl
      );
      if (error) {
        console.error('[meeting] LiveKit connect error:', error);
        setLivekitError(error);
        setLiveKitConnected(false);
      } else {
        setLivekitError(null);
        setLiveKitConnected(true);
      }
      setLiveKitRoom(lkRoom);
    }
  }, [ws]);

  /**
   * Resume a meeting after an accidental refresh. Rejoins the room via the
   * same userId — the server reuses the existing participant row (no
   * duplicate) — then restores WS + LiveKit + host status.
   * Returns true on success.
   */
  const resumeSession = useCallback(async (): Promise<boolean> => {
    const snap = getSessionSnapshot();
    if (!snap) return false;

    intentionallyLeftRef.current = false;
    setTeardown(null); // a connection is expected again
    try {
      const result = await api.joinRoom(snap.roomId, snap.participantName, snap.password);
      roomTokenRef.current = result.token;
      roomIdRef.current = result.room.id;
      setRoom(result.room as Room);
      setParticipantId(result.participant.id);
      setParticipantName(result.participant.name);
      setIsHost(snap.isHost); // restore host status (WS room:state also syncs it)
      setLivekitUrl(result.livekitUrl);
      setParticipants([{ id: result.participant.id, name: result.participant.name, isHost: snap.isHost, isMuted: false, isCameraOff: false, handRaised: false, micAllowed: false, livekitIdentity: null }]);

      ws.connect(result.room.id, result.participant.id, result.token);

      // Re-fetch chat history
      try {
        const history = await api.getChatHistory(snap.roomId, result.token);
        setMessages(history.messages);
      } catch {
        /* no history */
      }

      // LiveKit: same token flow; retry wrapper handles transient blips.
      if (result.livekitAvailable === false) {
        setLivekitError('The media server is not running or unreachable.');
        setLiveKitConnected(false);
      } else {
        const lkToken = await api.getLiveKitToken(
          result.room.id,
          result.participant.id,
          result.participant.name,
          result.token
        );
        lkParamsRef.current = {
          roomName: result.room.id,
          identity: result.participant.id,
          participantName: result.participant.name,
          token: lkToken.token,
          url: result.livekitUrl,
        };
        const { room: lkRoom, error } = await connectToLiveKitWithRetry(
          result.room.id,
          result.participant.id,
          result.participant.name,
          lkToken.token,
          result.livekitUrl
        );
        if (error) {
          console.error('[meeting] LiveKit reconnect error after refresh:', error);
          setLivekitError(error);
          setLiveKitConnected(false);
        } else {
          setLivekitError(null);
          setLiveKitConnected(true);
        }
        setLiveKitRoom(lkRoom);
      }
      // Refresh the snapshot with the fresh token so a SECOND refresh also
      // resumes cleanly (join reuses the participant row either way).
      saveSessionSnapshot({
        roomId: result.room.id,
        participantId: result.participant.id,
        participantName: result.participant.name,
        isHost: snap.isHost,
        livekitUrl: result.livekitUrl,
        token: result.token,
        password: snap.password,
      });
      saveRecapToken(result.room.id, result.token);
      return true;
    } catch (e) {
      // A room that was ended or locked is NOT a failure worth a stack trace:
      // the stored snapshot is simply stale (people routinely reopen an old
      // meeting link after the host ended it). Logging it as an error sent
      // everyone hunting a bug that did not exist, so 403/404 are handled as
      // "this session is over" and everything else stays a real error.
      const status = e instanceof api.ApiError ? e.status : 0;
      if (status === 403 || status === 404) {
        console.info('[meeting] stored session is no longer valid (%s) - starting fresh', status);
      } else {
        console.error('[meeting] resumeSession failed:', e);
      }
      clearSessionSnapshot();
      return false;
    }
  }, [ws]);

  const sendChat = useCallback((content: string) => {
    ws.send('chat:send', { content });
  }, [ws]);

  const sendEmoji = useCallback((emoji: string) => {
    ws.send('emoji:send', { emoji });
  }, [ws]);

  const setTileShape = useCallback((shape: import('../types/games').TileShape) => {
    ws.send('room:set-tile-shape', { shape });
  }, [ws]);

  const toggleHand = useCallback((raised: boolean) => {
    ws.send(raised ? 'hand:raise' : 'hand:lower', {});
  }, [ws]);

  const toggleTranscription = useCallback(async (enabled: boolean) => {
    // Optimistic flip — UI responds instantly; server broadcast confirms
    // for everyone (and corrects us if the request fails).
    setTranscriptionEnabled(enabled);
    const token = api.getRoomToken();
    if (!token || !room) return;
    try {
      await api.toggleTranscription(room.id, enabled, token);
      // Server broadcasts transcript:toggled which also updates state
    } catch (e) {
      console.error('[meeting] toggle transcription error:', e);
      // Revert on failure so UI matches reality
      setTranscriptionEnabled(!enabled);
    }
  }, [room]);

  /**
   * End the meeting for EVERYONE (host power).
   * Sends `room:end` over WS (server broadcasts + hard-deletes the LiveKit
   * room) AND fires the HTTP endpoint as an idempotent fallback so the room
   * still ends if the host's WS is down (e.g. right after a network blip).
   */
  const endMeeting = useCallback(() => {
    const token = api.getRoomToken();
    const roomId = roomIdRef.current;
    // End is final: never auto-reconnect, even if the broadcast is delayed
    // and the server-side room deletion races our disconnect.
    intentionallyLeftRef.current = true;
    reconnectInFlightRef.current = false;
    setTeardown({ reason: 'ended-by-me', at: Date.now() });
    ws.send('room:end', {});
    if (token && roomId) {
      api
        .endRoom(roomId, token)
        .then(() => {
          // If our WS was dead and the broadcast never arrived, finish the
          // local cleanup now (the App route navigates to recap on 'ended').
          setRoom((prev) => (prev ? { ...prev, state: 'ended' } : prev));
          intentionallyLeftRef.current = true;
          ws.disconnect();
          liveKitRoom?.disconnect();
          setLiveKitRoom(null);
          setLiveKitConnected(false);
          api.clearRoomToken();
        })
        .catch((e) => console.error('[meeting] endRoom HTTP fallback failed:', e));
    }
  }, [ws, liveKitRoom]);

  const muteParticipant = useCallback((targetId: string, muted = true) => {
    ws.send('participant:mute', { targetId, muted });
  }, [ws]);

  const startRecording = useCallback(() => {
    setRecordingError(null);
    setRecordingResult(null);
    ws.send('recording:start', {});
  }, [ws]);

  /**
   * The host's record toggle. One entry point for both directions so a second
   * click can never do nothing: the server treats a repeat start as a
   * re-sync, and stop always names the recording explicitly.
   */
  const toggleRecording = useCallback(() => {
    if (recording) {
      ws.send('recording:stop', {});
    } else {
      setRecordingError(null);
      setRecordingResult(null);
      ws.send('recording:start', {});
    }
  }, [ws, recording]);

  const stopRecording = useCallback(() => {
    ws.send('recording:stop', {});
  }, [ws]);

  const setParticipantCamera = useCallback((targetId: string, cameraOff: boolean) => {
    ws.send('participant:camera', { targetId, cameraOff });
  }, [ws]);

  /** Host grants or revokes a microphone (lecture mode, rooms above the gate). */
  const setParticipantMicAllowed = useCallback((targetId: string, allowed: boolean) => {
    ws.send('participant:mic_allow', { targetId, allowed });
  }, [ws]);

  const removeParticipant = useCallback((targetId: string) => {
    ws.send('participant:remove', { targetId });
  }, [ws]);

  const lockRoom = useCallback(() => {
    ws.send('room:lock', {});
  }, [ws]);

  const leave = useCallback(() => {
    intentionallyLeftRef.current = true;
    reconnectInFlightRef.current = false;
    setTeardown({ reason: 'left', at: Date.now() });
    ws.disconnect();
    liveKitRoom?.disconnect();
    setLiveKitRoom(null);
    setLiveKitConnected(false);
    setLiveKitReconnecting(false);
    setLivekitError(null);
    setRoom(null);
    setParticipants([]);
    setMessages([]);
    setCaptions([]);
    setRecording(false);
    setRecordingStartedAt(null);
    setRecordingResult(null);
    setRecordingError(null);
    api.clearRoomToken();
    clearSessionSnapshot();
  }, [ws, liveKitRoom]);

  const sendCaption = useCallback(
    (
      speakerId: string,
      text: string,
      isFinal: boolean,
      confidence?: number,
      turnText?: string,
      turnSeq?: number
    ) => {
      // `text` is the countable delta (the tail on a resumed turn) and the
      // server's word accounting keeps using it; turnText/turnSeq only describe
      // the turn so display can render the whole sentence as one line.
      ws.send('caption:event', { speakerId, text, isFinal, confidence, turnText, turnSeq });
    },
    [ws]
  );

  /**
   * NaijaVox correction -> live captions.
   *
   * Reached from useStt, i.e. from the /api/stt socket, because that is where
   * the server emits the revision. Matching is by TEXT, never turnSeq: the
   * client's turnSeq is its own counter while Flux's turn_index is Deepgram's,
   * so they drift and would silently mis-pair.
   *
   * `original` is Flux's whole turn. A caption may hold that sentence in
   * `turnText`, only the delta in `text`, or a partial while streaming, so try
   * exact first and then two-way containment, newest caption first.
   */
  const applyRevision = useCallback((payload: RevisionPayload) => {
    if (!payload?.text || payload.text === payload.original) return;
    const norm = (s: string) =>
      s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
    const want = norm(payload.original ?? '');
    if (!want) return;

    setCaptions((prev) => {
      let hit = -1;
      // 1) Exact match on the whole turn text, newest first.
      for (let i = prev.length - 1; i >= 0 && hit < 0; i--) {
        const cands = [prev[i].turnText ?? '', prev[i].text].map(norm).filter(Boolean);
        if (cands.some((s) => s === want)) hit = i;
      }
      // 2) Containment, either direction.
      //
      // On a RESUMED turn the caption's `text` holds only the new TAIL words
      // while Flux reports the WHOLE turn as `original`. A tail is a SUFFIX,
      // so the prefix comparison this used to do could never match it, and
      // every correction after the first turn was dropped in silence.
      //
      //   caption partial, original complete -> want CONTAINS cand
      //   caption complete, original a tail  -> cand CONTAINS want
      //
      // The 2-word floor stops a stray "yes"/"na" capturing a whole turn.
      if (hit < 0) {
        for (let i = prev.length - 1; i >= 0 && hit < 0; i--) {
          for (const cand of [prev[i].turnText ?? '', prev[i].text].map(norm)) {
            if (cand.split(' ').filter(Boolean).length < 2) continue;
            if (cand.includes(want) || want.includes(cand)) {
              hit = i;
              break;
            }
          }
        }
      }
      // No match (usual cause: the caption aged out of the line cap).
      // Dropping it is correct -- inventing a caption is worse than the
      // original wording.
      if (hit < 0) return prev;

      const next = prev.slice();
      // Both fields: the overlay prefers turnText, so replacing only `text`
      // would leave the old wording on screen.
      next[hit] = {
        ...next[hit],
        text: payload.text,
        turnText: payload.text,
        revised: {
          original: (payload.original ?? '').trim(),
          reason: payload.reason,
          similarity: payload.similarity,
          markers: payload.markers ?? [],
        },
      };
      return next;
    });
  }, []);

  // Quiet mode: watch LiveKit for any active screen-share track.
  // When a participant starts presenting, game notifications suspend.
  useEffect(() => {
    if (!liveKitRoom) {
      setGameQuiet(false);
      return;
    }
    const update = () => {
      const anySharing = Array.from(liveKitRoom.remoteParticipants.values()).some(
        (p) => p.isScreenShareEnabled
      ) || liveKitRoom.localParticipant.isScreenShareEnabled;
      setGameQuiet(anySharing);
    };
    const onTrackSub = (p: any) => {
      const pub = p?.getTrackPublications?.().find((t: any) => t.source === 'screen_share');
      pub?.on('subscribed', update);
      pub?.on('unsubscribed', update);
    };
    liveKitRoom.localParticipant.on('trackPublished', update);
    liveKitRoom.localParticipant.on('trackUnpublished', update);
    liveKitRoom.on('participantConnected', onTrackSub);
    liveKitRoom.on('participantDisconnected', update);
    update();
    const interval = setInterval(update, 2000); // safety net for edge cases
    return () => {
      clearInterval(interval);
      liveKitRoom.localParticipant.off('trackPublished', update);
      liveKitRoom.localParticipant.off('trackUnpublished', update);
      liveKitRoom.off('participantConnected', onTrackSub);
      liveKitRoom.off('participantDisconnected', update);
    };
  }, [liveKitRoom]);

  const submitAnswer = useCallback((roundId: string, answer: unknown) => {
    ws.send('game:submit', { roundId, answer });
  }, [ws]);

  const startGame = useCallback((gameType: StartableGameType) => {
    setGameStartError(null);
    ws.send('game:start', { gameType });
  }, [ws]);

  const placeMarketBet = useCallback((guess: number) => {
    setMarket((prev) => {
      if (prev && !prev.resolved && !prev.myBet) {
        // optimistic local lock; server confirms via game:market:bet
        return { ...prev, myBet: { guess, lockedOdds: 1 } };
      }
      return prev;
    });
    const marketRef = market;
    if (marketRef && !marketRef.resolved) {
      ws.send('game:submit', { roundId: marketRef.roundId, answer: { guess } });
    }
  }, [ws, market]);

  const placeFlashBet = useCallback((roundId: string, guess: number) => {
    setFlash((prev) => {
      if (prev && prev.roundId === roundId && !prev.resolved && !prev.myBet) {
        // optimistic local lock; server confirms via game:flash:bet
        return { ...prev, myBet: { guess, lockedOdds: 1 } };
      }
      return prev;
    });
    ws.send('game:submit', { roundId, answer: { guess } });
  }, [ws]);

  const createUserMarket = useCallback((word: string, guess: number, durationSec?: number) => {
    ws.send('game:userMarket:create', { word, guess, durationSec });
  }, [ws]);

  const placeUserMarketBet = useCallback((roundId: string, guess: number) => {
    setUserMarkets((prev) =>
      prev.map((m) =>
        m.roundId === roundId && !m.resolved && !m.myBet
          ? { ...m, myBet: { guess, lockedOdds: 1 } }
          : m
      )
    );
    ws.send('game:submit', { roundId, answer: { guess } });
  }, [ws]);

  // The server meters incoming frames; when it drops ours we have to say so —
  // a silently missing caption or bet looks like a bug in the game itself.
  useEffect(() => {
    const off = ws.on('rate:limited', (payload: { perSec: number; roomLimited: boolean }) => {
      setRateLimitNotice(
        payload.roomLimited
          ? 'This room is very busy — some updates were dropped.'
          : 'You are sending updates faster than the limit — some were dropped.',
      );
      if (rateLimitTimer.current) clearTimeout(rateLimitTimer.current);
      rateLimitTimer.current = setTimeout(() => setRateLimitNotice(null), 6000);
    });
    return off;
  }, [ws]);
  // Raise/lower hand. The server has always broadcast hand:raised / hand:lowered;
  // nothing on the client listened for them, so the button looked completely dead
  // (no badge, no list entry, no way to put the hand back down).
  useEffect(() => {
    const offRaised = ws.on('hand:raised', (payload: { participantId: string }) => {
      // Mutate the authority, not the array. The array entry may not exist yet
      // (or may be re-created later by a snapshot); the set cannot miss.
      setRaisedHands((prev) => {
        if (prev.has(payload.participantId)) return prev;
        const next = new Set(prev);
        next.add(payload.participantId);
        return next;
      });
    });
    const offLowered = ws.on('hand:lowered', (payload: { participantId: string }) => {
      setRaisedHands((prev) => {
        if (!prev.has(payload.participantId)) return prev;
        const next = new Set(prev);
        next.delete(payload.participantId);
        return next;
      });
    });
    return () => {
      offRaised();
      offLowered();
    };
  }, [ws]);

  // Host changed the tile shape for the room.
  useEffect(() => {
    const off = ws.on('room:tileShape', (payload: { shape: import('../types/games').TileShape }) => {
      setTileShapeState(payload.shape);
    });
    return off;
  }, [ws]);

  const state: MeetingState = {
    room,
    participants: participantsWithHands,
    isHost,
    participantId,
    participantName,
    transcriptionEnabled,
    connected: ws.connected,
    liveKitRoom,
    liveKitConnected,
    liveKitReconnecting,
    livekitError,
    teardown,
    rateLimitNotice,
    messages,
    leaderboard,
    activeRound,
    market,
    flash,
    userMarkets,
    userMarketError,
    bingo,
    stats,
    gameStartError,
    livekitUrl,
    captions,
    gameQuiet,
    recording,
    recordingStartedAt,
    recordingAvailable,
    recordingReason,
    recordingResult,
    recordingError,
    tileShape,
  };

  const actions = useMemo<MeetingActions>(
    () => ({
      setTileShape,
      createAndJoin,
      joinRoom,
      resumeSession,
      sendChat,
      sendEmoji,
      toggleHand,
      toggleTranscription,
      endMeeting,
      startRecording,
      stopRecording,
      toggleRecording,
      muteParticipant,
      setParticipantCamera,
      setParticipantMicAllowed,
      removeParticipant,
      lockRoom,
      leave,
      sendCaption,
      applyRevision,
      submitAnswer,
      startGame,
      placeMarketBet,
      placeFlashBet,
      createUserMarket,
      placeUserMarketBet,
    }),
    [
      setTileShape,
      createAndJoin,
      joinRoom,
      resumeSession,
      sendChat,
      sendEmoji,
      toggleHand,
      toggleTranscription,
      endMeeting,
      startRecording,
      stopRecording,
      toggleRecording,
      muteParticipant,
      setParticipantCamera,
      setParticipantMicAllowed,
      removeParticipant,
      lockRoom,
      leave,
      sendCaption,
      submitAnswer,
      startGame,
      placeMarketBet,
      placeFlashBet,
      createUserMarket,
      placeUserMarketBet,
    ]
  );

  return [state, actions];
}