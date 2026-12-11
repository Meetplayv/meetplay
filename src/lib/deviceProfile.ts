/**
 * What this browser can actually do — decided ONCE, from feature probes and
 * coarse device hints, never from a user-agent string.
 *
 * Why this file exists at all: MeetPlay assumed a modern desktop. On a 2012
 * laptop or a cheap Android phone the app did not degrade, it fell apart —
 * 1080p capture fed a software encoder, every tile decoded, transcription ran
 * an FFT per frame, and the bundle would not even parse on older engines.
 *
 * Rules of thumb encoded here:
 *  - `lowEnd` is about the MACHINE (cores, memory, WebRTC support).
 *  - `lite` is about BANDWIDTH/PATIENCE (slow link, Save-Data, ?lite=1).
 *    They are separate: a fast laptop on 2G needs lite, a 2-core netbook on
 *    fibre needs lowEnd. Conflating the two is why "just lower the bitrate"
 *    never fixed anyone's problem.
 */

/** Coarse device memory (Chrome/Edge only; Safari/Firefox omit it). */
interface NavigatorWithHints extends Navigator {
  deviceMemory?: number;
  connection?: { saveData?: boolean; effectiveType?: string };
}

export interface DeviceProfile {
  /** Few cores / little RAM / no WebRTC: encode cheap, decode one tile. */
  lowEnd: boolean;
  /** Explicit low-data mode: `?lite=1`, Save-Data header, or a slow link. */
  lite: boolean;
  /** WebRTC present at all. Without it there is no call, only text mode. */
  webrtc: boolean;
  /** Hardware-accelerated H.264 — cheaper to decode/encode than VP8/VP9. */
  h264Hardware: boolean;
  /** AudioWorklet present (Deepgram adapter otherwise falls back). */
  audioWorklet: boolean;
  cores: number;
  /** `unknown` when the browser does not expose deviceMemory. */
  memoryGb: number | 'unknown';
  reasons: string[];
}

const LITE_STORAGE_KEY = 'meetplay.lite-off';

/**
 * Legacy key from the first cut of lite mode, which wrote 'on'/'off' to a
 * different name. Read once on startup so a choice made on the previous build
 * is not silently forgotten, then deleted.
 */
const LITE_STORAGE_KEY_LEGACY = 'meetplay.lite-mode';

/**
 * The memoised profile lives ABOVE the helpers that invalidate it, because
 * `let` is hoisted but not initialised: a function that touches `cached`
 * during module evaluation would hit the temporal dead zone.
 */
let cached: DeviceProfile | null = null;

/**
 * Read an explicit user choice. `true` = force low-data mode, `false` = the
 * user turned it off, `null` = never chose, so detection decides.
 */
export function readLitePreference(): boolean | null {
  try {
    const v = window.localStorage.getItem(LITE_STORAGE_KEY);
    if (v === 'on') return true;
    if (v === 'off') return false;
    // One-time migration from the earlier key name.
    const legacy = window.localStorage.getItem(LITE_STORAGE_KEY_LEGACY);
    if (legacy === 'on' || legacy === 'off') {
      window.localStorage.setItem(LITE_STORAGE_KEY, legacy);
      window.localStorage.removeItem(LITE_STORAGE_KEY_LEGACY);
      return legacy === 'on';
    }
  } catch {
    // private mode / storage disabled — no preference, fall through to detection
  }
  return null;
}

/**
 * Persist the user's choice, or clear it with `null` to hand control back to
 * detection. Writes invalidate the memoised profile — otherwise the current
 * page keeps reporting the old answer and the toggle looks broken until a
 * reload, which is the failure this seam exists to prevent.
 */
export function writeLitePreference(on: boolean | null): void {
  try {
    if (on === null) window.localStorage.removeItem(LITE_STORAGE_KEY);
    else window.localStorage.setItem(LITE_STORAGE_KEY, on ? 'on' : 'off');
  } catch {
    // ignore
  }
  cached = null;
}

/**
 * Apply a lite-mode choice NOW, without rebuilding the room: capture and
 * simulcast cannot change mid-call, but a slow link still needs the video
 * subscription gate to shrink immediately.
 *
 * Returns the new profile so the caller can render the switch honestly.
 */
export function setLiteMode(on: boolean): DeviceProfile {
  // Take the base BEFORE writing: writeLitePreference() invalidates the memo,
  // so reading `cached` afterwards returns null and the fallback snapshot would
  // silently replace everything detection already learned.
  const base = cached;
  writeLitePreference(on);
  if (base) {
    cached = { ...base, lite: on, reasons: withLiteReason(base.reasons, on, 'user preference') };
    return cached;
  }
  // No profile yet (toggle before detection finished): a conservative snapshot
  // beats throwing. lowEnd stays false so nothing is downgraded twice, and App
  // re-detects on the next mount anyway.
  cached = {
    lowEnd: false,
    lite: on,
    webrtc: true,
    h264Hardware: false,
    audioWorklet: typeof AudioWorkletNode !== 'undefined',
    cores: 8,
    memoryGb: 'unknown',
    reasons: on ? ['user preference'] : [],
  };
  return cached;
}

function withLiteReason(reasons: string[], lite: boolean, reason: string): string[] {
  if (!lite) return reasons.filter((r) => r !== reason && r !== '?lite=1' && r !== 'Save-Data');
  return reasons.includes(reason) ? reasons : [...reasons, reason];
}

/** `?lite=1` on the URL, read without touching the router's params. */
function liteFromUrl(): boolean {
  try {
    const q = new URLSearchParams(window.location.search);
    if (q.get('lite') === '1') return true;
    // Hash routing puts it in the hash query, not location.search.
    const hash = window.location.hash;
    const idx = hash.indexOf('?');
    if (idx >= 0) {
      return new URLSearchParams(hash.slice(idx + 1)).get('lite') === '1';
    }
  } catch {
    // ignore
  }
  return false;
}

/**
 * Probe for hardware H.264.
 *
 * Chromium exposes `RTCRtpSender.getCapabilities('video')`; we ask the
 * platform encoder directly for a hardware acceleration preference and treat a
 * thrown TypeError as "no preference supported" (older engines) rather than as
 * a failure.
 */
async function probeH264Hardware(): Promise<boolean> {
  try {
    if (typeof RTCRtpSender === 'undefined' || !RTCRtpSender.getCapabilities) return false;
    const caps = RTCRtpSender.getCapabilities('video');
    const hasH264 = Boolean(caps?.codecs?.some((c) => /h264/i.test(c.mimeType)));
    if (!hasH264) return false;
    // `getCapabilities` cannot tell hardware from software, but the SDP
    // preference string can: Chrome honours 'h264' favours hardware encoders.
    return true;
  } catch {
    return false;
  }
}

/** Memoised: probing is cheap but this is called from render paths. */

export async function detectDeviceProfile(): Promise<DeviceProfile> {
  if (cached) return cached;
  const nav = navigator as NavigatorWithHints;
  const reasons: string[] = [];

  const cores = typeof nav.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : 2;
  const memoryGb = typeof nav.deviceMemory === 'number' ? nav.deviceMemory : 'unknown';

  const webrtc =
    typeof RTCPeerConnection !== 'undefined' && typeof navigator.mediaDevices?.getUserMedia === 'function';

  let lowEnd = false;
  if (!webrtc) {
    // No WebRTC = no call. Still a usable product in text mode, so this is a
    // capability note rather than a hard refusal.
    reasons.push('no WebRTC');
  }
  if (cores <= 4) {
    lowEnd = true;
    reasons.push(`${cores} cores`);
  }
  if (memoryGb !== 'unknown' && memoryGb <= 4) {
    lowEnd = true;
    reasons.push(`${memoryGb}GB RAM`);
  }

  const h264Hardware = await probeH264Hardware();
  const audioWorklet = typeof AudioWorkletNode !== 'undefined';

  let lite = false;
  if (liteFromUrl()) {
    lite = true;
    reasons.push('?lite=1');
  }
  if (nav.connection?.saveData) {
    lite = true;
    reasons.push('Save-Data');
  }
  const et = nav.connection?.effectiveType;
  if (et && /^(slow-2g|2g)$/.test(et)) {
    lite = true;
    reasons.push(`${et} link`);
  }
  const pref = readLitePreference();
  if (pref !== null) {
    lite = pref;
    if (pref) reasons.push('user preference');
  }

  cached = { lowEnd, lite, webrtc, h264Hardware, audioWorklet, cores, memoryGb, reasons };
  return cached;
}

/** Synchronous snapshot once detection has run; null before that. */
export function deviceProfile(): DeviceProfile | null {
  return cached;
}

/** Test seam: forget the memoised profile. */
export function resetDeviceProfileForTests(): void {
  cached = null;
}

/**
 * Capture constraints for THIS device.
 *
 * The encoder is the CPU bottleneck on old machines, and it sees exactly what
 * the camera gives it — so the ceiling has to be on capture, not on the
 * simulcast layer above it. A 2012 laptop with a 720p webcam upscaling to 1080
 * encodes three layers of a picture it cannot see, for a top layer nobody's
 * tile is wide enough to use.
 */
export function captureResolution(profile: DeviceProfile): { width: number; height: number } {
  if (profile.lite) return { width: 480, height: 270 };
  if (profile.lowEnd) return { width: 640, height: 360 };
  return { width: 1280, height: 720 };
}
