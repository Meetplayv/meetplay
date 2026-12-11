import { useState, useEffect } from 'react';
import {
  FiMic, FiMicOff, FiVideo, FiVideoOff,
  FiMonitor, FiMessageSquare, FiUsers,
  FiLogOut, FiSmile, FiCircle, FiWifi,
} from 'react-icons/fi';
import { LuHand } from 'react-icons/lu';
import { Track, RoomEvent, type Room } from 'livekit-client';
import TranscriptToggle from './TranscriptToggle';
import ThemeToggle from '../ThemeToggle';

const QUICK_EMOJIS = ['ðŸ‘', 'ðŸ˜‚', 'â¤ï¸', 'ðŸŽ‰', 'ðŸ¤”', 'ðŸ‘', 'ðŸ™Œ', 'ðŸ”¥'];

interface Props {
  isHost: boolean;
  transcriptionEnabled: boolean;
  recording: boolean;
  /**
   * False when the server has no storage destination for egress (no S3_*
   * env vars): the button stays visible but disabled with an explanatory
   * tooltip, instead of silently failing on click.
   */
  recordingAvailable?: boolean;
  /** Why recording is unavailable â€” shown to the host instead of a generic message. */
  recordingReason?: string | null;
  /** Epoch ms the live recording began - drives the on-button elapsed clock. */
  recordingStartedAt?: number | null;
  /** Authoritative mic state from MeetingRoom â€” works even when LiveKit is
   *  disconnected (text mode) or the mic track hasn't been published yet.
   *  Previously the icon derived from micPub?.isMuted, which is `undefined`
   *  without a LiveKit connection, so the button always looked ON and clicking
   *  did nothing. */
  micMuted?: boolean;
  onToggleRecording?: () => void;
  onToggleMic?: () => void;
  onToggleCam?: () => void;
  onToggleScreenShare?: () => void;
  onToggleChat?: () => void;
  onToggleParticipants?: () => void;
  onToggleTranscription?: (enabled?: boolean) => void;
  onRaiseHand?: () => void;
  /** True while MY hand is up, so the button can show it is latched. */
  handRaised?: boolean;
  /** Whether this client is currently in low-data mode (device profile). */
  liteMode?: boolean;
  /** Flip low-data mode and persist it. The room reconnects to apply it. */
  onToggleLiteMode?: () => void;
  onSendEmoji?: (emoji: string) => void;
  onLeave?: () => void;
  showChat: boolean;
  showParticipants: boolean;
  /**
   * The connected LiveKit room, or null while connecting / in text mode.
   * Passed explicitly rather than read from a context: the library's
   * RoomContext is not the one MeetingRoom provides, so reading it always
   * yielded undefined, and useLocalParticipant() throws without it.
   */
  room?: Room | null;
}

/**
 * Ticking mm:ss clock anchored to a SERVER timestamp.
 *
 * Server-anchored on purpose: a network blip makes the client re-join, and a
 * local counter would restart from 0:00 while the recording kept going,
 * showing the host a lie about how much tape exists.
 */
function RecElapsed({ startedAt }: { startedAt: number | null }) {
  const [, forceTick] = useState(0);

  useEffect(() => {
    if (!startedAt) return;
    // 1s granularity is all the display needs; re-render on each tick.
    const id = setInterval(() => forceTick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [startedAt]);

  if (!startedAt) return null;

  // A clock skew between server and browser can make this briefly negative;
  // clamp so it never renders "-0:03".
  const totalSec = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  const label = h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;

  return <span className="ml-1 text-xs tabular-nums">{label}</span>;
}

export default function ControlBar({
  isHost,
  transcriptionEnabled,
  recording,
  recordingAvailable = true,
  recordingReason = null,
  recordingStartedAt = null,
  micMuted,
  onToggleRecording,
  onToggleMic,
  onToggleCam,
  onToggleScreenShare,
  onToggleChat,
  onToggleParticipants,
  onToggleTranscription,
  onRaiseHand,
  handRaised = false,
  liteMode = false,
  onToggleLiteMode,
  onSendEmoji,
  onLeave,
  showChat,
  showParticipants,
  room,
}: Props) {
  // Read the room passed down instead of the library's RoomContext.
  //
  // Two reasons, both paid for already: the library context is EMPTY for us
  // (MeetingRoom provides our own), so every context read returned undefined;
  // and useLocalParticipant() THROWS "No room provided" when it finds nothing,
  // which crashes the whole meeting rather than just this bar.
  const liveKitRoom: Room | null = room ?? null;
  const localParticipant = liveKitRoom?.localParticipant ?? null;
  const micPub = localParticipant?.getTrackPublication(Track.Source.Microphone);
  const camPub = localParticipant?.getTrackPublication(Track.Source.Camera);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  // The camera track publication can be missing or stale at first paint (the
  // track is published asynchronously after connect), and LiveKit keeps a
  // publication object when a track is merely muted. Subscribing to the room's
  // own events re-renders this bar when that changes, so the icon reflects the
  // REAL camera state instead of a snapshot taken on mount.
  const [, forceCamTick] = useState(0);
  useEffect(() => {
    if (!liveKitRoom) return;
    const sync = () => forceCamTick((n) => n + 1);
    liveKitRoom.on(RoomEvent.TrackPublished, sync);
    liveKitRoom.on(RoomEvent.TrackUnpublished, sync);
    liveKitRoom.on(RoomEvent.TrackMuted, sync);
    liveKitRoom.on(RoomEvent.TrackUnmuted, sync);
    liveKitRoom.on(RoomEvent.LocalTrackPublished, sync);
    liveKitRoom.on(RoomEvent.LocalTrackUnpublished, sync);
    return () => {
      liveKitRoom.off(RoomEvent.TrackPublished, sync);
      liveKitRoom.off(RoomEvent.TrackUnpublished, sync);
      liveKitRoom.off(RoomEvent.TrackMuted, sync);
      liveKitRoom.off(RoomEvent.TrackUnmuted, sync);
      liveKitRoom.off(RoomEvent.LocalTrackPublished, sync);
      liveKitRoom.off(RoomEvent.LocalTrackUnpublished, sync);
    };
  }, [liveKitRoom]);
  // Screen share needs getDisplayMedia (desktop only)
  const [isTouchDevice] = useState(
    () => typeof window !== 'undefined' && ('ontouchstart' in window || navigator.maxTouchPoints > 0)
  );

  const isMicOn = micMuted !== undefined ? !micMuted : !micPub?.isMuted;
  // Three states, not two: no camera track at all (never published, permission
  // denied, or camera still off at join) is NOT the same as "camera on".
  const camState: 'off' | 'on' = camPub && !camPub.isMuted ? 'on' : 'off';

  const btnClass =
    'flex items-center justify-center w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-bg-elevated hover:bg-border text-foreground transition-colors duration-150 cursor-pointer active:scale-95';

  return (
    <div className="flex flex-wrap items-center justify-center gap-2 px-3 sm:px-4 py-2.5 sm:py-3 bg-bg-surface border-t border-border">
      {/* Mic â€” the same button carries the state: filled slash icon + red tint
          when off, plain mic when on, so the answer is legible at a glance and
          not only in the tooltip. */}
      <button
        onClick={onToggleMic}
        className={`${btnClass} ${!isMicOn ? 'bg-destructive/20 text-destructive hover:bg-destructive/30' : ''}`}
        title={isMicOn ? 'Microphone on â€” click to mute' : 'Microphone off â€” click to unmute'}
        aria-label={isMicOn ? 'Microphone on' : 'Microphone off'}
        aria-pressed={isMicOn}
      >
        {isMicOn ? <FiMic className="w-4 h-4" /> : <FiMicOff className="w-4 h-4" />}
      </button>

      {/* Camera â€” mirrors the mic button: crossed-out camera with a red tint
          when off, plain camera when on. Camera is OFF by default when joining
          a large room, so the previous "always looks on" icon misled exactly
          the people who joined silent. */}
      <button
        onClick={onToggleCam}
        className={`${btnClass} ${camState === 'off' ? 'bg-destructive/20 text-destructive hover:bg-destructive/30' : ''}`}
        title={camState === 'on' ? 'Camera on â€” click to turn off' : 'Camera off â€” click to turn on'}
        aria-label={camState === 'on' ? 'Camera on' : 'Camera off'}
        aria-pressed={camState === 'on'}
      >
        {camState === 'on' ? <FiVideo className="w-4 h-4" /> : <FiVideoOff className="w-4 h-4" />}
      </button>

      {/* Screen share (desktop only â€” hidden on touch devices) */}
      {!isTouchDevice && (
        <button onClick={onToggleScreenShare} className={btnClass} title="Share screen">
          <FiMonitor className="w-4 h-4" />
        </button>
      )}

      {/* Raise hand */}
      <button
          onClick={onRaiseHand}
          className={`${btnClass} ${handRaised ? 'bg-secondary/20 text-secondary' : ''}`}
          title={handRaised ? 'Lower hand' : 'Raise hand'}
        >
          <LuHand className="w-4 h-4" />
      </button>

      {/* Low-data mode.

          This used to be reachable only by editing the URL (?lite=1) or by the
          browser's Save-Data header â€” which meant the people who most need it
          (metered data, weak laptop) were the least likely to find it. It sits
          in the call bar because that is where the cost is happening, and it
          states the CURRENT state rather than only the action, same convention
          as the mic and camera buttons.

          Takes effect on the next join: capture resolution, simulcast and the
          video gate are all decided when the room object is created, so the
          toggle persists the preference and tells the user to rejoin rather
          than pretending it applied instantly. */}
      {onToggleLiteMode && (
        <button
          onClick={onToggleLiteMode}
          className={`${btnClass} ${liteMode ? 'bg-secondary/20 text-secondary' : ''}`}
          title={
            liteMode
              ? 'Low-data mode ON â€” lower resolution, fewer streams'
              : 'Low-data mode OFF â€” click to use less data'
          }
          aria-label={liteMode ? 'Low-data mode on' : 'Low-data mode off'}
          aria-pressed={liteMode}
        >
          <FiWifi className="w-4 h-4" />
        </button>
      )}

      {/* Emoji quick reaction */}
      <div className="relative">
        <button
          onClick={() => setShowEmojiPicker((v) => !v)}
          className={`${btnClass} ${showEmojiPicker ? 'bg-primary/20 text-primary' : ''}`}
          title="React"
        >
          <FiSmile className="w-4 h-4" />
        </button>
        {showEmojiPicker && (
          <div className="absolute bottom-12 left-1/2 -translate-x-1/2 flex gap-1 p-2 bg-bg-elevated border border-border rounded-lg shadow-lg z-50">
            {QUICK_EMOJIS.map((emoji) => (
              <button
                key={emoji}
                onClick={() => {
                  onSendEmoji?.(emoji);
                  setShowEmojiPicker(false);
                }}
                className="w-9 h-9 flex items-center justify-center rounded-md hover:bg-border transition-colors cursor-pointer text-xl"
                title={emoji}
              >
                {emoji}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Host: record the call.
          Egress needs an S3-compatible destination (see
          server/src/livekit/recording.ts) â€” when the server has none the
          button is disabled with the reason in the tooltip rather than
          failing on click. The REC state renders for every participant so
          nobody is recorded unknowingly. */}
      {isHost && (
        <button
          onClick={onToggleRecording}
          disabled={!recordingAvailable && !recording}
          className={`${btnClass} ${
            recording
              ? 'bg-destructive/20 text-destructive'
              : ''
          } ${!recordingAvailable && !recording ? 'opacity-40 cursor-not-allowed' : ''}`}
          title={
            recording
              ? 'Stop recording'
              : recordingAvailable
                ? 'Record call'
                : recordingReason ??
                  'Recording unavailable â€” server has no storage destination configured'
          }
        >
          {/* Filled dot while live, ring otherwise */}
          <FiCircle className={`w-4 h-4 ${recording ? 'fill-current animate-pulse' : ''}`} />
          {/* Elapsed clock, server-timestamped so it survives a reconnect.
              Without a start time we show nothing rather than 0:00, which
              would read as "recording just started". */}
          {recording && <RecElapsed startedAt={recordingStartedAt} />}
        </button>
      )}

      <div className="w-px h-6 bg-border mx-1" />

      {/* Host: transcription toggle */}
      {isHost && (
        <TranscriptToggle
          isHost
          enabled={transcriptionEnabled}
          onToggle={async (enabled) => onToggleTranscription?.(enabled)}
        />
      )}

      <div className="w-px h-6 bg-border mx-1" />

      {/* Chat */}
      <button onClick={onToggleChat} className={`${btnClass} ${showChat ? 'bg-primary/20 text-primary' : ''}`} title="Chat">
        <FiMessageSquare className="w-4 h-4" />
      </button>

      {/* Participants */}
      <button onClick={onToggleParticipants} className={`${btnClass} ${showParticipants ? 'bg-primary/20 text-primary' : ''}`} title="Participants">
        <FiUsers className="w-4 h-4" />
      </button>

      <div className="w-px h-6 bg-border mx-1" />

      {/* Theme â€” a per-person display preference, so unlike the host-only
          controls above it is deliberately NOT host-gated: everyone in the
          call picks their own, and it is never sent to the server. */}
      <ThemeToggle />

      <div className="flex-1" />

      {/* Leave / End */}
      <button
        onClick={onLeave}
        className="flex items-center gap-1.5 px-4 py-2 rounded-full bg-destructive/20 text-destructive hover:bg-destructive/30 transition-colors duration-150 cursor-pointer active:scale-95 text-sm font-medium"
      >
        <FiLogOut className="w-4 h-4" />
        {isHost ? 'End' : 'Leave'}
      </button>
    </div>
  );
}
