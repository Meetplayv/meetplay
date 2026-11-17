// RecentPage — what you were just in.
//
// The rail had a "Recent" item that did nothing. This is the page behind it.
//
// Two sources, deliberately kept separate rather than merged into one fake
// list:
//
//   1. ROOMS you own (GET /api/rooms) — everything you created, active or
//      ended, newest first. This is the one people actually come back for:
//      "where is that room from Tuesday?"
//   2. CALLS you scored in (GET /api/me/profile -> history) — the point awards
//      that already power the profile page. These carry the score, which a room
//      row does not.
//
// They are not the same set: you can own a room you never scored in, and you
// can score in someone else's room. Showing them as two sections keeps each
// one honest instead of inventing a merged shape the data cannot support.
//
// Guests get a plain explanation, not an empty page: both endpoints are
// auth-based, so with no account there is genuinely nothing to list.

import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { FiVideo, FiClock, FiChevronRight, FiList, FiTrendingUp } from 'react-icons/fi';
import * as api from '../lib/api';
import ThemeToggle from './ThemeToggle';
import AccountMenu from './AccountMenu';
import { clerkConfigured } from './AccountsProvider';

/** "3 minutes ago" / "yesterday" / "12 Nov" — no date library for one line. */
function relativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return '';
  const diffMs = Date.now() - then;
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

function placementLabel(place: number): string {
  if (place === 1) return '1st';
  if (place === 2) return '2nd';
  if (place === 3) return '3rd';
  return `${place}th`;
}

export default function RecentPage() {
  const navigate = useNavigate();
  const [rooms, setRooms] = useState<api.MyRoom[] | null>(null);
  const [profile, setProfile] = useState<api.ProfileResponse['profile'] | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    Promise.allSettled([api.listMyRooms(), api.getProfile()])
      .then(([roomsRes, profileRes]) => {
        if (!alive) return;
        // Each source fails independently: a guest gets [] from rooms and null
        // from profile, and neither should blank the other section.
        setRooms(roomsRes.status === 'fulfilled' ? roomsRes.value : []);
        setProfile(profileRes.status === 'fulfilled' ? (profileRes.value.profile ?? null) : null);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const history = useMemo(() => profile?.history ?? [], [profile]);
  const signedIn = Boolean(profile);
  // Same object the profile page renders, from the same endpoint, derived
  // server-side from the ledger sum. Two surfaces, one source of truth.
  const rank = profile?.rank ?? null;

  const activeRooms = rooms?.filter((r) => r.state === 'active') ?? [];
  const endedRooms = rooms?.filter((r) => r.state !== 'active') ?? [];

  return (
    <div className="min-h-screen bg-bg-base flex">
      {/* ---- Left rail: same shape as HomePage so navigation feels static ---- */}
      <aside className="hidden md:flex w-60 flex-col border-r border-border bg-bg-surface/40 px-3 py-5 gap-1">
        <button
          onClick={() => navigate('/')}
          className="flex items-center gap-2.5 px-3 py-2 mb-4 cursor-pointer"
        >
          <span className="flex items-center justify-center w-9 h-9 rounded-xl bg-primary/20">
            <FiVideo className="w-5 h-5 text-primary" />
          </span>
          <span className="font-heading font-bold text-foreground text-[15px]">MeetPlay</span>
        </button>

        <RailItem icon={<FiList />} label="Rooms" onClick={() => navigate('/')} muted />
        <RailItem icon={<FiClock />} label="Recent" active onClick={() => navigate('/recent')} />
      </aside>

      <main className="flex-1 min-w-0">
        <header className="flex items-center justify-between px-5 md:px-8 h-16 border-b border-border">
          <div className="flex items-center gap-2.5 md:hidden">
            <span className="flex items-center justify-center w-8 h-8 rounded-lg bg-primary/20">
              <FiVideo className="w-4 h-4 text-primary" />
            </span>
            <span className="font-heading font-bold text-foreground text-sm">MeetPlay</span>
          </div>
          <div className="hidden md:block" />
          <div className="flex items-center gap-2">
            {clerkConfigured && <AccountMenu />}
            <ThemeToggle />
          </div>
        </header>

        <div className="max-w-2xl mx-auto px-5 md:px-8 py-10 md:py-14">
          <h1 className="font-heading text-2xl md:text-[28px] font-bold text-foreground">Recent</h1>
          <p className="text-sm text-muted mt-1.5">
            Rooms you've made and calls you've scored in, newest first.
          </p>

          {/* ---- Rank strip: identical numbers to /profile, same response ---- */}
          {rank && (
            <div className="mt-6 rounded-xl border border-border bg-bg-surface px-4 py-3.5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="text-lg leading-none shrink-0" aria-hidden>
                    {rank.emoji}
                  </span>
                  <div className="min-w-0">
                    <p
                      className="text-sm font-semibold leading-tight truncate"
                      style={{ color: rank.colour }}
                    >
                      {rank.label}
                    </p>
                    <p className="text-[11px] text-muted mt-0.5 truncate">
                      {rank.nextTier
                        ? `${rank.toNextTier} points to the next tier`
                        : 'Top tier reached'}
                    </p>
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <p className="text-lg font-bold tabular-nums text-foreground leading-none">
                    {rank.points}
                    <span className="text-[11px] font-normal text-muted ml-1">pts</span>
                  </p>
                  <button
                    onClick={() => navigate('/profile')}
                    className="mt-1 inline-flex items-center gap-1 text-[10px] text-muted hover:text-foreground transition-colors cursor-pointer"
                  >
                    <FiTrendingUp className="w-3 h-3" />
                    Full profile
                  </button>
                </div>
              </div>
              <div
                className="mt-3 h-1.5 w-full rounded-full bg-bg-elevated overflow-hidden"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(rank.progress * 100)}
                aria-label={`Progress through ${rank.tierLabel}`}
              >
                <div
                  className="h-full rounded-full transition-[width] duration-500"
                  style={{ width: `${Math.round(rank.progress * 100)}%`, backgroundColor: rank.colour }}
                />
              </div>
            </div>
          )}

          {loading && (
            <p className="mt-8 text-sm text-muted">
              Loading…
            </p>
          )}

          {!loading && !signedIn && (
            <div className="mt-8 rounded-2xl border border-border bg-bg-surface p-5">
              <p className="text-sm text-foreground">Recent calls need an account.</p>
              <p className="text-sm text-muted mt-1.5">
                Rooms and calls are linked to whoever made them, so there is nothing to list while
                you're signed out. You can still create and join rooms from the rooms page.
              </p>
              {clerkConfigured && (
                <button
                  onClick={() => navigate('/signin')}
                  className="mt-4 inline-flex items-center gap-2 px-4 py-2.5 bg-primary hover:bg-primary-hover text-on-primary font-medium rounded-xl transition-colors cursor-pointer text-sm"
                >
                  Sign in
                </button>
              )}
            </div>
          )}

          {!loading && signedIn && rooms && rooms.length === 0 && history.length === 0 && (
            <div className="mt-8 rounded-2xl border border-border bg-bg-surface p-5">
              <p className="text-sm text-foreground">Nothing here yet.</p>
              <p className="text-sm text-muted mt-1.5">
                Create a room and it will show up here. Calls appear once a meeting ends and points
                are awarded.
              </p>
              <button
                onClick={() => navigate('/')}
                className="mt-4 inline-flex items-center gap-2 px-4 py-2.5 bg-primary hover:bg-primary-hover text-on-primary font-medium rounded-xl transition-colors cursor-pointer text-sm"
              >
                Create a room
              </button>
            </div>
          )}

          {/* ---- Rooms you own ---- */}
          {activeRooms.length > 0 && (
            <section className="mt-9">
              <h2 className="font-heading text-sm font-semibold text-foreground mb-2.5">
                Still open
              </h2>
              <ul className="divide-y divide-border rounded-xl border border-border bg-bg-surface overflow-hidden">
                {activeRooms.map((r) => (
                  <RoomRow key={r.id} room={r} onOpen={() => navigate(`/join/${r.id}`)} />
                ))}
              </ul>
            </section>
          )}

          {endedRooms.length > 0 && (
            <section className="mt-8">
              <h2 className="font-heading text-sm font-semibold text-foreground mb-2.5">
                Ended
              </h2>
              <ul className="divide-y divide-border rounded-xl border border-border bg-bg-surface overflow-hidden">
                {endedRooms.map((r) => (
                  <RoomRow key={r.id} room={r} onOpen={() => navigate(`/recap/${r.id}`)} ended />
                ))}
              </ul>
            </section>
          )}

          {/* ---- Calls you scored in ---- */}
          {history.length > 0 && (
            <section className="mt-8">
              <h2 className="font-heading text-sm font-semibold text-foreground mb-2.5">
                Calls you scored in
              </h2>
              <ul className="divide-y divide-border rounded-xl border border-border bg-bg-surface overflow-hidden">
                {history.map((h) => (
                  <li key={h.id} className="flex items-center gap-3 px-4 py-3">
                    <span className="flex items-center justify-center w-8 h-8 rounded-lg bg-primary/10 shrink-0">
                      <FiClock className="w-3.5 h-3.5 text-primary" />
                    </span>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm text-foreground truncate">
                        {h.roomName || 'Untitled call'}
                      </p>
                      <p className="text-[11px] text-muted truncate">
                        {placementLabel(h.place)} of {h.players} · {h.roundsPlayed} round
                        {h.roundsPlayed === 1 ? '' : 's'} · {relativeTime(h.createdAt)}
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
            </section>
          )}
        </div>
      </main>
    </div>
  );
}

function RoomRow({
  room,
  onOpen,
  ended,
}: {
  room: api.MyRoom;
  onOpen: () => void;
  ended?: boolean;
}) {
  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <span className="flex items-center justify-center w-8 h-8 rounded-lg bg-primary/10 shrink-0">
        <FiVideo className="w-3.5 h-3.5 text-primary" />
      </span>
      <button onClick={onOpen} className="flex-1 min-w-0 text-left cursor-pointer">
        <span className="block text-sm text-foreground truncate">
          {room.name?.trim() || 'Untitled room'}
        </span>
        <span className="block text-[11px] text-muted truncate">
          {ended ? 'Ended' : 'Active'} · {relativeTime(room.createdAt)}
          {room.hasPassword ? ' · password' : ''}
        </span>
      </button>
      <FiChevronRight className="w-4 h-4 text-muted shrink-0" />
    </li>
  );
}

function RailItem({
  icon,
  label,
  active,
  muted,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  active?: boolean;
  muted?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`flex items-center gap-2.5 px-3 py-2 rounded-xl text-sm transition-colors cursor-pointer ${
        active
          ? 'bg-primary/15 text-foreground font-medium'
          : muted
            ? 'text-muted hover:text-foreground hover:bg-bg-elevated'
            : 'text-foreground hover:bg-bg-elevated'
      }`}
    >
      <span className="w-4 h-4 flex items-center justify-center">{icon}</span>
      {label}
    </button>
  );
}
