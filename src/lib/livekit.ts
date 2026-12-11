import {
  Room,
  RoomEvent,
  Track,
  VideoPresets,
  supportsVP9,
  type RemoteParticipant,
  type RoomConnectOptions,
} from 'livekit-client';
import { captureResolution, deviceProfile } from './deviceProfile';

export interface LiveKitConnection {
  room: Room;
  error?: string;
}

export interface LiveKitRetryOptions {
  /** Total connect attempts including the first (default 4). */
  maxAttempts?: number;
  /** Base backoff in ms between attempts (default 1500, doubles each time). */
  baseDelayMs?: number;
  /** Max delay cap in ms (default 10000). */
  maxDelayMs?: number;
  /** Called after each failed attempt (attempt index, delay before next). */
  onRetry?: (attempt: number, nextDelayMs: number, error: string) => void;
}

// LiveKit SDK's default connect timeout is 15s; we lower it so the UI
// recovers faster when the media server isn't reachable. Retries are handled
// explicitly by connectToLiveKitWithRetry below.
const CONNECT_TIMEOUT_MS = 8_000;

const CONNECT_OPTIONS: RoomConnectOptions = {
  maxRetries: 0,
  websocketTimeout: CONNECT_TIMEOUT_MS,
  peerConnectionTimeout: CONNECT_TIMEOUT_MS,
};

/**
 * Video quality profile.
 *
 * Previous setup: default codec (VP8) + 720p capture + stock bitrates —
 * noticeably soft/blurry, especially in low light or when tiles are large.
 *
 * New profile:
 *  - Capture at 1080p (top simulcast/SVC layer).
 *  - VP9 codec: roughly 50% better quality-per-bit than VP8 (SVC spatial
 *    layers, dynacast still pauses unneeded layers).
 *  - VP8 as backup codec so older browsers can still subscribe.
 *  - maintain-resolution: when bandwidth dips, keep detail and drop frames
 *    instead of smearing the picture (camera default is maintain-framerate).
 */
const VIDEO_CAPTURE_RESOLUTION = { width: 1280, height: 720 };

/**
 * Audio capture constraints, forced explicitly.
 *
 * The SDK defaults to `voiceIsolation: true`; on Windows/Chrome that newer
 * constraint takes over from classic echo cancellation and has been reported
 * to leave a live acoustic loop (your own voice played back, escalating into
 * a feedback howl) — exactly the bug we saw. We force classic AEC + noise
 * suppression + auto-gain and turn voice isolation OFF so the browser always
 * runs the well-tested echo canceller.
 */
const AUDIO_CAPTURE_OPTIONS = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  voiceIsolation: false,
} as const;

/**
 * Pick the best codec this browser can actually publish.
 *
 * VP9 -> VP8. AV1 is deliberately NOT preferred for camera publishing any more.
 *
 * Why: the ?debug=video readout showed the local camera reporting
 * encoderImplementation 'libaom' (software AV1) together with
 * qualityLimitationReason: 'bandwidth' at 0 kbps. Software AV1 cannot keep up
 * on a CPU without hardware AV1 support, so the encoder itself becomes the
 * bottleneck and starves the uplink -- which then collapses the peer's inbound
 * layer too. VP9 has far broader hardware support and the SDK's SVC path works
 * well with it, so it is the safer default.
 *
 * supportsVP9 already excludes Safari/Firefox cases where SVC publishing is
 * broken.
 */
/**
 * Pick the best codec this browser can actually publish.
 *
 * VP9 -> H.264 -> VP8.
 *
 * VP9 stays the default where it works: SVC spatial layers give better
 * quality-per-bit, and `supportsVP9` already excludes the engines where SVC
 * publishing is broken.
 *
 * H.264 is the important addition for OLD HARDWARE. An Intel laptop from 2012
 * typically has a hardware H.264 encoder and only SOFTWARE VP8/VP9 — so on
 * exactly the machines this work targets, VP8 is the CPU killer while H.264 is
 * nearly free. H.264 has no SVC and a poorer simulcast ladder, which is fine:
 * on those devices we already publish a single h360 layer.
 *
 * VP8 remains the last-resort fallback.
 */
function pickVideoCodec(): 'vp9' | 'h264' | 'vp8' {
  const profile = deviceProfile();
  const weak = Boolean(profile && (profile.lowEnd || profile.lite));

  // On weak devices prefer hardware H.264 over software VP9 outright: the
  // encoder, not the bitrate, is what they cannot afford.
  if (weak && profile?.h264Hardware) return 'h264';
  if (supportsVP9()) return 'vp9';
  if (profile?.h264Hardware) return 'h264';
  return 'vp8';
}

function createRoom(): Room {
  const profile = deviceProfile();
  const smallDevice = Boolean(profile && (profile.lowEnd || profile.lite));
  return new Room({
    adaptiveStream: true,
    dynacast: true,
    videoCaptureDefaults: {
      // The encoder sees exactly what the camera hands it, so the ceiling has
      // to live here: a weak box capturing 1080p encodes three layers of a
      // picture its own tile never displays.
      resolution: profile ? captureResolution(profile) : VIDEO_CAPTURE_RESOLUTION,
    },
    audioCaptureDefaults: AUDIO_CAPTURE_OPTIONS,
    publishDefaults: {
      videoCodec: pickVideoCodec(),
      backupCodec: { codec: 'vp8' },
      // Simulcast ladder: 3 layers, not 4.
      //
      // Every layer is a separate encode of the same camera and they all share
      // one uplink. Four layers (h180+h360+h720+h1080) ask for roughly 5-7 Mbps
      // of upstream even when nobody is watching the top one. On a congested
      // link that saturates the pipe, the bandwidth estimator collapses and both
      // directions degrade together -- which is what the ?debug=video readout
      // showed: own camera pinned at 0 kbps with qualityLimitationReason
      // 'bandwidth', while the incoming tile fell from 1080p/2620 kbps to
      // 270x480/27 kbps (the h180 rung) inside a minute.
      //
      // Top layer is 720p: 1920x1080@30fps at the stock ~3 Mbps is starved
      // (clean 1080p wants 4.5-6 Mbps), so the common case becomes a sharp 720p
      // rather than a shredded 1080p. A grid tile is not 1080p wide.
      // Simulcast is three encodes of the same camera sharing one CPU. On a
      // 2-core machine that alone decides whether the fan ever stops, so weak
      // devices publish a single layer and let 'balanced' adapt it.
      videoSimulcastLayers: smallDevice
        ? [VideoPresets.h360]
        : [VideoPresets.h180, VideoPresets.h360, VideoPresets.h720],
      // Default encoding when simulcast isn't negotiated: 720p (360p when weak).
      videoEncoding: (smallDevice ? VideoPresets.h360 : VideoPresets.h720).encoding,
      // 'balanced' instead of 'maintain-resolution': on a bandwidth dip, step
      // down to a clean lower layer rather than holding full resolution and
      // shredding detail into visible blocks at full pixel count.
      degradationPreference: 'balanced',
      // Screen share: default is 1080p @ 3 Mbps; bump to 4 Mbps so text and
      // slides stay crisp when presenting.
      screenShareEncoding: smallDevice
        ? { maxBitrate: 1_200_000, maxFramerate: 15 }
        : { maxBitrate: 4_000_000, maxFramerate: 30 },
    },
  });
}

const KNOWN_CONNECT_ERRORS: Array<{ pattern: string; friendly: string; retryable: boolean }> = [
  {
    pattern: 'Abort handler called',
    friendly: 'Connection to the media server timed out.',
    retryable: true,
  },
  {
    pattern: 'Failed to fetch',
    friendly: 'The media server is not running or unreachable.',
    retryable: true,
  },
  {
    pattern: 'ECONNREFUSED',
    friendly: 'The media server is not running or unreachable.',
    retryable: true,
  },
  {
    pattern: 'server was not reachable',
    friendly: 'The media server is not running or unreachable.',
    retryable: true,
  },
  {
    pattern: 'could not establish pc connection',
    friendly: 'Unable to establish a peer connection. Check your network and firewall.',
    retryable: true,
  },
  {
    pattern: 'network error',
    friendly: 'Network error while connecting to the media server.',
    retryable: true,
  },
  {
    pattern: 'Invalid token',
    friendly: 'The media server rejected the join token.',
    retryable: false,
  },
  {
    pattern: 'permission denied',
    friendly: 'The media server denied access to this room.',
    retryable: false,
  },
  {
    pattern: 'room not found',
    friendly: 'The meeting room does not exist on the media server.',
    retryable: false,
  },
  {
    pattern: 'not authorized',
    friendly: 'You are not authorized to join this room.',
    retryable: false,
  },
];

/**
 * Normalise a raw LiveKit SDK error into a human-friendly string.
 * Falls back to the original message if no known pattern matches.
 */
function normaliseError(msg: string): string {
  for (const { pattern, friendly } of KNOWN_CONNECT_ERRORS) {
    if (msg.includes(pattern)) return friendly;
  }
  return msg || 'Failed to connect to the media server';
}

/**
 * Whether an error is worth retrying. Network/timeout/unreachable errors are
 * transient — auth/permission errors are permanent and must surface immediately.
 */
function isRetryableError(msg: string): boolean {
  const hit = KNOWN_CONNECT_ERRORS.find(({ pattern }) => msg.includes(pattern));
  if (hit) return hit.retryable;
  // Unknown errors: default to retryable (transient network issues are the
  // common case; the attempt cap bounds the damage).
  return true;
}

/**
 * Selective audio above this many publishers.
 *
 * Below the gate everyone is subscribed to everyone: a normal call, and the
 * only way to hear cross-talk the way a room does.
 *
 * Above it the room is a lecture. A 50-way call means every client decodes 50
 * Opus streams, which is what made audio "scratchy" (dropped frames) and
 * "layered" (50 voices arriving on 50 different RTTs at once). Past the gate we
 * drop to just the people who are actually speaking: anyone unmuted. Clients
 * then decode a handful of streams instead of fifty.
 */
export const AUDIO_SUBSCRIPTION_GATE = 15;

/**
 * Subscribe/unsubscribe remote audio according to room size.
 *
 * Idempotent and cheap to call on every roster change. Never touches the
 * local participant's own publications.
 *
 * Small room  → subscribe to every microphone (normal meeting).
 * Large room  → subscribe only to mics that are MUTED as well as unmuted, so
 *               the host's "allow mic" is what decides whether a voice is
 *               heard. Subscribing to every unmuted track in a 50-person room
 *               both melts the mixer and made a granted mic pointless: the
 *               host could unmute someone and they would still be buried.
 *
 * `allowedMic` is the set of LiveKit identities the host has granted a mic to
 * in this room. Absent (undefined) means "no grant system in play" — then the
 * old rule applies, so a quiet room is not broken by a missing prop.
 *
 * Returns true when the room is above the gate, so callers can report it.
 */
export function applyAudioSubscriptionPolicy(
  room: Room,
  allowedMic?: ReadonlySet<string>,
): boolean {
  const remote = [...room.remoteParticipants.values()];
  const large = remote.length + 1 > AUDIO_SUBSCRIPTION_GATE;

  for (const participant of remote) {
    // In a large room a mic is heard only when it is unmuted AND the host has
    // granted it. Below the gate every mic stays subscribed (normal meeting).
    const granted = allowedMic ? allowedMic.has(participant.identity) : true;
    for (const pub of participant.audioTrackPublications.values()) {
      const shouldSubscribe = large ? !pub.isMuted && granted : true;
      if (pub.isSubscribed !== shouldSubscribe) {
        pub.setSubscribed(shouldSubscribe);
      }
    }
  }
  return large;
}

/**
 * Resolve the LiveKit server URL that the browser can actually reach.
 *
 * Resolution path:
 *  1. `VITE_LIVEKIT_URL` env var (explicit client-side override, baked at build time).
 *  2. Server-provided URL — but only if it is NOT the default localhost fallback,
 *     because `ws://localhost:7880` refers to the user's own machine when running
 *     in a preview/proxy environment, not the sandbox where LiveKit actually lives.
 *  3. Derive from the page origin so the connection goes through the same host
 *     (Vite dev proxy / platform reverse proxy), matching how the API and WebSocket
 *     already work (see vite.config.ts `/rtc` proxy).
 */
function resolveLiveKitUrl(url?: string): string {
  const envUrl = import.meta.env.VITE_LIVEKIT_URL as string | undefined;
  if (envUrl) return envUrl;

  if (url && url !== 'ws://localhost:7880') return url;

  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}`;
}

/**
 * Quick health probe to check whether LiveKit is reachable through the proxy
 * BEFORE attempting a WebSocket connection (which takes 8 s to time out).
 * Returns `true` if the server responded (any HTTP status), `false` if the
 * request itself failed (network error / unreachable).
 *
 * The token is passed as a query param (same as the SDK's own validate call)
 * — LiveKit Cloud returns 401 "missing header" when no token is sent, which
 * would spam the console on every connect even though the check itself
 * succeeds (any status < 500 means the media server is reachable).
 */
async function probeLiveKit(url: string, token?: string): Promise<boolean> {
  try {
    const httpUrl = url
      .replace(/^wss:/, 'https:')
      .replace(/^ws:/, 'http:');
    const validateUrl = token
      ? `${httpUrl}/rtc/validate?access_token=${encodeURIComponent(token)}`
      : `${httpUrl}/rtc/validate`;
    const ctrl = new AbortController();
    const id = setTimeout(() => ctrl.abort(), 2_000);
    const res = await fetch(validateUrl, {
      method: 'GET',
      signal: ctrl.signal,
    });
    clearTimeout(id);
    // A response below 500 means LiveKit responded directly (even a 404
    // confirms it is reachable).  A 5xx (e.g. 502) means the Vite proxy
    // could not reach the upstream target, so LiveKit is not running.
    return res.status < 500;
  } catch {
    return false;
  }
}

export async function connectToLiveKit(
  _roomName: string,
  _identity: string,
  _participantName: string,
  token: string,
  url?: string,
  opts: { publishMedia?: boolean } = {}
): Promise<LiveKitConnection> {
  // Default to the lecture-safe minimum: nobody goes on air until they say so.
  const publishMedia = opts.publishMedia ?? false;
  const livekitUrl = resolveLiveKitUrl(url);

  // Quick probe: if LiveKit isn't reachable through the proxy, fail fast
  // instead of waiting for the SDK's WebSocket timeout (8 s).
  const reachable = await probeLiveKit(livekitUrl, token);
  if (!reachable) {
    const room = createRoom();
    return {
      room,
      error: 'The media server is not running or unreachable.',
    };
  }

  const room = createRoom();

  try {
    // identity and name are embedded in the LiveKit JWT by the server.
    // Timeout/retry options are passed per-connect (RoomConnectOptions).
    await room.connect(livekitUrl, token, CONNECT_OPTIONS);

    // JOIN MUTED, CAMERA OFF — deliberately the opposite of a casual call.
    //
    // We join with no published mic or camera track at all. Two reasons:
    //   1. Audio load. A 40-person lecture where everyone is live means every
    //      client decodes 40 Opus streams; that is what made audio scratchy.
    //      Unpublished tracks are not sent, so the room stays quiet and cheap.
    //   2. Privacy and accidental noise. Nobody is audible or visible before
    //      they choose to be — a mic that is merely muted still publishes.
    //
    // Publishing happens later, on the explicit toggle:
    //   (a) ControlBar unmute/camera buttons for a single participant
    //   (b) 'mute-all' / 'camera-all' from the host
    //
    // `publishMedia: true` exists for the host if a future flow needs to join
    // live (e.g. resuming a broadcast); nothing passes it today.
    if (publishMedia) {
      try {
        await room.localParticipant.setMicrophoneEnabled(true, AUDIO_CAPTURE_OPTIONS);
      } catch (e) {
        console.warn('[livekit] mic auto-enable failed:', (e as Error)?.message ?? e);
      }
      try {
        await room.localParticipant.setCameraEnabled(true);
      } catch (e) {
        console.warn('[livekit] camera auto-enable failed:', (e as Error)?.message ?? e);
      }
    }

    // Unlock audio playback (browser autoplay policy). Called right after
    // connect, which happens from a user gesture (Join click), so it's
    // allowed; this guarantees remote audio actually plays.
    try {
      await room.startAudio();
    } catch (e) {
      console.warn('[livekit] startAudio:', (e as Error)?.message ?? e);
    }

    return { room };
  } catch (e: any) {
    const msg = e?.message ?? '';
    return {
      room,
      error: normaliseError(msg),
    };
  }
}

/**
 * Attempt to connect to LiveKit with retries and exponential backoff.
 *
 * Survives transient network blips: if the probe fails or the WebSocket
 * times out because the connection dipped, we back off and try again instead
 * of surfacing "audio and video unavailable" immediately.
 *
 * Permanent errors (invalid token, permissions, room not found) surface
 * immediately without retrying.
 */
export async function connectToLiveKitWithRetry(
  roomName: string,
  identity: string,
  participantName: string,
  token: string,
  url?: string,
  opts: LiveKitRetryOptions & { publishMedia?: boolean } = {}
): Promise<LiveKitConnection> {
  const maxAttempts = opts.maxAttempts ?? 4;
  const baseDelayMs = opts.baseDelayMs ?? 1_500;
  const maxDelayMs = opts.maxDelayMs ?? 10_000;

  let last: LiveKitConnection | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    last = await connectToLiveKit(roomName, identity, participantName, token, url, {
      publishMedia: opts.publishMedia,
    });
    if (!last.error) return last;

    // Permanent error — do not burn retries on auth failures.
    if (!isRetryableError(last.error)) return last;

    if (attempt < maxAttempts) {
      const delay = Math.min(baseDelayMs * 2 ** (attempt - 1), maxDelayMs);
      opts.onRetry?.(attempt, delay, last.error);
      await new Promise((r) => setTimeout(r, delay));
    }
  }

  // All attempts exhausted — return the last failure; the caller decides
  // whether to surface it (MeetingRoom banner) or keep retrying in the
  // background via reconnectLiveKit.
  return last ?? { room: new Room(), error: 'Failed to connect to the media server' };
}

/**
 * Background reconnect with capped retries — used after an unexpected
 * disconnect (network drop) to bring the room back without user action.
 *
 * Returns the reconnected room, or null once retries are exhausted.
 * `shouldStop` lets the caller abort (e.g. the user left the meeting).
 */
export async function reconnectLiveKit(
  roomName: string,
  identity: string,
  participantName: string,
  token: string,
  url: string,
  opts: LiveKitRetryOptions & { shouldStop?: () => boolean; publishMedia?: boolean } = {}
): Promise<LiveKitConnection | null> {
  const maxAttempts = opts.maxAttempts ?? 5;
  const baseDelayMs = opts.baseDelayMs ?? 2_000;
  const maxDelayMs = opts.maxDelayMs ?? 15_000;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (opts.shouldStop?.()) return null;

    const result = await connectToLiveKit(roomName, identity, participantName, token, url, {
      publishMedia: opts.publishMedia,
    });
    if (!result.error) return result;
    if (!isRetryableError(result.error)) return null;

    if (attempt < maxAttempts) {
      const delay = Math.min(baseDelayMs * 2 ** (attempt - 1), maxDelayMs);
      opts.onRetry?.(attempt, delay, result.error);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  return null;
}

/**
 * Selective VIDEO above this many remote cameras.
 *
 * Audio had a gate; video never did. Every tile decoded its own stream, so a
 * 30-person grid meant 30 decoders running at once — on integrated graphics
 * that is a slideshow, and on a 2-core laptop it is the whole CPU. Above this
 * many cameras a client only keeps the ones it can actually see: whoever is
 * speaking (and the local self-view), plus anything explicitly subscribed.
 */
export const VIDEO_SUBSCRIPTION_GATE = 9;

/**
 * Subscribe/unsubscribe remote camera video according to room size.
 *
 * Same shape as applyAudioSubscriptionPolicy: idempotent, cheap to call on
 * every roster/track change, never touches the local participant.
 *
 * Small room   → subscribe to every camera (a normal call).
 * Large room   → subscribe only to `keep` (the active speaker and pinned
 *                tile). Everything else is unsubscribed, so the decoder stops
 *                running for people nobody is looking at.
 *
 * `keep` is a set of LiveKit identities. Absent (undefined) means "no opinion"
 * — the old behaviour, so a caller that knows nothing about speakers cannot
 * accidentally black out the grid.
 *
 * On a lowEnd/lite device the gate drops to 4, since even 9 decoders is more
 * than such a machine can sustain.
 *
 * Returns the number of remote cameras left subscribed (for the readout).
 */
export function applyVideoSubscriptionPolicy(
  room: Room,
  keep?: ReadonlySet<string>,
): number {
  const profile = deviceProfile();
  const gate =
    profile && (profile.lowEnd || profile.lite) ? 4 : VIDEO_SUBSCRIPTION_GATE;
  const remote = [...room.remoteParticipants.values()];
  const large = remote.length > gate;

  let subscribed = 0;
  for (const participant of remote) {
    for (const pub of participant.videoTrackPublications.values()) {
      // Camera only: screen share is a deliberate act, and blacking out a
      // presenter's slides would be a worse failure than the decoder cost.
      if (pub.source !== Track.Source.Camera) continue;
      const shouldSubscribe = large ? (keep ? keep.has(participant.identity) : true) : true;
      if (pub.isSubscribed !== shouldSubscribe) {
        pub.setSubscribed(shouldSubscribe);
      }
      if (shouldSubscribe) subscribed++;
    }
  }
  return subscribed;
}

export function disconnect(room: Room): void {
  room.disconnect();
}

export function onParticipantConnected(
  room: Room,
  handler: (participant: RemoteParticipant) => void
): () => void {
  room.on(RoomEvent.ParticipantConnected, handler);
  return () => room.off(RoomEvent.ParticipantConnected, handler);
}

export function onParticipantDisconnected(
  room: Room,
  handler: (participant: RemoteParticipant) => void
): () => void {
  room.on(RoomEvent.ParticipantDisconnected, handler);
  return () => room.off(RoomEvent.ParticipantDisconnected, handler);
}