// Account menu for the lobby — CLIENT SIDE.
//
// Renders the visitor's account state in the lobby corner, beside the theme
// toggle. Two hard rules, both from `README.md` decision #5:
//
//  1. GUESTS SEE NOTHING INTRUSIVE. Signed out, this is a single quiet
//     "Sign in" button. It never blocks creating or joining a room, and it is
//     absent entirely when the module has no publishable key.
//
//  2. ACCOUNTS NEVER GATE A JOIN. Sign-in is an optional upgrade for people who
//     want their rooms tied to an account; a guest with just a display name is
//     the primary path, not a fallback.
//
// `useUser` must run INSIDE ClerkProvider, so this component is only rendered
// when accounts are configured (see AccountsProvider). Rendering it without a
// provider throws.

import { useEffect } from 'react';
import { useClerk, useUser } from '@clerk/react';
import { useNavigate } from 'react-router-dom';
import { FiUser, FiLogOut } from 'react-icons/fi';
import { hostedAuthConfigured, hostedAuthUrl } from './AccountsProvider';

/** Tell the server "I'm signed in" so it can materialise the local users row. */
async function syncWithServer(): Promise<void> {
  try {
    await fetch('/api/me', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  } catch {
    // A failed sync is not fatal: the row is created lazily on the next
    // authenticated request (e.g. room create). Never surface this to the user.
  }
}

function SignedInMenu({ name, imageUrl, email }: { name: string; imageUrl?: string; email?: string }) {
  const { signOut } = useClerk();
  const navigate = useNavigate();
  const initial = (name.trim()[0] ?? '').toUpperCase();

  // GEOMETRY IS DELIBERATE — do not add the display name here.
  //
  // The name used to live in this chip, which made the control's width depend
  // on text length: a long name pushed the row wider than the theme toggle and
  // the avatar ended up sitting above the other icons. The name now lives on
  // /profile. Every box below is a fixed 28px square, so the three controls
  // share one centre line for any account, in any header.
  return (
    <div className="flex items-center gap-2 shrink-0">
      <button
        onClick={() => navigate('/profile')}
        aria-label="Open your profile"
        title={email ?? name}
        className="relative w-7 h-7 shrink-0 aspect-square rounded-full overflow-hidden bg-bg-surface border border-border hover:border-primary/60 transition-colors cursor-pointer"
      >
        {imageUrl ? (
          // inset-0 + absolute: the picture fills the circle and can never
          // resize it, even before the image has intrinsic dimensions.
          <img
            src={imageUrl}
            alt=""
            referrerPolicy="no-referrer"
            className="absolute inset-0 w-full h-full object-cover"
          />
        ) : initial ? (
          <span className="absolute inset-0 flex items-center justify-center text-[11px] font-semibold leading-none bg-primary/20 text-primary">
            {initial}
          </span>
        ) : (
          <span className="absolute inset-0 flex items-center justify-center text-muted">
            <FiUser className="w-3.5 h-3.5" />
          </span>
        )}
      </button>
      <button
        onClick={() => signOut()}
        aria-label={email ? `Sign out ${email}` : 'Sign out'}
        title="Sign out"
        className="flex items-center justify-center w-7 h-7 shrink-0 aspect-square rounded-full bg-bg-surface border border-border hover:bg-bg-elevated transition-colors cursor-pointer text-muted"
      >
        <FiLogOut className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

export function SignedOutButton() {
  const navigate = useNavigate();

  // When a hosted Clerk page is configured, go straight there. The embedded
  // /signin route stays in place for environments that have not opted in.
  const go = (mode: 'signin' | 'signup') => {
    if (hostedAuthConfigured) {
      window.location.assign(hostedAuthUrl(mode));
      return;
    }
    navigate(mode === 'signup' ? '/signin?mode=signup' : '/signin');
  };

  return (
    <div className="flex items-center gap-1.5">
      <button
        onClick={() => go('signin')}
        className="px-3 py-1.5 rounded-full bg-bg-surface border border-border hover:bg-bg-elevated transition-colors cursor-pointer text-xs font-medium text-foreground"
      >
        Sign in
      </button>
      <button
        onClick={() => go('signup')}
        className="px-3 py-1.5 rounded-full bg-primary text-white hover:opacity-90 transition-opacity cursor-pointer text-xs font-medium"
      >
        Sign up
      </button>
    </div>
  );
}

export default function AccountMenu() {
  const { isLoaded, isSignedIn, user } = useUser();

  // Once a session exists, tell the server so the users row is materialised
  // before any room is created. Runs on sign-in, not on every render.
  useEffect(() => {
    if (isLoaded && isSignedIn) void syncWithServer();
  }, [isLoaded, isSignedIn]);

  // Render nothing until Clerk has resolved, so the button doesn't flash
  // "Sign in" for someone who is already signed in.
  if (!isLoaded) return null;

  if (!isSignedIn || !user) return <SignedOutButton />;

  const name =
    [user.firstName, user.lastName].filter(Boolean).join(' ') || user.username || 'Account';
  return (
    <SignedInMenu
      name={name}
      imageUrl={user.imageUrl}
      email={user.primaryEmailAddress?.emailAddress}
    />
  );
}

