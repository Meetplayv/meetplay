// Profile + progression page — the "click my avatar" destination.
//
// Two things live here that exist nowhere else in the product:
//
//  1. IDENTITY — your picture, name, email, and membership date. Clerk owns
//     the credentials; this owns what the account has DOING here.
//  2. PROGRESSION — points, rank, and the per-call history that produced them.
//
// Guests are not shut out: the page explains what an account adds instead of
// showing a locked door, matching the product rule that accounts never gate
// the meeting itself.

import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useUser } from '@clerk/react';
import { FiUser, FiArrowRight } from 'react-icons/fi';
import DocsShell, { Section } from './DocsShell';
import { clerkConfigured } from './AccountsProvider';
import * as api from '../lib/api';

export default function ProfilePage() {
  if (!clerkConfigured) {
    return (
      <DocsShell title="Profile" subtitle="Accounts are not configured on this deployment.">
        <Section title="Guest mode">
          <p>
            This build has no Clerk publishable key, so there are no accounts and no rank to show.
            Everything in MeetPlay still works as a guest.
          </p>
        </Section>
      </DocsShell>
    );
  }
  return <ConfiguredProfilePage />;
}

function ConfiguredProfilePage() {
  const navigate = useNavigate();
  const { isLoaded, isSignedIn, user } = useUser();
  const [data, setData] = useState<api.ProfileResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isLoaded) return;
    if (!isSignedIn) {
      setLoading(false);
      return;
    }
    let alive = true;
    setLoading(true);
    api
      .getProfile()
      .then((r) => {
        if (!alive) return;
        setData(r);
        setError(null);
        // The server is the authority on identity. If Clerk says signed in but
        // the API answered `authenticated: false`, the session token did not
        // reach the server (or was rejected). Previously that rendered as a
        // blank page between two skeletons — the exact bug we chased for an
        // hour. Say so instead.
        if (!r.authenticated) {
          setError(
            'Clerk considers you signed in, but the server did not receive a valid session token for this request.',
          );
        }
      })
      .catch((e) => alive && setError(e instanceof Error ? e.message : 'Could not load your profile.'))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [isLoaded, isSignedIn]);

  if (isLoaded && !isSignedIn) {
    return (
      <DocsShell title="Profile" subtitle="Sign in to keep a rank and a call history.">
        <Section title="What an account gives you">
          <ul className="space-y-2 text-sm text-muted">
            <li>• A rank that grows as you play — Wood through Diamond and beyond.</li>
            <li>• Points for every call, weighted by how many people played and how many rounds.</li>
            <li>• A history of every call you scored in, with what it was worth.</li>
          </ul>
          <p className="mt-4 text-sm">
            Joining a room never requires an account. Signing in only decides whether your play is
            remembered.
          </p>
          <button
            onClick={() => navigate('/signin')}
            className="mt-5 inline-flex items-center gap-2 px-4 py-2 rounded-full bg-primary text-white text-sm font-medium hover:opacity-90 transition-opacity cursor-pointer"
          >
            Sign in <FiArrowRight className="w-3.5 h-3.5" />
          </button>
        </Section>
      </DocsShell>
    );
  }

  const profile = data?.profile ?? null;
  const displayName =
    profile?.name ||
    [user?.firstName, user?.lastName].filter(Boolean).join(' ') ||
    user?.username ||
    'Account';
  const imageUrl = profile?.imageUrl ?? user?.imageUrl;

  return (
    <DocsShell title="Profile" subtitle="Your rank, your calls, and what they were worth.">
      {loading && <Section title="Loading">Reading your progression…</Section>}

      {error && (
        <Section title="Could not load">
          <p className="text-sm text-muted">{error}</p>
        </Section>
      )}

      {/*
        Belt and braces. Before this, the ONLY thing that rendered the body was
        `profile` being non-null; every other state fell through to a page
        showing nothing but the subtitle. Now an empty state is impossible:
        signed in + no profile => an explanation, never a blank canvas.
      */}
      {!loading && !error && !profile && isSignedIn && (
        <Section title="No profile yet">
          <p className="text-sm text-muted">
            You are signed in, but this account has no record on the server yet. That happens when
            a session was created before the account existed. Sign out and back in, and it will be
            created on first use.
          </p>
        </Section>
      )}

      {!loading && profile && (
        <>
          <Section title="You">
            <div className="flex flex-col items-center text-center">
              <Avatar imageUrl={imageUrl} name={displayName} size={88} />
              <p className="mt-3 text-base font-medium text-foreground">{displayName}</p>
              {profile.email && (
                <p className="text-xs text-muted mt-0.5 truncate max-w-full">{profile.email}</p>
              )}
              {profile.createdAt && (
                <p className="text-[11px] text-muted mt-1">
                  Member since {new Date(profile.createdAt).toLocaleDateString()}
                </p>
              )}
            </div>
            <p className="mt-4 text-xs text-muted leading-relaxed">
              Your picture comes from your sign-in provider — change it there and it updates here
              on your next sign-in.
            </p>
          </Section>

          <Section title="Rank">
            <RankCard rank={profile.rank} />
          </Section>

          <Section title="Stats">
            <div className="grid grid-cols-3 gap-x-4 gap-y-5">
              <Stat label="Points" value={profile.stats.pointsEarned} />
              <Stat label="Calls" value={profile.stats.calls} />
              <Stat label="Wins" value={profile.stats.wins} />
              <Stat label="Rounds" value={profile.stats.roundsPlayed} />
              <Stat label="Best call" value={profile.stats.bestCall} />
              <Stat
                label="Avg / call"
                value={
                  profile.stats.calls > 0
                    ? Math.round(profile.stats.pointsEarned / profile.stats.calls)
                    : 0
                }
              />
            </div>
          </Section>

          <Section title="Call history">
            {profile.history.length === 0 ? (
              <p className="text-sm text-muted">
                No scored calls yet. Points are awarded when a meeting ends, from the final
                leaderboard — you need at least 5 minutes in the room and one played round.
              </p>
            ) : (
              <ul className="divide-y divide-border">
                {profile.history.map((h) => (
                  <li key={h.id} className="flex items-center justify-between gap-3 py-2.5">
                    <div className="min-w-0">
                      <p className="text-sm text-foreground truncate">
                        {h.roomName || 'Untitled call'}
                      </p>
                      <p className="text-[11px] text-muted mt-0.5">
                        {placementLabel(h.place)} of {h.players} · {h.roundsPlayed} round
                        {h.roundsPlayed === 1 ? '' : 's'} ·{' '}
                        {new Date(h.createdAt).toLocaleDateString()}
                      </p>
                    </div>
                    <span
                      className={`text-sm font-semibold tabular-nums shrink-0 ${
                        h.points > 0 ? 'text-primary' : 'text-muted'
                      }`}
                    >
                      +{h.points}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section title="How points are earned">
            <p className="text-sm text-muted leading-relaxed">
              Every call ends with points for the people who played a round in it. Three things
              decide how many: where you finished, how many people were actually competing, and how
              many rounds were played. A private two-person room is worth a fraction of a full
              meeting — that is deliberate, so playing alone cannot buy a rank.
            </p>
            <p className="text-sm text-muted leading-relaxed mt-3">
              You never lose points. A quiet call costs you nothing but the time.
            </p>
          </Section>
        </>
      )}
    </DocsShell>
  );
}

function Avatar({ imageUrl, name, size }: { imageUrl?: string | null; name: string; size: number }) {
  const initials = useMemo(
    () =>
      name
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((p) => p[0]?.toUpperCase())
        .join(''),
    [name],
  );
  if (imageUrl) {
    return (
      <img
        src={imageUrl}
        alt=""
        width={size}
        height={size}
        className="rounded-full object-cover border border-border"
        style={{ width: size, height: size }}
      />
    );
  }
  return (
    <span
      className="rounded-full bg-primary/20 text-primary flex items-center justify-center border border-border font-semibold"
      style={{ width: size, height: size, fontSize: size / 2.8 }}
    >
      {initials || <FiUser size={size / 2.5} />}
    </span>
  );
}

function RankCard({ rank }: { rank: NonNullable<api.ProfileResponse['profile']>['rank'] }) {
  const pct = Math.round(rank.progress * 100);
  return (
    <div>
      <div className="flex items-end justify-between gap-3">
        <div>
          <p className="text-xl font-semibold leading-tight" style={{ color: rank.colour }}>
            {rank.label}
          </p>
          <p className="text-[11px] text-muted mt-0.5">
            {rank.nextTier ? `${rank.toNextTier} points to the next tier` : 'Top tier reached'}
          </p>
        </div>
        <p className="text-2xl font-bold tabular-nums text-foreground leading-none">
          {rank.points}
          <span className="text-[11px] font-normal text-muted ml-1">pts</span>
        </p>
      </div>

      <div
        className="mt-3 h-1.5 w-full rounded-full bg-bg-elevated overflow-hidden"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        aria-label={`Progress through ${rank.tierLabel}`}
      >
        <div
          className="h-full rounded-full transition-[width] duration-500"
          style={{ width: `${pct}%`, backgroundColor: rank.colour }}
        />
      </div>
      <div className="flex justify-between mt-1.5 text-[10px] text-muted tabular-nums">
        <span>
          {rank.pointsIntoTier} / {rank.pointsForTier}
        </span>
        <span>{rank.nextTier ? `${rank.toNextTier} to go` : '—'}</span>
      </div>
    </div>
  );
}

/**
 * A stat is a NUMBER over a LABEL — no card, no icon. Icons on six tiles made
 * the grid read as decoration; the number is the content, so it gets the
 * weight and everything else stays quiet.
 */
function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <div>
      <p className="text-xl font-semibold tabular-nums text-foreground leading-none">{value}</p>
      <p className="text-[11px] text-muted mt-1">{label}</p>
    </div>
  );
}

function placementLabel(place: number): string {
  const suffix =
    place % 100 >= 11 && place % 100 <= 13
      ? 'th'
      : place % 10 === 1
        ? 'st'
        : place % 10 === 2
          ? 'nd'
          : place % 10 === 3
            ? 'rd'
            : 'th';
  return `${place}${suffix}`;
}
