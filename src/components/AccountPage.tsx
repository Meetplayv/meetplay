// Account management page.
//
// This is the "account" half of the account story: who you are signed in as,
// what is linked to the account, and how to leave. Deliberately practical —
// Clerk owns the credential forms (sign in, sign up, email verification,
// password reset), and this page owns the state that is OURS: the local user
// row and the rooms attached to it.
//
// Guests can reach this page too. They see what an account would add rather
// than a locked door, matching the rule that accounts never gate the product.

import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useClerk, useUser } from '@clerk/react';
import { FiLogOut, FiUser, FiVideo, FiCheck } from 'react-icons/fi';
import DocsShell, { Section, CodeBlock } from './DocsShell';
import { clerkConfigured } from './AccountsProvider';
import * as api from '../lib/api';

interface MeResponse {
  enabled: boolean;
  authenticated: boolean;
  user: { id: string; clerkUserId: string; name: string; email: string; imageUrl?: string } | null;
}

export default function AccountPage() {
  if (!clerkConfigured) {
    return (
      <DocsShell title="Account" subtitle="Accounts are not configured on this deployment.">
        <Section title="Guest mode">
          <p>
            This build has no Clerk publishable key, so sign-in is turned off entirely. Everything
            in MeetPlay works as a guest — you just cannot attach rooms to an account.
          </p>
        </Section>
      </DocsShell>
    );
  }
  return <ConfiguredAccountPage />;
}

function ConfiguredAccountPage() {
  const navigate = useNavigate();
  const { isLoaded, isSignedIn, user } = useUser();
  const { signOut } = useClerk();

  const [me, setMe] = useState<MeResponse | null>(null);
  const [rooms, setRooms] = useState<api.MyRoom[] | null>(null);
  const [busy, setBusy] = useState(false);

  // Ask the server who it thinks we are. GET is read-only, so this cannot
  // create a user row as a side effect of viewing the page.
  useEffect(() => {
    let alive = true;
    api
      .getMe()
      .then((r) => alive && setMe(r as MeResponse))
      .catch(() => alive && setMe(null));
    return () => {
      alive = false;
    };
  }, [isSignedIn]);

  // Rooms owned by this account. Only meaningful when signed in; guests get an
  // empty list rather than an error.
  useEffect(() => {
    if (!isSignedIn) {
      setRooms([]);
      return;
    }
    let alive = true;
    api
      .listMyRooms()
      .then((r) => alive && setRooms(r))
      .catch(() => alive && setRooms([]));
    return () => {
      alive = false;
    };
  }, [isSignedIn]);

  if (!isLoaded) {
    return (
      <DocsShell title="Account">
        <p className="text-sm text-muted">Loading your account…</p>
      </DocsShell>
    );
  }

  if (!isSignedIn || !user) {
    return (
      <DocsShell
        title="Account"
        subtitle="You are browsing as a guest. Everything works — an account just keeps your rooms together."
      >
        <Section title="What an account adds">
          <p>
            Rooms you create are linked to you, so you can find them again on any device. That is
            the whole list; nothing else is gated behind sign-in.
          </p>
        </Section>

        <Section title="Create one">
          <p>Sign up with an email address, or sign in if you already have an account.</p>
          <div className="flex flex-wrap gap-2 mt-3">
            <button
              onClick={() => navigate('/signin?mode=signup')}
              className="px-4 py-2 rounded-full bg-primary text-white text-sm font-medium hover:opacity-90 transition-opacity cursor-pointer"
            >
              Sign up
            </button>
            <button
              onClick={() => navigate('/signin')}
              className="px-4 py-2 rounded-full bg-bg-surface border border-border text-sm font-medium text-foreground hover:bg-bg-elevated transition-colors cursor-pointer"
            >
              Sign in
            </button>
            <button
              onClick={() => navigate('/')}
              className="px-4 py-2 rounded-full text-sm font-medium text-muted hover:text-foreground transition-colors cursor-pointer"
            >
              Keep using MeetPlay as a guest
            </button>
          </div>
        </Section>
      </DocsShell>
    );
  }

  const name =
    [user.firstName, user.lastName].filter(Boolean).join(' ') || user.username || 'Account';
  const email = user.primaryEmailAddress?.emailAddress ?? '';

  const handleSignOut = async () => {
    setBusy(true);
    try {
      await signOut();
      navigate('/', { replace: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <DocsShell title="Account" subtitle="Your profile, and the rooms linked to it.">
      <Section title="Signed in as">
        <div className="flex items-center gap-3 rounded-xl border border-border bg-bg-surface p-4">
          {user.imageUrl ? (
            <img src={user.imageUrl} alt="" className="w-11 h-11 rounded-full object-cover" />
          ) : (
            <span className="w-11 h-11 rounded-full bg-primary/20 text-primary flex items-center justify-center">
              <FiUser className="w-5 h-5" />
            </span>
          )}
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground truncate">{name}</p>
            {email && <p className="text-xs text-muted truncate">{email}</p>}
          </div>
        </div>
      </Section>

      <Section title="Server identity">
        <p>
          The server keeps its own row for you, so rooms can be attributed without trusting a name
          on the client. This is what it currently reports:
        </p>
        {me?.authenticated && me.user ? (
          <CodeBlock>{`user id      ${me.user.id}
clerk user   ${me.user.clerkUserId}
name         ${me.user.name || '—'}
email        ${me.user.email || '—'}`}</CodeBlock>
        ) : (
          <p className="text-xs text-muted">
            Not confirmed yet. Your local row is created the first time an authenticated request is
            made — create a room and it appears here.
          </p>
        )}
      </Section>

      <Section title="Your rooms">
        {rooms === null ? (
          <p className="text-xs text-muted">Loading…</p>
        ) : rooms.length === 0 ? (
          <p className="text-xs text-muted">
            No rooms linked to this account yet. Rooms you create while signed in show up here.
          </p>
        ) : (
          <ul className="space-y-2">
            {rooms.map((r) => (
              <li
                key={r.id}
                className="flex items-center justify-between gap-3 rounded-lg border border-border bg-bg-surface px-3.5 py-2.5"
              >
                <div className="min-w-0 flex items-center gap-2.5">
                  <FiVideo className="w-4 h-4 text-muted shrink-0" />
                  <span className="text-sm text-foreground truncate">{r.name || 'Untitled room'}</span>
                  {r.hasPassword && (
                    <span className="text-[10px] text-muted border border-border rounded px-1.5 py-0.5 shrink-0">
                      password
                    </span>
                  )}
                </div>
                <button
                  onClick={() => navigate(`/join/${r.id}`)}
                  className="text-xs text-primary hover:underline shrink-0 cursor-pointer"
                >
                  Open
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Sign out">
        <p>
          Signing out returns you to the landing page. Your rooms keep their link to the account, so
          signing back in restores this list.
        </p>
        <button
          onClick={handleSignOut}
          disabled={busy}
          className="mt-3 inline-flex items-center gap-2 px-4 py-2 rounded-full bg-bg-surface border border-border text-sm font-medium text-foreground hover:bg-bg-elevated transition-colors cursor-pointer disabled:opacity-50"
        >
          <FiLogOut className="w-4 h-4 text-muted" />
          {busy ? 'Signing out…' : 'Sign out'}
        </button>
      </Section>

      <Section title="What this page calls">
        <CodeBlock>{`GET  /api/me       identity, read-only
POST /api/me       create/refresh the local row after sign-in
GET  /api/rooms    rooms owned by the signed-in account`}</CodeBlock>
        <p className="flex items-start gap-2 text-xs">
          <FiCheck className="w-3.5 h-3.5 mt-0.5 text-primary shrink-0" />
          The read path never writes, so simply visiting this page cannot create data.
        </p>
      </Section>
    </DocsShell>
  );
}
