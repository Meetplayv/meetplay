import { useState, useEffect, useMemo } from 'react';
import * as api from '../../lib/api';
import { getRecapToken, clearRecapToken } from '../../lib/session';
import type { RecapData } from '../../lib/api';
import {
  FiClock, FiMessageSquare, FiAward, FiUsers, FiChevronLeft,
  FiLink, FiCheck, FiSearch, FiStar, FiMessageCircle, FiDownload,
  FiVideo, FiHeadphones, FiUserCheck, FiAlertCircle,
} from 'react-icons/fi';

interface Props {
  roomId: string;
  onBack: () => void;
}

const GAME_LABELS: Record<string, string> = {
  who_said_that: 'Who Said That?',
  scrabble: 'Letter Tiles',
  word_count_bet: 'Word Count Guess',
  flash_wcb: '⚡ Flash Word Count Guess',
  user_word_bet: '👥 Member Word Guess',
  bingo: 'Buzzword Bingo',
  recap_quiz: 'Recap Quiz',
};

export default function RecapPage({ roomId, onBack }: Props) {
  const [recap, setRecap] = useState<RecapData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [copied, setCopied] = useState(false);

  /** Filename-safe version of the room name, for the two client-side exports. */
  const slug = (roomName: string | null | undefined) =>
    (roomName ?? 'meeting')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '') || 'meeting';

  // Leaving the recap drops the stored token: it exists so the recap can open
  // right after a meeting, not to keep room access lying around afterwards.
  const handleBack = () => {
    clearRecapToken(roomId);
    onBack();
  };

  useEffect(() => {
    (async () => {
      try {
        // Two ways in:
        //  1. A signed, expiring share link (?share= in the URL) — no room
        //     token needed; works for anyone with the link until it expires.
        //  2. A live meeting session (room token in sessionStorage).
        // Without either, the recap is refused — a bare /recap/:roomId link
        // can't be scraped by anyone who guesses the UUID.
        const params = new URLSearchParams(window.location.search);
        const shareToken = params.get('share');
        if (shareToken) {
          const data = await api.getRecapByShare(roomId, shareToken);
          setRecap(data);
          return;
        }
        // The global token slot is cleared when a meeting is left or ended, and
        // this page can mount before that teardown finishes — so fall back to the
        // token kept under this room's own key (see lib/session.ts).
        const token = api.getRoomToken() ?? getRecapToken(roomId);
        if (!token) {
          setError(
            'This recap is only available from the browser you joined with, or from a recap link the host shares.',
          );
          setLoading(false);
          return;
        }
        const data = await api.getRecap(roomId, token);
        setRecap(data);
      } catch (e: any) {
        setError(e?.message ?? 'Failed to load recap');
      } finally {
        setLoading(false);
      }
    })();
  }, [roomId]);

  const filteredTranscript = useMemo(() => {
    if (!recap?.transcript) return [];
    const q = search.trim().toLowerCase();
    if (!q) return recap.transcript;
    return recap.transcript.filter(
      (t) =>
        t.text.toLowerCase().includes(q) ||
        (t.correctedText ?? '').toLowerCase().includes(q) ||
        t.participantName.toLowerCase().includes(q)
    );
  }, [recap, search]);

  /**
   * Attendance register as a downloadable Markdown document. Markdown opens
   * natively in Word, Google Docs and GitHub, so it covers the "pdf or word or
   * md" ask with no server-side renderer. Client-side Blob, same as the
   * transcript export.
   *
   * Only people who cleared the floor are numbered, because this is the sheet
   * an examiner marks against. Short attendees go in a separate section: they
   * are still visible, they just do not count.
   */
  const downloadAttendance = () => {
    if ((!countedAttendance.length && !belowFloor.length) || !recap) return;
    const esc = (v: string | null) => (v ? v.replace(/\|/g, '\\|') : '—');
    const row = (r: (typeof attendance)[number], i: number) =>
      `| ${i + 1} | ${esc(r.fullName)} | ${esc(r.matricNumber)} | ` +
      `${formatDuration(r.seconds)} | ${r.percent}% |`;
    const head = [
      '| # | Full Name | Matric Number | Time Present | % of Meeting |',
      '|--:|---|---|---|--:|',
    ];

    const lines: string[] = [
      `# Attendance — ${recap.room.name ?? 'Untitled meeting'}`,
      '',
      `- **Date:** ${new Date(recap.room.createdAt).toLocaleString()}`,
      `- **Duration:** ${formatDuration(recap.room.duration)}`,
      `- **Counted as present:** ${countedAttendance.length}`,
      `- **Below the ${minShare}% floor:** ${belowFloor.length}`,
      `- **With matric number:** ${countedAttendance.filter((r) => r.matricNumber).length}`,
      '',
    ];

    if (countedAttendance.length) {
      lines.push(...head);
      countedAttendance.forEach((r, i) => lines.push(row(r, i)));
    } else {
      lines.push('_Nobody was present for at least ' + minShare + '% of this meeting._');
    }

    if (belowFloor.length) {
      lines.push(
        '',
        `## Not counted (under ${minShare}% of the meeting)`,
        '',
        ...head
      );
      belowFloor.forEach((r, i) => lines.push(row(r, i)));
    }

    if (countedAttendance.some((r) => !r.matricNumber)) {
      lines.push('', '_Rows without a matric number did not fill in the attendance details._');
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `meetplay-attendance-${slug(recap.room.name)}.md`;
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  /**
   * Full meeting transcript as one downloadable text document (opens fine in
   * Word/Google Docs too). Client-side Blob — no server round trip needed.
   */
  const downloadTranscript = () => {
    if (!recap?.transcript?.length) return;
    const lines: string[] = [
      'MEETPLAY MEETING TRANSCRIPT',
      '===========================',
      `Room: ${recap.room.name ?? 'Untitled meeting'}`,
      `Date: ${new Date(recap.room.createdAt).toLocaleString()}`,
      `Duration: ${formatDuration(recap.room.duration)}`,
      `Participants: ${recap.participants.map((p) => p.name).join(', ') || '—'}`,
      `Entries: ${recap.transcript.length}`,
      '',
    ];
    for (const t of recap.transcript) {
      lines.push(`[${formatTime(t.createdAt)}] ${t.participantName}: ${t.correctedText ?? t.text}`);
      if (t.correctedText) lines.push(`    (NaijaVox override; Deepgram heard: ${t.text})`);
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `meetplay-transcript-${slug(recap.room.name)}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  /**
   * Share recap: mint a signed, expiring share link server-side (the raw
   * meeting URL carries no credential, so copying it would hand out a link
   * that 401s for anyone else). The minted link works for 7 days, then dies.
   */
  const copyLink = async () => {
    try {
      const token = api.getRoomToken();
      if (!token) {
        setCopied(false);
        return;
      }
      const { url } = await api.createRecapShareLink(roomId, token);
      const absolute = new URL(url, window.location.origin).href;
      await navigator.clipboard.writeText(absolute);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fall back to copying the current URL — better than nothing if the
      // share endpoint is unreachable, though it will 401 for other users.
      navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const formatDuration = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return m > 0 ? `${m}m ${s}s` : `${s}s`;
  };

  const formatTime = (iso: string) =>
    new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  const roundWinner = (submissions: RecapData['gameRounds'][0]['submissions']) => {
    if (!submissions || submissions.length === 0) return null;
    return submissions.reduce((best, s) => (s.score > best.score ? s : best));
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-bg-base flex items-center justify-center">
        <p className="text-muted text-sm">Loading recap…</p>
      </div>
    );
  }

  if (error || !recap) {
    return (
      <div className="min-h-screen bg-bg-base flex items-center justify-center">
        <div className="text-center space-y-3">
          <p className="text-destructive text-sm">{error || 'Recap not available'}</p>
          <button onClick={handleBack} className="text-primary text-sm underline cursor-pointer">Back to lobby</button>
        </div>
      </div>
    );
  }

  const leaderboard = recap.leaderboard ?? [];
  const keyQuotes = recap.keyQuotes ?? [];
  const attendance = recap.attendance ?? [];
  /**
   * The register splits in two: people whose time cleared the floor are the
   * attendance; the rest are listed separately so a registrar can see who
   * attended briefly without those rows counting toward the total.
   */
  const countedAttendance = attendance.filter((a) => a.counts);
  const belowFloor = attendance.filter((a) => !a.counts);
  const minShare = recap.attendanceSummary?.minSharePercent ?? 50;
  const quizRound = recap.gameRounds.find((r) => r.gameType === 'recap_quiz');
  const gameRounds = recap.gameRounds.filter((r) => r.gameType !== 'recap_quiz');
  const quizQuestions = (quizRound?.roundData as any)?.questions;

  return (
    <div className="min-h-screen bg-bg-base print:bg-white">
      <div className="max-w-3xl mx-auto px-4 py-8 space-y-8 print:max-w-none print:px-0 print:py-0">
        {/* Header */}
        <div className="flex items-center gap-3 print:hidden">
          <button
            onClick={handleBack}
            className="flex items-center gap-1.5 p-2 rounded-lg hover:bg-bg-elevated text-muted hover:text-foreground transition-colors cursor-pointer"
          >
            <FiChevronLeft className="w-5 h-5" />
            <span className="text-xs font-medium">Lobby</span>
          </button>
          <div className="flex-1">
            <h1 className="text-xl font-heading font-bold text-foreground">Meeting Recap</h1>
            <p className="text-xs text-muted">
              {recap.room.name || 'Untitled Room'} · {new Date(recap.room.createdAt).toLocaleDateString()}
            </p>
          </div>
          <div className="flex gap-2">
            <button
              onClick={() => window.print()}
              className="px-3 py-1.5 text-xs font-medium bg-bg-elevated hover:bg-border rounded-md transition-colors cursor-pointer text-foreground"
            >
              Print
            </button>
            <button
              onClick={copyLink}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-primary/15 hover:bg-primary/25 text-primary rounded-md transition-colors cursor-pointer"
            >
              {copied ? <FiCheck className="w-3.5 h-3.5" /> : <FiLink className="w-3.5 h-3.5" />}
              {copied ? 'Copied!' : 'Share recap'}
            </button>
          </div>
        </div>

        {/* Print-only header */}
        <div className="hidden print:block">
          <h1 className="text-2xl font-bold">Meeting Recap</h1>
          <p className="text-sm">{recap.room.name || 'Untitled Room'} · {new Date(recap.room.createdAt).toLocaleString()}</p>
        </div>

        {/* Stats */}
        <div className="grid grid-cols-3 gap-3">
          <div className="bg-bg-surface border border-border rounded-xl p-4 text-center">
            <FiUsers className="w-5 h-5 text-primary mx-auto mb-1" />
            <p className="text-2xl font-heading font-bold text-foreground">{recap.participants.length}</p>
            <p className="text-xs text-muted">Participants</p>
          </div>
          <div className="bg-bg-surface border border-border rounded-xl p-4 text-center">
            <FiClock className="w-5 h-5 text-secondary mx-auto mb-1" />
            <p className="text-2xl font-heading font-bold text-foreground">{formatDuration(recap.room.duration)}</p>
            <p className="text-xs text-muted">Duration</p>
          </div>
          <div className="bg-bg-surface border border-border rounded-xl p-4 text-center">
            <FiAward className="w-5 h-5 text-accent mx-auto mb-1" />
            <p className="text-2xl font-heading font-bold text-foreground">{recap.gameRounds.length}</p>
            <p className="text-xs text-muted">Game Rounds</p>
          </div>
        </div>

        {/* 1.5. Recap quiz — did you actually listen? */}
        {quizQuestions && quizQuestions.length > 0 && (
          <QuizSection questions={quizQuestions} />
        )}

        {/* 1.6. Call recording (LiveKit Egress → S3-compatible bucket).
            Playback lives here rather than only in the call UI because egress
            finalizes the upload AFTER the room is deleted — by the time the
            host lands on the recap, the in-call link is gone. */}
        {recap.recordings && recap.recordings.length > 0 && (
          <section>
            <h2 className="text-sm font-heading font-semibold text-foreground mb-3 flex items-center gap-2">
              <FiVideo className="w-4 h-4 text-destructive" /> Recording
            </h2>
            <div className="space-y-3">
              {recap.recordings.map((rec) => (
                <div
                  key={rec.id}
                  className="bg-bg-surface border border-border rounded-xl overflow-hidden"
                >
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 border-b border-border">
                    <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                      {rec.audioOnly ? (
                        <FiHeadphones className="w-3.5 h-3.5 text-secondary" />
                      ) : (
                        <FiVideo className="w-3.5 h-3.5 text-secondary" />
                      )}
                      {rec.audioOnly ? 'Audio only' : 'Video'}
                    </span>
                    {rec.durationSec > 0 && (
                      <span className="text-xs text-muted">
                        {formatDuration(rec.durationSec)}
                      </span>
                    )}
                    <span className="text-xs text-muted">
                      {formatTime(rec.startedAt || rec.createdAt)}
                    </span>
                    {rec.downloadUrl && (
                      <a
                        href={rec.downloadUrl}
                        target="_blank"
                        rel="noreferrer"
                        download
                        className="ml-auto flex items-center gap-1.5 text-xs font-medium text-primary hover:text-primary/80"
                      >
                        <FiDownload className="w-3.5 h-3.5" /> Download
                      </a>
                    )}
                  </div>

                  {rec.downloadUrl ? (
                    rec.audioOnly ? (
                      <audio controls preload="metadata" src={rec.downloadUrl} className="w-full p-3" />
                    ) : (
                      <video
                        controls
                        preload="metadata"
                        playsInline
                        src={rec.downloadUrl}
                        className="w-full max-h-[420px] bg-black"
                      />
                    )
                  ) : (
                    <p className="px-4 py-3 text-xs text-muted leading-relaxed">
                      Recording finalized on the server{' '}
                      {rec.filepath && (
                        <span className="font-mono text-[11px] break-all">{rec.filepath}</span>
                      )}
                      . No playable link yet — recording storage (S3_*) isn't configured
                      on this server.
                    </p>
                  )}
                  {/* Private bucket: the link above is signed and short-lived. */}
                  {rec.downloadUrl && rec.urlExpiresIn ? (
                    <p className="px-4 pb-3 text-[11px] text-muted">
                      Playback link is signed and expires in{' '}
                      {Math.round(rec.urlExpiresIn / 60)} min — reload this page for a fresh one.
                    </p>
                  ) : null}
                </div>
              ))}
            </div>
          </section>
        )}

        {/* 2. Meeting info: participants with join times */}
        <section>
          <h2 className="text-sm font-heading font-semibold text-foreground mb-3 flex items-center gap-2">
            <FiUsers className="w-4 h-4 text-primary" /> Participants
          </h2>
          <div className="bg-bg-surface border border-border rounded-xl divide-y divide-border">
            {recap.participants.map((p) => (
              <div key={p.id} className="flex items-center justify-between px-4 py-2.5">
                <span className="text-sm text-foreground">
                  {p.name}
                  {p.isHost && <span className="ml-2 text-[10px] font-semibold bg-primary/15 text-primary px-1.5 py-0.5 rounded">HOST</span>}
                </span>
                <span className="text-xs text-muted">joined {formatTime(p.joinedAt)}</span>
              </div>
            ))}
          </div>
        </section>

        {/* 2. Attendance register — who was actually present, and for how long */}
        {attendance.length > 0 && (
          <section>
            <div className="flex items-center justify-between mb-3 gap-3">
              <h2 className="text-sm font-heading font-semibold text-foreground flex items-center gap-2">
                <FiUserCheck className="w-4 h-4 text-primary" /> Attendance
                <span className="text-[10px] font-normal text-muted">
                  {countedAttendance.length} counted
                  {belowFloor.length > 0 ? ` · ${belowFloor.length} under ${minShare}%` : ''}
                  {countedAttendance.some((a) => a.matricNumber)
                    ? ` · ${countedAttendance.filter((a) => a.matricNumber).length} with matric no.`
                    : ''}
                </span>
              </h2>
              <button
                onClick={downloadAttendance}
                className="flex items-center gap-1.5 text-xs font-medium text-primary hover:text-primary/80 flex-shrink-0 print:hidden"
                title="Download the attendance sheet as Markdown (opens in Word, Google Docs, GitHub)"
              >
                <FiDownload className="w-3.5 h-3.5" /> Download .md
              </button>
            </div>
            <div className="bg-bg-surface border border-border rounded-xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-[10px] uppercase tracking-wide text-muted border-b border-border">
                      <th className="text-left font-semibold px-3 py-2 w-8">#</th>
                      <th className="text-left font-semibold px-3 py-2">Name</th>
                      <th className="text-left font-semibold px-3 py-2">Matric No.</th>
                      <th className="text-right font-semibold px-3 py-2 whitespace-nowrap">Time</th>
                      <th className="text-right font-semibold px-3 py-2 w-16">%</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {countedAttendance.map((a, i) => (
                      <tr key={a.participantId}>
                        <td className="px-3 py-2 text-xs text-muted">{i + 1}</td>
                        <td className="px-3 py-2">
                          <span className="text-foreground">
                            {a.fullName ?? a.name}
                          </span>
                          {a.fullName && a.fullName !== a.name && (
                            <span className="block text-[10px] text-muted">as “{a.name}”</span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-xs text-foreground/80 whitespace-nowrap">
                          {a.matricNumber ?? (
                            <span className="text-muted/60" title="Did not fill in the attendance details on the join form">
                              not provided
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-xs text-foreground/80 text-right whitespace-nowrap" title={a.awaySeconds > 0 ? formatDuration(a.awaySeconds) + ' away' : 'Present for the whole meeting'}>
                          {formatDuration(a.seconds)}
                        </td>
                        <td className="px-3 py-2 text-xs text-right">
                          <span className={a.percent >= 80 ? 'text-emerald-600 font-medium' : a.percent >= 40 ? 'text-foreground/80' : 'text-amber-600'}>
                            {a.percent}%
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {belowFloor.length > 0 && (
                <div className="border-t border-border">
                  <div className="px-3 py-2 text-[10px] uppercase tracking-wide text-muted flex items-center gap-1.5">
                    <FiAlertCircle className="w-3 h-3" /> Not counted — under {minShare}% of the meeting
                  </div>
                  <table className="w-full text-sm">
                    <tbody className="divide-y divide-border">
                      {belowFloor.map((a) => (
                        <tr key={a.participantId} className="text-muted">
                          <td className="px-3 py-2 text-xs">
                            {a.fullName ?? a.name}
                            {a.fullName && a.fullName !== a.name && (
                              <span className="block text-[10px] opacity-70">as “{a.name}”</span>
                            )}
                          </td>
                          <td className="px-3 py-2 text-xs whitespace-nowrap">
                            {a.matricNumber ?? <span className="opacity-60">no matric</span>}
                          </td>
                          <td className="px-3 py-2 text-xs text-right whitespace-nowrap">
                            {formatDuration(a.seconds)}
                          </td>
                          <td className="px-3 py-2 text-xs text-right w-16 text-amber-600">{a.percent}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="px-3 py-2 border-t border-border text-[10px] text-muted">
                Time is total presence across reconnects, measured from live connections — not from
                device identity. Only {minShare}% of the meeting's length or more counts toward attendance.
                {attendance.some((a) => !a.matricNumber) && ' Rows marked “not provided” skipped the attendance details.'}
              </div>
            </div>
          </section>
        )}

        {/* 2. Transcript (searchable) */}
        <section>
          <h2 className="text-sm font-heading font-semibold text-foreground mb-3 flex items-center gap-2">
            <FiMessageSquare className="w-4 h-4 text-secondary" /> Transcript
          </h2>
          {recap.transcript && recap.transcript.length > 0 ? (
            <div className="bg-bg-surface border border-border rounded-xl">
              <div className="flex items-center gap-2 px-4 py-2.5 border-b border-border">
                <FiSearch className="w-4 h-4 text-muted flex-shrink-0" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search transcript…"
                  className="flex-1 bg-transparent text-sm text-foreground placeholder:text-muted/50 outline-none"
                />
                {search && (
                  <span className="text-[10px] text-muted">{filteredTranscript.length} matches</span>
                )}
                <button
                  onClick={downloadTranscript}
                  className="flex items-center gap-1.5 text-xs font-medium text-primary hover:text-primary/80 flex-shrink-0"
                  title="Download the full transcript as a text document"
                >
                  <FiDownload className="w-3.5 h-3.5" /> Download .txt
                </button>
              </div>
              <div className="max-h-80 overflow-y-auto divide-y divide-border">
                {filteredTranscript.length > 0 ? (
                  filteredTranscript.map((t) => (
                    <div key={t.id} className="flex gap-2 px-4 py-2 text-sm">
                      <span className="font-medium text-primary flex-shrink-0 min-w-16">{t.participantName}:</span>
                      {t.correctedText ? (
                        // NaijaVox caught a Pidgin utterance Deepgram flattened
                        // into English. Show the real words first; keep what
                        // Deepgram said underneath so the fix is auditable.
                        <span className="text-foreground">
                          {t.correctedText}
                          <span className="block text-[10px] text-muted/60 mt-0.5">
                            NaijaVox · Deepgram heard: <span className="italic">{t.text}</span>
                          </span>
                        </span>
                      ) : (
                        <span className="text-foreground">{t.text}</span>
                      )}
                      <span className="ml-auto text-[10px] text-muted flex-shrink-0 self-center">{formatTime(t.createdAt)}</span>
                    </div>
                  ))
                ) : (
                  <p className="px-4 py-6 text-sm text-muted text-center">No matches for "{search}"</p>
                )}
              </div>
            </div>
          ) : (
            <div className="bg-bg-surface border border-border rounded-xl p-6 text-center">
              <FiMessageSquare className="w-8 h-8 text-muted/40 mx-auto mb-2" />
              <p className="text-sm text-muted">No transcript available for this meeting.</p>
              <p className="text-xs text-muted/60 mt-1">Transcripts are only recorded when captions are enabled during the meeting.</p>
              <p className="text-xs text-muted/60 mt-1">Meetings held before the STT fix (Aug 9) have no transcript data.</p>
            </div>
          )}
        </section>

        {/* 3. Game winners */}
        {gameRounds.length > 0 && (
        <section>
          <h2 className="text-sm font-heading font-semibold text-foreground mb-3 flex items-center gap-2">
            <FiAward className="w-4 h-4 text-accent" /> Game Rounds
          </h2>
          <div className="space-y-3">
              {gameRounds.map((round) => {
                const winner = roundWinner(round.submissions);
                return (
                  <div key={round.id} className="bg-bg-surface border border-border rounded-xl p-4">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-medium text-primary uppercase tracking-wider">
                        {GAME_LABELS[round.gameType] ?? round.gameType}
                      </span>
                      <span className="text-[10px] text-muted">
                        {formatTime(round.startedAt)} · {formatDuration(
                          round.endedAt
                            ? Math.max(0, (new Date(round.endedAt).getTime() - new Date(round.startedAt).getTime()) / 1000)
                            : 0
                        )}
                      </span>
                    </div>
                    {/* Question (Who Said That / Word Count) */}
                    {round.gameType === 'who_said_that' && (
                      <p className="text-sm text-foreground italic mb-2">"{String((round.roundData as any)?.quote ?? '')}"</p>
                    )}
                    {round.gameType === 'word_count_bet' && (
                      <p className="text-sm text-foreground mb-2">
                        Target word: <strong className="text-primary">"{String((round.roundData as any)?.targetWord ?? '')}"</strong>
                        {Boolean(round.roundData && (round.roundData as any).actualCount !== undefined) && (
                          <span className="text-muted ml-2">actual count: {String((round.roundData as any).actualCount)}</span>
                        )}
                      </p>
                    )}
                    {round.gameType === 'flash_wcb' && (
                      <p className="text-sm text-foreground mb-2">
                        Flash word: <strong className="text-warning">"{String((round.roundData as any)?.targetWord ?? '')}"</strong>
                        <span className="text-muted ml-2">
                          {Math.round(Number((round.roundData as any)?.windowMs ?? 0) / 1000)}s window
                          {Boolean(round.roundData && (round.roundData as any).actualCount !== undefined) && (
                            <> · actual count: <strong className="text-foreground">{String((round.roundData as any).actualCount)}</strong></>
                          )}
                        </span>
                      </p>
                    )}
                    {round.gameType === 'user_word_bet' && (
                      <p className="text-sm text-foreground mb-2">
                        Word: <strong className="text-secondary">"{String((round.roundData as any)?.targetWord ?? '')}"</strong>
                        <span className="text-muted ml-2">
                          opened by {String((round.roundData as any)?.createdBy ?? 'member')}
                          {Boolean(round.roundData && (round.roundData as any).actualCount !== undefined) && (
                            <> · actual count: <strong className="text-foreground">{String((round.roundData as any).actualCount)}</strong></>
                          )}
                        </span>
                      </p>
                    )}
                    {round.gameType === 'bingo' && (
                      <p className="text-xs text-muted mb-2">
                        Round {String((round.roundData as any)?.roundNumber ?? '')} — first complete line wins.
                      </p>
                    )}
                    {/* Submissions */}
                    {round.submissions && round.submissions.length > 0 ? (
                      <div className="flex flex-wrap gap-2">
                        {round.submissions.map((s, i) => (
                          <span key={i} className="text-xs text-foreground bg-bg-elevated px-2 py-0.5 rounded-md">
                            {s.participantName}: <strong className="text-primary">{s.score > 0 ? `+${s.score}` : s.score}</strong>
                            {(s.submission as any)?.par && <span className="text-muted/60 ml-1">(par)</span>}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-muted italic">No submissions — no utterances received this round.</p>
                    )}
                    {/* Winner */}
                    {winner && winner.score > 0 && (
                      <div className="mt-2 flex items-center gap-1.5 text-xs font-medium text-success">
                        <FiStar className="w-3.5 h-3.5" />
                        Winner: {winner.participantName} (+{winner.score})
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* 4. Leaderboard */}
        {leaderboard.length > 0 && (
          <section>
            <h2 className="text-sm font-heading font-semibold text-foreground mb-3 flex items-center gap-2">
              <FiStar className="w-4 h-4 text-warning" /> Leaderboard
            </h2>
            <div className="bg-bg-surface border border-border rounded-xl overflow-hidden">
              {leaderboard.map((e, i) => (
                <div key={e.participantId} className={`flex items-center gap-3 px-4 py-2.5 ${i === 0 ? 'bg-warning/10' : ''}`}>
                  <span className={`w-6 h-6 flex items-center justify-center rounded-full text-xs font-bold flex-shrink-0 ${i === 0 ? 'bg-warning/20 text-warning' : 'bg-bg-elevated text-muted'}`}>
                    {i + 1}
                  </span>
                  <span className="flex-1 text-sm font-medium text-foreground">{e.participantName}</span>
                  <span className="text-xs text-muted">{e.pointsPerRound} pts/round · {e.roundsPlayed}r</span>
                  <span className="text-sm font-bold text-primary">{e.score}</span>
                </div>
              ))}
            </div>
            <p className="text-[10px] text-muted/60 mt-1.5">Sorted by points per round, then total points.</p>
          </section>
        )}

        {/* 5. Key quotes */}
        {keyQuotes.length > 0 && (
          <section>
            <h2 className="text-sm font-heading font-semibold text-foreground mb-3 flex items-center gap-2">
              <FiMessageCircle className="w-4 h-4 text-secondary" /> Key Quotes
            </h2>
            <div className="space-y-2">
              {keyQuotes.slice(0, 5).map((q, i) => (
                <div key={i} className="bg-bg-surface border border-border rounded-xl px-4 py-3">
                  <p className="text-sm text-foreground italic">"{q.quote}"</p>
                  <p className="text-xs text-muted mt-1">
                    — {q.speakerName} · {q.correctGuesses}/{q.totalGuesses} guessed correctly
                  </p>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Done — back to lobby */}
        <div className="pt-4 pb-8 print:hidden">
          <button
            onClick={handleBack}
            className="w-full py-3.5 bg-primary hover:bg-primary-hover text-on-primary font-heading font-semibold rounded-xl transition-colors cursor-pointer flex items-center justify-center gap-2 text-sm"
          >
            <FiChevronLeft className="w-4 h-4" />
            Back to lobby — start another meeting
          </button>
        </div>
      </div>
    </div>
  );
}

interface QuizQuestion {
  id: string;
  prompt: string;
  options: string[];
  correctIndex: number;
  explanation: string;
}

/**
 * "Did you actually listen?" — auto-generated from the transcript.
 * Zero in-call distraction: it only exists on the recap page.
 */
function QuizSection({ questions }: { questions: QuizQuestion[] }) {
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [revealed, setRevealed] = useState(false);

  const answered = Object.keys(answers).length;
  const score = questions.reduce(
    (acc, q) => (answers[q.id] === q.correctIndex ? acc + 1 : acc),
    0
  );

  return (
    <section>
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-sm font-heading font-semibold text-foreground flex items-center gap-2">
          <FiMessageCircle className="w-4 h-4 text-secondary" /> Did you actually listen?
        </h2>
        {answered > 0 && (
          <span className="text-xs text-muted">{answered}/{questions.length} answered</span>
        )}
      </div>

      <div className="bg-bg-surface border border-border rounded-xl p-4 space-y-5">
        {questions.map((q, qi) => {
          const chosen = answers[q.id];
          const correct = chosen === q.correctIndex;
          const done = chosen !== undefined;
          return (
            <div key={q.id}>
              <p className="text-sm font-medium text-foreground mb-2">
                <span className="text-primary font-mono mr-1.5">{qi + 1}.</span>
                {q.prompt}
              </p>
              <div className="space-y-1.5">
                {q.options.map((opt, oi) => {
                  const isCorrect = oi === q.correctIndex;
                  const isChosen = chosen === oi;
                  let cls = 'bg-bg-elevated border-border text-foreground hover:bg-border/50';
                  if (done && isCorrect) cls = 'bg-success/15 border-success/50 text-success';
                  else if (done && isChosen && !isCorrect) cls = 'bg-destructive/15 border-destructive/50 text-destructive';
                  return (
                    <button
                      key={oi}
                      disabled={done}
                      onClick={() => setAnswers((prev) => ({ ...prev, [q.id]: oi }))}
                      className={`w-full text-left px-3 py-2 rounded-lg border text-xs transition-colors cursor-pointer disabled:cursor-default ${cls}`}
                    >
                      <span className="font-mono mr-1.5">{String.fromCharCode(65 + oi)}</span>
                      {opt}
                      {done && isCorrect && <FiCheck className="inline w-3.5 h-3.5 ml-1.5" />}
                    </button>
                  );
                })}
              </div>
              {done && (
                <p className={`text-[11px] mt-1.5 ${correct ? 'text-success' : 'text-muted'}`}>
                  {correct ? '✓ Correct — ' : '✗ '}
                  {q.explanation}
                </p>
              )}
            </div>
          );
        })}

        {answered === questions.length && !revealed && (
          <button
            onClick={() => setRevealed(true)}
            className="w-full py-2.5 bg-primary hover:bg-primary-hover text-on-primary font-medium rounded-lg transition-colors cursor-pointer text-sm"
          >
            Reveal my score
          </button>
        )}
        {revealed && (
          <div className="text-center py-3 bg-bg-elevated border border-border rounded-lg">
            <p className="text-2xl font-heading font-bold text-primary">
              {score}/{questions.length}
            </p>
            <p className="text-xs text-muted mt-1">
              {score === questions.length
                ? 'Perfect — you were locked in! 🎯'
                : score >= questions.length / 2
                  ? 'Solid listening — half or better!'
                  : 'Multi-tasking much? 😄'}
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
