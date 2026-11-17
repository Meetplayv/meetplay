/**
 * NaijaVox correction client -- talks to the deployed Modal endpoint.
 *
 * Division of responsibility (locked):
 *   Deepgram  -> speaker attribution + crisp English
 *   NaijaVox  -> TEXT CORRECTION ONLY, on spans Deepgram already attributed
 *
 * So this client never touches speaker identity. It receives audio bytes and
 * the text Deepgram produced for the same span, and returns a verdict.
 *
 * Why audio is buffered here rather than reused from upstream: Deepgram's
 * final-result boundary is not the same as an 8 s window. We do not know the
 * exact audio span a given final covers, so we keep a rolling PCM buffer and
 * cut the window that the final most likely refers to. Approximate by design;
 * it is the only option that does not require re-decoding audio.
 *
 * Failure policy: every path returns null. A correction that cannot be made
 * must be SILENT -- the Deepgram line already on screen is correct enough.
 */

import type { RaceWindowResult } from '../intelligence/transcriptMerge.js';

const ENDPOINT = process.env.NAIJAVOX_ENDPOINT?.trim() || '';
const ENABLED = process.env.NAIJAVOX_ENABLED !== '0' && ENDPOINT.length > 0;
const TIMEOUT_MS = Number(process.env.NAIJAVOX_TIMEOUT_MS ?? 4000);
const WINDOW_SEC = Number(process.env.NAIJAVOX_WINDOW_SEC ?? 8);
const MIN_AUDIO_SEC = 1.0;
const MAX_AUDIO_SEC = 30.0;
const SAMPLE_RATE = 16000;
const BYTES_PER_SEC = SAMPLE_RATE * 2; // PCM16 mono

function log(kind: 'info' | 'warn', msg: string): void {
  const label = `[naijavox:${kind}]`;
  if (kind === 'warn') console.warn(label, msg);
  else console.log(label, msg);
}

/** Rolling PCM buffer per STT connection. Bounded so a long call cannot grow. */
export class AudioRing {
  private chunks: Buffer[] = [];
  private total = 0;
  private readonly cap: number;

  constructor(seconds = MAX_AUDIO_SEC) {
    this.cap = seconds * BYTES_PER_SEC;
  }

  push(buf: Buffer): void {
    this.chunks.push(buf);
    this.total += buf.byteLength;
    while (this.total > this.cap && this.chunks.length > 1) {
      const dropped = this.chunks.shift() as Buffer;
      this.total -= dropped.byteLength;
    }
  }

  /** Last `seconds` of audio, or fewer if the call is younger than that. */
  take(seconds: number): { audio: Buffer; seconds: number } {
    const want = Math.min(seconds * BYTES_PER_SEC, this.total);
    if (want <= 0) return { audio: Buffer.alloc(0), seconds: 0 };
    // Walk backwards until we have enough.
    let need = want;
    const picked: Buffer[] = [];
    for (let i = this.chunks.length - 1; i >= 0 && need > 0; i--) {
      const c = this.chunks[i];
      if (c.byteLength <= need) {
        picked.unshift(c);
        need -= c.byteLength;
      } else {
        picked.unshift(c.subarray(c.byteLength - need));
        need = 0;
      }
    }
    const audio = Buffer.concat(picked);
    return { audio, seconds: audio.byteLength / BYTES_PER_SEC };
  }
}

export interface CorrectionRequest {
  audio: Buffer;
  deepgramText: string;
}

/**
 * Ask NaijaVox whether it has a better reading of this span.
 *
 * Returns null whenever a correction cannot or should not be made -- disabled,
 * too little audio, network failure, timeout, short text. Callers must treat
 * null as "leave Deepgram's line alone" and emit nothing.
 */
export async function requestCorrection(
  req: CorrectionRequest,
): Promise<RaceWindowResult | null> {
  if (!ENABLED) return null;
  if (!req.deepgramText.trim()) return null;

  const seconds = req.audio.byteLength / BYTES_PER_SEC;
  if (seconds < MIN_AUDIO_SEC) return null;

  const body = JSON.stringify({
    audio_b64: req.audio.toString('base64'),
    deepgram_text: req.deepgramText,
  });

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  const t0 = Date.now();
  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      signal: ctrl.signal,
    });
    if (!res.ok) {
      log('warn', `HTTP ${res.status} from endpoint (${Date.now() - t0}ms)`);
      return null;
    }
    const json = (await res.json()) as RaceWindowResult & { error?: string };
    if (json.error) {
      log('warn', `endpoint refused: ${json.error}`);
      return null;
    }
    return json;
  } catch (e) {
    const err = e as Error;
    // AbortError here is a TIMEOUT -- expected occasionally, not alarming.
    log('warn', `correction skipped (${err.name}: ${err.message})`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export const naijavox = {
  get enabled(): boolean {
    return ENABLED;
  },
  get endpoint(): string {
    return ENDPOINT ? `${ENDPOINT.slice(0, 34)}...` : '(unset)';
  },
  get windowSec(): number {
    return WINDOW_SEC;
  },
  /** True when the span is worth sending at all. */
  worthAsking(text: string): boolean {
    // A handful of words carries too little evidence for either signal.
    return text.trim().split(/\s+/).length >= 3;
  },
};
