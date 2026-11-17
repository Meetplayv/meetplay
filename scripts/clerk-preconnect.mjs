// Inject <link rel="preconnect"/dns-prefetch> for Clerk's frontend-API host
// into index.html at build time.
//
// WHY this exists:
//
// Clerk's browser SDK is fetched in two sequential steps — clerk.browser.js,
// then ui.browser.js — and the library only starts discovering them after
// React has mounted ClerkProvider. Until then the browser has not even done a
// DNS lookup for the Clerk host, so the sign-in form sits empty for seconds
// while a cold TCP + TLS handshake happens.
//
// preconnect resolves DNS, opens TCP, and completes TLS as early as the
// browser allows, in parallel with the app bundle. It downloads and executes
// nothing, so it cannot delay first paint.
//
// The host is derived from the SAME publishable key the app uses
// (pk_test_<base64(frontendApi + '$')>) rather than being hard-coded, so dev
// and prod each get their own correct host. No key -> no tags, and keyless
// builds stay byte-identical.
//
// Runs as a Vite plugin at buildStart and rewrites the marker comment
// /* CLERK_PRECONNECT */ in index.html. The marker is retained so repeated
// builds in the same process stay idempotent.

import fs from 'node:fs';
import path from 'node:path';

const MARKER = '<!-- CLERK_PRECONNECT -->';

/**
 * Decode Clerk's publishable key into its frontend-API host.
 * Returns '' when the key is missing or unparseable.
 */
export function frontendApiFromKey(key) {
  const k = (key ?? '').trim();
  if (!k) return '';
  const body = k.replace(/^pk_(test|live)_/, '');
  if (!body || body === k) return '';
  try {
    const decoded = Buffer.from(body, 'base64').toString('utf8');
    const host = decoded.replace(/\$$/, '').trim();
    return /^[a-z0-9.-]+$/i.test(host) ? host : '';
  } catch {
    return '';
  }
}

export function buildPreconnectTags(host) {
  if (!host) return '';
  // crossorigin on preconnect matches how Clerk fetches its scripts
  // (crossOrigin: 'anonymous'); an opaque preconnect would be discarded and
  // waste the handshake we just paid for.
  return [
    `<link rel="preconnect" href="https://${host}" crossorigin />`,
    `<link rel="dns-prefetch" href="https://${host}" />`,
  ].join('\n    ');
}

export default function clerkPreconnect() {
  let root = process.cwd();
  let resolvedKey = '';
  return {
    name: 'clerk-preconnect',
    // `env` is called before buildStart and receives the values Vite resolved
    // from .env / .env.[mode] / process.env. Capturing the key here is the only
    // reliable source: `vite build --mode dev` loads .env.dev into the bundle
    // but leaves process.env untouched.
    config(_config, env) {
      resolvedKey =
        env?.VITE_CLERK_PUBLISHABLE_KEY ??
        process.env.VITE_CLERK_PUBLISHABLE_KEY ??
        process.env.CLERK_PUBLISHABLE_KEY ??
        '';
    },
    configResolved(config) {
      root = config.root ?? root;
    },
    buildStart() {
      const host = frontendApiFromKey(resolvedKey);
      const file = path.join(root, 'index.html');
      let html;
      try {
        html = fs.readFileSync(file, 'utf8');
      } catch {
        return;
      }

      // Collapse any previously injected tags back to the bare marker so this
      // is idempotent across rebuilds and across dev/server restarts.
      const collapsed = html.replace(
        /<!-- CLERK_PRECONNECT -->(?:\s*<link rel="(?:preconnect|dns-prefetch)"[^>]*>)*/,
        MARKER,
      );

      const next = collapsed.replace(MARKER, `${MARKER}\n    ${buildPreconnectTags(host)}`.trimEnd());
      if (next !== html) fs.writeFileSync(file, next, 'utf8');
    },
  };
}
