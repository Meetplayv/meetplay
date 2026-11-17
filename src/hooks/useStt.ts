import { useEffect, useRef, useState, useCallback } from 'react';
import { createSttAdapter } from '../lib/stt';
import type { RevisionPayload, STTAdapter } from '../lib/stt/STTAdapter';

interface UseSttOptions {
  enabled: boolean;          // transcription toggled on
  connected: boolean;        // WS connected
  localParticipantId?: string;
  /** Room this capture belongs to. Forwarded to /api/stt so corrections can
   *  be persisted against the right transcript row (the recap reads them). */
  roomId?: string;
  /** Mirrors the ControlBar mic button: true = user muted the mic. When true,
   *  the adapter pauses audio capture so nothing is transcribed (STT has its
   *  own getUserMedia stream, separate from the LiveKit mic). */
  muted?: boolean;
  /** Called when the STT adapter hits a user-actionable failure (mic
   *  permission denied, etc.) so the UI can show why nothing is being
   *  transcribed. */
  onError?: (message: string) => void;
  /** Live mic input level (0..1), throttled to ~10/sec — powers the mic
   *  level meter so users can SEE audio reaching the app. */
  onLevel?: (level: number) => void;
  /**
   * NaijaVox correction from the /api/stt socket.
   *
   * This cannot ride the room socket: /api/stt is a separate WebSocket and
   * the server emits the revision on it. useStt owns the adapter, so it owns
   * the subscription too, and forwards it up to useMeeting to apply to the
   * caption state.
   */
  onRevision?: (revision: RevisionPayload) => void;
  /**
   * Ship one emission to the server. `text` is what the server counts;
   * `turnText`/`turnSeq` describe the turn it came from and are forwarded for
   * display only (see Utterance.turnText / Utterance.turnSeq).
   */
  sendCaption: (
    speakerId: string,
    text: string,
    isFinal: boolean,
    confidence?: number,
    turnText?: string,
    turnSeq?: number
  ) => void;
}

interface UseSttResult {
  sttEnabled: boolean;
  paused: boolean;
}

/**
 * Owns the STT adapter lifecycle: starts the configured STT adapter (mock,
 * webspeech, or deepgram — see VITE_STT_MODE) when transcription is enabled
 * AND the room is connected; stops it otherwise. Wires utterances to the
 * server via caption:event.
 */
export function useStt({ enabled, connected, localParticipantId, roomId, muted, onError, onLevel, onRevision, sendCaption }: UseSttOptions): UseSttResult {
  const adapterRef = useRef<STTAdapter | null>(null);
  const [sttEnabled, setSttEnabled] = useState(false);

  const sendCaptionRef = useRef(sendCaption);
  sendCaptionRef.current = sendCaption;

  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const onLevelRef = useRef(onLevel);
  onLevelRef.current = onLevel;

  const onRevisionRef = useRef(onRevision);
  onRevisionRef.current = onRevision;

  // The adapter is created once per call, but the room can arrive later (join
  // and reconnect paths set it at different times). A ref keeps startAdapter'
  // deps stable while still handing the adapter the current room.
  const roomIdRef = useRef(roomId);
  roomIdRef.current = roomId;

  const startAdapter = useCallback(() => {
    if (adapterRef.current) return;
    const adapter = createSttAdapter(localParticipantId, roomIdRef.current);
    adapter.onUtterance = (utterance) => {
      sendCaptionRef.current(
        utterance.speakerId,
        utterance.text,
        utterance.isFinal,
        utterance.confidence,
        utterance.turnText,
        utterance.turnSeq
      );
    };
    adapter.onError = (message) => {
      console.warn('[useStt] adapter error:', message);
      onErrorRef.current?.(message);
    };
    adapter.onLevel = (level) => onLevelRef.current?.(level);
    // Revisions arrive on THIS socket, not the room socket.
    adapter.onRevision = (revision) => onRevisionRef.current?.(revision);
    adapter.start();
    adapterRef.current = adapter;
    setSttEnabled(true);
  }, [localParticipantId]);

  const stopAdapter = useCallback(() => {
    if (adapterRef.current) {
      adapterRef.current.stop();
      adapterRef.current = null;
    }
    setSttEnabled(false);
  }, []);

  useEffect(() => {
    // Start the adapter when transcription is enabled. Deliberately do NOT
    // tear it down when `connected` flickers (room WS reconnect, Railway
    // restart, etc.): the adapter has its own reconnect/backoff, and stopping
    // it mid-handshake makes the browser throw "WebSocket is closed before
    // the connection is established". Captions queue locally while the room
    // WS is down and flush on reconnect (sendCaption handles that).
    if (enabled) {
      startAdapter();
    } else {
      stopAdapter();
    }
    return () => stopAdapter();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, startAdapter, stopAdapter]);

  // Mirror the mic button state into the adapter (pause capture when muted).
  useEffect(() => {
    adapterRef.current?.setMuted(muted ?? false);
  }, [muted]);

  return { sttEnabled, paused: enabled && !connected };
}
