// Clerk provider wiring — CLIENT SIDE.
//
// The app must render EXACTLY as before when accounts are unconfigured. A fresh
// clone, the in-memory dev env, or any build without VITE_CLERK_PUBLISHABLE_KEY
// should boot to the normal guest experience — never a white screen, never a
// crash. That is why the provider is mounted conditionally rather than always.

import { useEffect, type ReactNode } from 'react';
import { ClerkProvider, useAuth } from '@clerk/react';
import { setTokenGetter } from '../lib/auth';

const PUBLISHABLE_KEY = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY as string | undefined;

/** True when this build has a publishable key, i.e. sign-in can be offered. */
export const clerkConfigured = Boolean(PUBLISHABLE_KEY);

/**
 * Base URL of the fully hosted Clerk sign-in page.
 *
 * WHY this exists: our <SignIn>/<SignUp> embeds are a shell around Clerk's
 * hosted component, so Clerk navigates out to its own domain immediately, and
 * the form visibly assembles itself (a lone email field, then the rest). The
 * hosted page has none of that, but it also cannot work until the Clerk
 * dashboard's Customization -> Paths point at /sign-in and /sign-up.
 *
 * So it is opt-in per environment: set VITE_CLERK_SIGNIN_URL in prod only.
 * Unset (dev, local) keeps the existing embedded flow untouched.
 */
const SIGNIN_URL = (import.meta.env.VITE_CLERK_SIGNIN_URL as string | undefined)?.replace(/\/$/, '');
const SIGNUP_URL = (import.meta.env.VITE_CLERK_SIGNUP_URL as string | undefined)?.replace(/\/$/, '');

/** True when this build should hand sign-in straight to Clerk's hosted page. */
export const hostedAuthConfigured = Boolean(SIGNIN_URL);

/**
 * Build the hosted URL for a mode, preserving the return destination.
 *
 * `afterAuth` is a hash path (`/home`), so it is passed through `redirect_url`
 * as an absolute URL back into this app — Clerk needs an origin to return to.
 */
export function hostedAuthUrl(mode: 'signin' | 'signup', afterAuth = '/home'): string {
  const base = mode === 'signup' ? SIGNUP_URL ?? SIGNIN_URL! : SIGNIN_URL!;
  const back = `${window.location.origin}${window.location.pathname}#${afterAuth}`;
  const sep = base.includes('?') ? '&' : '?';
  return `${base}${sep}redirect_url=${encodeURIComponent(back)}`;
}

/**
 * Registers Clerk's token getter with the framework-free `api.ts` layer.
 *
 * Must live INSIDE the provider (needs `useAuth`). Fetched via the callback
 * rather than read once, because Clerk session tokens are short-lived.
 */
function TokenBridge() {
  const { getToken } = useAuth();
  useEffect(() => {
    setTokenGetter(() => getToken());
    return () => setTokenGetter(null);
  }, [getToken]);
  return null;
}

/**
 * Wrap the app in a ClerkProvider ONLY when configured.
 *
 * `afterSignOutUrl` returns the user to the lobby. No router is used by this
 * app (it switches views on state), so a full reload is the correct reset.
 */
export function AccountsProvider({ children }: { children: ReactNode }) {
  if (!clerkConfigured) return <>{children}</>;
  return (
    <ClerkProvider
      publishableKey={PUBLISHABLE_KEY}
      afterSignOutUrl="/"
      /*
       * NOTE: do NOT set prefetchUI={false} here.
       *
       * It looks like an obvious win — Clerk fetches clerk.browser.js (~325 KB)
       * then ui.browser.js (~147 KB), and skipping the second would halve the
       * cost for guests. It is not lazy, though: <SignIn>/<SignUp> call
       * mountSignUp/mountSignIn, which assert the UI chunk is already present
       * and THROW if it is not:
       *
       *   Error: Clerk was not loaded with Ui components
       *
       * Verified by trying it. prefetchUI is a preload hint, not a lazy-load
       * switch. The applicable saving is the preconnect in index.html, which
       * removes the TLS handshake without changing what gets loaded.
       */
    >
      <TokenBridge />
      {children}
    </ClerkProvider>
  );
}
