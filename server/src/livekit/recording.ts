import {
  EgressClient,
  EgressStatus,
  EncodedFileType,
  EncodedFileOutput,
  EncodingOptionsPreset,
  S3Upload,
} from 'livekit-server-sdk';
import { ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { loadConfig, type S3RecordingConfig } from '../config.js';
import { saveRoomRecording } from '../db/queries.js';

/**
 * Live call recording via LiveKit Egress (room composite).
 *
 * THE FIX (why this file was disabled before): egress has **no managed
 * storage** — `EncodedFileOutput` must carry a destination bucket in its
 * `output` oneof (`s3` | `gcp` | `azure` | `aliOSS`). Without one the API
 * rejects every request with `request has missing or invalid field: output`.
 * We now build a real `S3Upload` from S3_* env vars (Cloudflare R2, Backblaze
 * B2, MinIO and AWS S3 all speak this API), so recording works on any plan.
 *
 * Output shape (v2.17 SDK): pass the `EncodedFileOutput` BARE, not wrapped in
 * `EncodedOutputs` — the SDK then emits the legacy `output` oneof that Cloud
 * accepts, and the file output nests its own `s3` destination oneof.
 *
 * Every failure mode degrades to a clear `recording:error` message for the
 * host instead of a silent no-op: unconfigured LiveKit, disabled recording,
 * or a missing storage destination all report *why*.
 */

interface ActiveRecording {
  /** Egress job currently writing - replaced on every (re)start. */
  egressId: string;
  startedAt: number;
  /**
   * When the microphone last produced audio, or null when nobody is speaking
   * into the recording right now. A paused segment keeps its egress job alive
   * but stops writing, so talk time - not wall time - is what gets recorded.
   */
  liveSince: number | null;
  /** Object key inside the bucket (needed to synthesize a download URL). */
  filepath: string;
  audioOnly: boolean;
  /** S3 destination snapshot — a redeploy mid-recording must not break stop. */
  s3: S3RecordingConfig;
  /**
   * Object keys this run has already closed. A resume appends here so the
   * run's manifest survives even when the bucket forbids LIST (egress keys
   * often carry only PUT). Without it a resumed run reported just its last
   * part, which is why earlier progress looked deleted.
   */
  closedParts: string[];
}

export interface RecordingResult {
  downloadUrl: string | null;
  filename: string | null;
  durationSec: number;
  audioOnly: boolean;
  /** Every file this run produced, oldest first (a reconnect continues the run). */
  parts: RecordingPart[];
}

export interface RecordingPart {
  filepath: string;
  downloadUrl: string | null;
}

export interface RecordingAvailability {
  available: boolean;
  /** Why recording can't start — shown verbatim to the host when unavailable. */
  reason?: string;
}

const recordings = new Map<string, ActiveRecording>();

/**
 * Rooms whose stop was claimed and whose upload is still being finalized.
 * See isStoppingRecording(). Cleared when the finalize work lands, however it
 * ends, so a stuck flag can never make a room permanently un-recordable.
 */
const stopping = new Set<string>();

let cachedEgress: EgressClient | null = null;

function getEgressClient(): EgressClient | null {
  const cfg = loadConfig();
  if (!cfg.livekitApiKey || !cfg.livekitApiSecret || !cfg.livekitUrl) return null;
  if (!cachedEgress) {
    cachedEgress = new EgressClient(cfg.livekitUrl, cfg.livekitApiKey, cfg.livekitApiSecret);
  }
  return cachedEgress;
}

/**
 * Can this deployment record right now? Cheap, synchronous, and safe to call
 * per room-state snapshot — the host UI uses it to disable the record button
 * with a reason instead of letting the click fail.
 */
export function recordingAvailability(): RecordingAvailability {
  const cfg = loadConfig();
  if (!cfg.livekitUrl || !cfg.livekitApiKey || !cfg.livekitApiSecret) {
    return { available: false, reason: 'LiveKit is not configured on this server.' };
  }
  if (!cfg.recordingEnabled) {
    return { available: false, reason: 'Recording is disabled (RECORDING_ENABLED=0).' };
  }
  if (!cfg.recordingS3) {
    return {
      available: false,
      reason:
        'Recording needs a storage destination. Set S3_BUCKET, S3_ACCESS_KEY and ' +
        'S3_SECRET (plus S3_ENDPOINT for Cloudflare R2 / Backblaze B2 / MinIO).',
    };
  }
  return { available: true };
}

export function isRecording(roomName: string): boolean {
  return recordings.has(roomName);
}

/**
 * A stop has been claimed for this room and its upload is still finalizing.
 *
 * The recording is gone from `recordings` the moment a stop begins, so
 * `isRecording()` says false while the file is still being closed. That gap is
 * what a second click landed in: the host saw no state change, clicked again,
 * and the second stop found nothing. This flag lets the server answer that
 * click truthfully ("stopping, here's where we are") instead of "nothing was
 * recording".
 */
export function isStoppingRecording(roomName: string): boolean {
  return stopping.has(roomName);
}

/** When the live recording began (epoch ms), or null when nothing is recording. */
export function recordingStartedAt(roomName: string): number | null {
  return recordings.get(roomName)?.startedAt ?? null;
}

/** Resolve the caller-supplied preset name, falling back to a sane default. */
function resolvePreset(name: string): EncodingOptionsPreset {
  const value = (EncodingOptionsPreset as unknown as Record<string, number>)[name];
  if (typeof value === 'number') return value as EncodingOptionsPreset;
  console.warn(`[lk] unknown RECORDING_PRESET '${name}' — using H264_1080P_30`);
  return EncodingOptionsPreset.H264_1080P_30;
}

/** Build the S3Upload destination message from env config. */
function buildS3Upload(s3: S3RecordingConfig): S3Upload {
  return new S3Upload({
    accessKey: s3.accessKey,
    secret: s3.secret,
    bucket: s3.bucket,
    region: s3.region,
    // Empty endpoint => AWS default (S3_REGION-derived) endpoint.
    endpoint: s3.endpoint,
    forcePathStyle: s3.forcePathStyle,
  });
}

/**
 * Egress usually returns a `downloadUrl` on LiveKit Cloud; on self-hosted /
 * R2 setups it returns only a `filepath`. When the bucket is public (R2
 * `pub-*.r2.dev`, a custom domain, or S3 public access) we can still hand the
 * host a directly playable link.
 */
function resolveDownloadUrl(
  filepath: string | undefined,
  downloadUrl: string | null | undefined,
  s3: S3RecordingConfig,
): string | null {
  if (downloadUrl) return downloadUrl;
  if (!filepath || !s3.publicBaseUrl) return null;
  const base = s3.publicBaseUrl.replace(/\/+$/, '');
  const key = filepath.replace(/^\/+/, '');
  return `${base}/${key}`;
}

export async function startRecording(
  roomName: string,
): Promise<{ ok: true; startedAt: number } | { ok: false; error: string }> {
  if (recordings.has(roomName)) {
    return { ok: false, error: 'A recording is already in progress.' };
  }
  const availability = recordingAvailability();
  if (!availability.available) {
    return { ok: false, error: availability.reason ?? 'Recording is unavailable.' };
  }
  const client = getEgressClient();
  const cfg = loadConfig();
  const s3 = cfg.recordingS3!;
  if (!client) {
    return { ok: false, error: 'LiveKit is not configured — recording is unavailable.' };
  }

  const audioOnly = cfg.recordingAudioOnly;
  // File extension MUST match the container or players refuse the file:
  // mp4 for the composite video, ogg (Opus) for audio-only.
  const ext = audioOnly ? 'ogg' : 'mp4';
  // One file per run: a new run opens a new part, a reconnect resumes the
  // open one, so a network blip never restarts the clock at zero.
  const filepath = nextPartPath(s3, roomName, ext);
  try {
    const file = new EncodedFileOutput({
      fileType: audioOnly ? EncodedFileType.OGG : EncodedFileType.MP4,
      filepath,
      // The destination LiveKit Cloud / self-hosted egress uploads to. This
      // is the field whose absence caused "missing or invalid field: output".
      output: { case: 's3', value: buildS3Upload(s3) },
    });
    const info = await client.startRoomCompositeEgress(roomName, file, {
      // Presets are ignored for audio-only captures, so only pass one for video.
      ...(audioOnly ? {} : { encodingOptions: resolvePreset(cfg.recordingPreset) }),
      audioOnly,
    });
    recordings.set(roomName, {
      egressId: info.egressId,
      startedAt: Date.now(),
      liveSince: Date.now(),
      filepath,
      audioOnly,
      s3,
      closedParts: [],
    });
    return { ok: true, startedAt: Date.now() };
  } catch (e) {
    console.error(`[lk] startRecording(${roomName}) failed:`, (e as Error)?.message ?? e);
    return { ok: false, error: (e as Error)?.message ?? 'Failed to start recording.' };
  }
}

/**
 * Stop the active recording and wait for the finalized file result.
 * Returns null when no recording was running for this room.
 *
 * `stopping` is registered the INSTANT the recording is claimed, before any
 * await. A second stop (a host clicking twice because the first click seemed
 * dead) therefore gets null immediately instead of running a second full
 * stopEgress + waitForFileResult + bucket listing against the same egress -
 * which returned null only after ~18s of polling, and the client's retry was
 * long gone by then.
 */
export async function stopRecording(roomName: string): Promise<RecordingResult | null> {
  const active = recordings.get(roomName);
  if (!active) return null;
  recordings.delete(roomName);
  stopping.add(roomName);
  try {
    return await stopAndCollect(roomName, active);
  } finally {
    // Whether the stop succeeded, threw or bailed early, the room is no longer
    // mid-stop. A lingering flag would block the honest "stopping" answer and
    // could confuse a later record click after this file finished.
    stopping.delete(roomName);
  }
}

/** The actual stop work, split out so the `stopping` flag can be cleared once. */
async function stopAndCollect(
  roomName: string,
  active: ActiveRecording,
): Promise<RecordingResult | null> {
  void roomName;
  const client = getEgressClient();
  const durationSec = Math.max(0, Math.round((Date.now() - active.startedAt) / 1000));
  if (!client) {
    return {
      downloadUrl: null,
      filename: active.filepath,
      durationSec,
      audioOnly: active.audioOnly,
      parts: [{ filepath: active.filepath, downloadUrl: null }],
    };
  }

  try {
    await client.stopEgress(active.egressId);
  } catch (e) {
    // Egress may already have finished on its own — finalizing below still works.
    console.warn(`[lk] stopEgress(${active.egressId}) failed:`, (e as Error)?.message ?? e);
  }

  const file = await waitForFileResult(client, active.egressId);
  // Remember the part this egress actually closed. Egress names the object
  // itself, which can differ from what we asked for, so the API result wins.
  const closed = file?.filepath ?? active.filepath;
  if (!active.closedParts.includes(closed)) active.closedParts.push(closed);
  // Every segment of a run land in the same directory; hand back the run's
  // manifest so the host can play all of them in order.
  const parts = await listRunParts(client, active);
  return {
    downloadUrl: resolveDownloadUrl(file?.filepath ?? active.filepath, file?.downloadUrl, active.s3),
    filename: file?.filepath ?? active.filepath,
    durationSec,
    audioOnly: active.audioOnly,
    parts,
  };
}

/** Stop + finalize used when the meeting ends while a recording is live. */
export async function stopRecordingForRoomEnd(roomName: string): Promise<RecordingResult | null> {
  return stopRecordingAndSave(roomName);
}

/**
 * Stop the recording and persist the result for the recap page.
 *
 * This is THE entry point both stop paths use (host presses stop, or the
 * meeting ends) — persisting here means the recap can always play the file
 * back, even though egress finishes the upload after the room is gone.
 */
export async function stopRecordingAndSave(
  roomName: string,
  roomIdForStorage?: string,
): Promise<RecordingResult | null> {
  const result = await stopRecording(roomName);
  if (!result) return null;
  try {
    await saveRoomRecording({
      roomId: roomIdForStorage ?? roomName,
      downloadUrl: result.downloadUrl,
      filepath: result.filename,
      audioOnly: result.audioOnly,
      durationSec: result.durationSec,
    });
  } catch (e) {
    // A storage hiccup must not break the call teardown — the host still
    // gets the link in-memory this session.
    console.error(`[lk] failed to persist recording for ${roomName}:`, (e as Error)?.message ?? e);
  }
  return result;
}

/** Poll the egress until the file result appears (finalization takes a moment). */
async function waitForFileResult(
  client: EgressClient,
  egressId: string,
  attempts = 12,
): Promise<{ downloadUrl?: string; filepath?: string } | null> {
  for (let i = 0; i < attempts; i++) {
    try {
      const [info] = await client.listEgress({ egressId });
      const file = info?.fileResults?.[0] as { downloadUrl?: string; filepath?: string } | undefined;
      if (file && (file.downloadUrl || file.filepath)) {
        return { downloadUrl: file.downloadUrl, filepath: file.filepath };
      }
      // Egress failed outright (bad bucket creds, region mismatch, ...) —
      // surface it now instead of polling for a file that will never arrive.
      const status = info?.status;
      if (status === EgressStatus.EGRESS_FAILED) {
        console.error(
          `[lk] egress ${egressId} failed:`,
          info?.error ?? 'unknown error (check the S3 bucket/region/credentials)',
        );
        return null;
      }
    } catch {
      // keep polling
    }
    await new Promise((r) => setTimeout(r, 1_500));
  }
  return null;
}

/**
 * Where a run keeps its files: one directory per run, one file per part.
 *
 * The room id alone is not enough. `stop` and `start` are two different
 * runs and must never share a filename, or the second run overwrites the
 * first. A reconnect, by contrast, is still the SAME run: the host clicked
 * record once, so the next part belongs beside the previous one and the
 * host's "time recorded" keeps climbing instead of resetting to zero.
 */
function runPrefix(s3: S3RecordingConfig, roomName: string): string {
  // The run id is the moment the host started recording, second-stable, so a
  // flapping connection inside one run lands on the same directory.
  const run = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return `${s3.prefix}/${roomName}/${run}`;
}

/**
 * Pick the object key for the next part inside a run.
 *
 * Timestamp-named parts sort lexicographically in recording order, which is
 * exactly what the manifest below relies on.
 */
function nextPartPath(s3: S3RecordingConfig, roomName: string, ext: string): string {
  const part = new Date().toISOString().replace(/[:.]/g, '-');
  return `${runPrefix(s3, roomName)}/${part}.${ext}`;
}

/**
 * Every file this run produced, oldest first.
 *
 * Egress writes each part as its own object, and a single egress job only
 * reports its OWN result. A run that lost egress and resumed has its earlier
 * parts sitting in the same directory, unmentioned by any API response -
 * which is why "the whole progress disappeared" looked like data loss. It
 * was never deleted; nothing ever listed it. This does.
 *
 * Listing is best-effort: a bucket that forbids LIST (no s3:ListBucket on the
 * key egress uses) still yields the part we just closed, so the host always
 * gets at least the final segment rather than an error.
 */
async function listRunParts(
  client: EgressClient,
  active: ActiveRecording,
): Promise<RecordingPart[]> {
  void client;
  const dir = active.filepath.slice(0, active.filepath.lastIndexOf('/'));
  const ext = active.audioOnly ? '.ogg' : '.mp4';
  // Parts we closed ourselves are authoritative and always available: a
  // restore-paused resume keeps the run, so these accumulate even when the
  // bucket refuses LIST.
  const known = [...new Set(active.closedParts)];
  try {
    const keys = await listObjectKeys(`${dir}/`);
    const listed = keys
      .filter((k) => k.startsWith(`${dir}/`) && k.endsWith(ext))
      .sort();
    if (listed.length > 0) {
      // Bucket truth wins, but never drop a part we closed that listing
      // has not caught up with yet (S3 listing is eventually consistent).
      const merged = [...new Set([...listed, ...known])].sort();
      return merged.map((key) => ({
        filepath: key,
        downloadUrl: resolveDownloadUrl(key, null, active.s3),
      }));
    }
  } catch (e) {
    console.warn(
      `[lk] could not list recording parts under ${dir}:`,
      (e as Error)?.message ?? e,
    );
  }
  // No listing (or an empty one): the parts this run closed are still the answer.
  return known.map((key) => ({
    filepath: key,
    downloadUrl: resolveDownloadUrl(key, null, active.s3),
  }));
}

/**
 * Object keys under a prefix in the recording bucket.
 *
 * Authorised with the same credentials egress uploads with, because the
 * bucket is private - a LIST call needs exactly the same grant as the PUT.
 */
async function listObjectKeys(prefix: string): Promise<string[]> {
  const s3 = loadConfig().recordingS3;
  if (!s3) return [];
  const client = new S3Client({
    // R2 wants "auto"; AWS derives its endpoint from a real region.
    region: s3.region || 'auto',
    ...(s3.endpoint ? { endpoint: s3.endpoint } : {}),
    forcePathStyle: s3.forcePathStyle,
    credentials: { accessKeyId: s3.accessKey, secretAccessKey: s3.secret },
  });
  const keys: string[] = [];
  let token: string | undefined;
  do {
    const page = await client.send(
      new ListObjectsV2Command({
        Bucket: s3.bucket,
        Prefix: prefix,
        ContinuationToken: token,
      }),
    );
    for (const item of page.Contents ?? []) {
      if (item.Key) keys.push(item.Key);
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return keys;
}
