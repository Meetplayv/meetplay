// Build the frontend, loading the RIGHT env file.
//
// WHY this wrapper exists:
//
// `vite build` reads .env / .env.local / .env.[mode], where mode defaults to
// "production". This project keeps local keys in `.env.dev`, so a bare build
// silently produced a bundle with no Clerk key: no sign-in buttons, and the
// landing page could never route to the sign-in page. Nothing errored; the
// feature just quietly vanished. That failure cost an entire debugging
// session, so the build now states which env it is loading.
//
// Usage:
//   npm run build            -> production build, reads .env
//   npm run build -- --dev   -> local build, reads .env.dev
//
// The chosen file is loaded into process.env BEFORE vite starts, so both
// import.meta.env (the bundle) and plugins (like clerk-preconnect) see the
// same values. Leaving it to Vite alone is what caused the divergence.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dev = process.argv.includes('--dev');
const envFile = dev ? '.env.dev' : '.env';
const mode = dev ? 'dev' : 'production';

const envPath = path.resolve(process.cwd(), envFile);
if (!fs.existsSync(envPath)) {
  console.error(`[build] ${envFile} not found - building with no local env.`);
} else {
  // Minimal .env parser: no dependency, no surprises. Values are applied only
  // when not already set, so a CI-provided variable always wins over the file.
  let loaded = 0;
  for (const raw of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const name = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[name] === undefined) {
      process.env[name] = value;
      loaded++;
    }
  }
  console.log(`[build] loaded ${loaded} var(s) from ${envFile}`);
}

const clerkKey =
  process.env.VITE_CLERK_PUBLISHABLE_KEY ?? process.env.CLERK_PUBLISHABLE_KEY ?? '';
console.log(
  `[build] mode=${mode}  accounts=${clerkKey ? 'ON (' + clerkKey.slice(0, 8) + '...)' : 'OFF (no publishable key)'}`,
);
if (!clerkKey) {
  console.log('[build] sign-in will NOT appear in this bundle. Pass --dev to use .env.dev.');
}

// Spawn Vite's own entry point on Node directly.
//
// `npx.cmd` cannot be spawned with shell:false on Windows (EINVAL) and npx
// would re-resolve the package anyway. Going straight to the JS entry is one
// less moving part and identical on every platform.
const viteBin = fileURLToPath(new URL('../node_modules/vite/bin/vite.js', import.meta.url));
const child = spawn(
  process.execPath,
  [viteBin, 'build', '--mode', mode],
  { stdio: 'inherit', env: process.env, shell: false },
);
child.on('exit', (code) => process.exit(code ?? 0));
