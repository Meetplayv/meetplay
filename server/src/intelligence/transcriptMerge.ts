/**
 * Transcript merge + provenance tagging.
 *
 * Division of responsibility (locked, do not revisit):
 *   Deepgram   -> speaker attribution AND the fluent-English transcript
 *   NaijaVox   -> text correction ONLY, inside spans Deepgram already attributed
 *
 * NaijaVox never owns identity. The merge takes speaker strictly from the
 * Deepgram window and replaces only `text`. `omniClient.recordUtterance` takes
 * speakerId as a separate argument and never parses it from the text, so a
 * correction cannot reassign a speaker.
 *
 * Provenance is recorded alongside every line for QA. It is NOT user-facing:
 * callers must strip `provenance` before rendering or recording to the graph.
 */

/** Which engine produced the text we kept. */
export type TextSource = 'naijavox' | 'deepgram';

/** How complete the correction was across the window. */
export type Coverage = 'full' | 'partial' | 'none';

export interface MergedLine {
  text: string;
  speakerId: string;
  speakerName: string;
  start: number;
  end: number;
  /** QA only -- never render. */
  provenance: {
    source: TextSource;
    coverage: Coverage;
    reason: string;
    similarity: number;
    /** What the other engine said, kept so we can improve the system later. */
    deepgramText: string;
    naijavoxText: string;
    markers: string[];
    substitutions: string[];
  };
}

/** Minimal shape the merge needs from a race window. */
export interface RaceWindow {
  start: number;
  end: number;
  override: boolean;
  reason: string;
  similarity: number;
  deepgram: string;
  naijavox: string;
  hits?: string[];
  subs?: string[];
  speakerId?: string;
  speakerName?: string;
}

/**
 * What the Modal correction endpoint returns for ONE window.
 *
 * Distinct from RaceWindow: this is the answer to a question, not an archived
 * test record. It carries no audio timeline because the caller owns that.
 */
export interface RaceWindowResult {
  naijavox: string;
  override: boolean;
  reason: string;
  similarity: number;
  hits: string[];
  subs: string[];
  nv_ms: number;
  chars: number;
  audio_sec?: number;
  error?: string;
}

export interface WindowEnvelope {
  speakerId: string;
  speakerName: string;
  windows: RaceWindow[];
}

/**
 * Merge one speaker's windows into lines.
 *
 * Every window emits exactly one line, so the speaker's line count and timing
 * are identical to Deepgram's -- Deepgram stays the timeline of record. Windows
 * are atomic: a line never straddles a window boundary, which is what keeps a
 * corrected span from bleeding into an uncorrected one mid-sentence.
 */
export function mergeSpeakerWindows(env: WindowEnvelope): MergedLine[] {
  const out: MergedLine[] = [];

  for (const w of env.windows) {
    const tookNaijaVox = w.override && w.naijavox.trim().length > 0;
    const text = tookNaijaVox ? w.naijavox : w.deepgram;

    // A window where the engines produced nothing is not a line.
    if (!text.trim()) continue;

    out.push({
      text: text.trim(),
      // Speaker ALWAYS from Deepgram. Never inferred, never from NaijaVox.
      speakerId: env.speakerId,
      speakerName: env.speakerName,
      start: w.start,
      end: w.end,
      provenance: {
        source: tookNaijaVox ? 'naijavox' : 'deepgram',
        coverage: tookNaijaVox ? 'full' : 'none',
        reason: w.reason,
        similarity: w.similarity,
        deepgramText: w.deepgram.trim(),
        naijavoxText: w.naijavox.trim(),
        markers: w.hits ?? [],
        substitutions: w.subs ?? [],
      },
    });
  }

  return out;
}

/**
 * Merge every speaker. Input order does not matter; output is ordered by start
 * time so the transcript reads as a conversation.
 */
export function mergeRace(envelopes: WindowEnvelope[]): MergedLine[] {
  const all = envelopes.flatMap(mergeSpeakerWindows);
  all.sort((a, b) => a.start - b.start);
  return all;
}

/**
 * Mark lines that sit next to a source switch within the same speaker.
 *
 * A seam is where one speaker's text changes engine between consecutive
 * windows -- "...di coach dey talk say..." followed by "...the coach is saying
 * that...". The words are individually correct; read as one utterance they look
 * like two registers. Games that quote verbatim should avoid seams.
 *
 * Mutates `provenance.coverage` to 'partial' on both sides of a seam.
 */
export function markSeams(lines: MergedLine[]): MergedLine[] {
  for (let i = 1; i < lines.length; i++) {
    const prev = lines[i - 1];
    const cur = lines[i];
    if (prev.speakerId !== cur.speakerId) continue;
    if (prev.provenance.source === cur.provenance.source) continue;

    if (prev.provenance.coverage === 'full') prev.provenance.coverage = 'partial';
    if (cur.provenance.coverage === 'full') cur.provenance.coverage = 'partial';
  }
  return lines;
}

/** Strip provenance for anything user-facing or stored in a user-visible place. */
export function toPublicLine(l: MergedLine): {
  text: string;
  speakerId: string;
  speakerName: string;
  start: number;
  end: number;
} {
  return {
    text: l.text,
    speakerId: l.speakerId,
    speakerName: l.speakerName,
    start: l.start,
    end: l.end,
  };
}

/** Compact provenance for diagnostics / the graph's private metadata. */
export function provenanceSummary(l: MergedLine): Record<string, unknown> {
  const p = l.provenance;
  return {
    source: p.source,
    coverage: p.coverage,
    reason: p.reason,
    similarity: p.similarity,
    markers: p.markers,
    substitutions: p.substitutions,
    correctedFrom: p.source === 'naijavox' ? p.deepgramText : undefined,
  };
}
