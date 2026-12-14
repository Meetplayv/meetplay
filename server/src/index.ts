import Fastify from 'fastify';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import fastifyStatic from '@fastify/static';
import rateLimit from '@fastify/rate-limit';
import path from 'node:path';
import fs from 'node:fs';
import { roomsRoutes } from './routes/rooms.js';
import { recapRoutes } from './routes/recap.js';
import { livekitRoutes } from './routes/livekit.js';
import { sttRoutes } from './routes/stt.js';
import { meRoutes } from './routes/me.js';
import { feedbackRoutes } from './routes/feedback.js';
import { adminRoutes } from './routes/admin.js';
import { seedFirstOwner } from './admin/auth.js';
import { wsHandler } from './ws/handler.js';
import { runMigrations } from './db/migrate.js';
import { pingDb } from './db/queries.js';
import { startRoomCleanup } from './cleanup.js';
import { buildCsp, clerkOrigin, themeScriptHashes } from './csp.js';
import { loadConfig } from './config.js';

// `trustProxy` is REQUIRED behind Railway/Render/Fly, and not for tidiness.
//
// Every request arrives from the platform's reverse proxy, so the socket peer is
// the proxy, not the user. With trustProxy off, `req.ip` is that one proxy
// address for every visitor on earth -- which does not merely make the rate
// limiter coarse, it makes it useless: probe traffic from a single machine was
// observed landing on several different counters (`remaining` rising from 7
// back to 9 mid-sweep), because a pool of proxy nodes was terminating the
// connections. No counter ever reached its limit, so the limits never fired.
//
// Turning it on makes Fastify resolve `req.ip` from X-Forwarded-For (which the
// platform sets) and the right-most untrusted hop, so each real client gets its
// own bucket. This is safe ONLY because a trusted proxy always front-runs us;
// if the process were ever exposed directly, clients could spoof the header.
// That is the deployment this app is built for (see Dockerfile / railway.json).
const app = Fastify({
  logger: true,
  trustProxy: true,
});

// Security headers on every response.
//
// The CSP is built once at boot from the real configuration (see csp.ts for the
// per-directive rationale): LiveKit's host comes from LIVEKIT_URL and the
// recording bucket from S3_PUBLIC_BASE_URL / R2_PUBLIC_BASE_URL, so the policy
// names them exactly instead of allowing the whole `https:` scheme.
//
// Config is read defensively: a deploy missing LIVEKIT_URL should still boot
// (the rooms routes fail with their own clear error) rather than crash in a
// module-level import.
let CSP: string;
// Read once, at module level, so the rate-limit registration below sees the
// same values as the CSP/route code. The try/catch only guards CSP building:
// loadConfig itself never throws, it falls back to defaults.
const bootCfg = loadConfig();
try {
  const cfg = bootCfg;
  // The theme script and the old-browser gate are inline and must run before
  // the app boots, so they are allowed by hash. The hashes are taken from the
  // HTML we actually serve, which is the only way they cannot drift out of
  // step with the scripts themselves. Every inline script is pinned — see the
  // note in csp.ts on why one hash is not enough.
  const staticDirForCsp = process.env.STATIC_DIR ?? path.resolve(process.cwd(), 'dist');
  let themeHashes: string[] = [];
  try {
    const html = fs.readFileSync(path.join(staticDirForCsp, 'index.html'), 'utf8');
    themeHashes = themeScriptHashes(html);
  } catch {
    // No built HTML (API-only boot): nothing inline to allow.
  }
  CSP = buildCsp({
    livekitUrl: cfg.livekitUrl,
    recordingBaseUrl: cfg.recordingS3?.publicBaseUrl ?? '',
    clerkPublishableKey: process.env.CLERK_PUBLISHABLE_KEY ?? process.env.VITE_CLERK_PUBLISHABLE_KEY,
    themeScriptHashes: themeHashes,
  });
  if (!cfg.livekitUrl) {
    app.log.warn('[csp] LIVEKIT_URL is not set — connect-src will allow same-origin only; calls will fail');
  }
  app.log.info(`[csp] theme script ${themeHashes.length} hash(es); Clerk ${clerkOrigin(process.env.CLERK_PUBLISHABLE_KEY ?? process.env.VITE_CLERK_PUBLISHABLE_KEY ?? '').length ? 'origin allowed' : 'not configured'}`);
} catch (e) {
  app.log.error({ err: e }, '[csp] config load failed — falling back to same-origin policy');
  CSP = buildCsp({ livekitUrl: '', recordingBaseUrl: '' });
}

// Permissions-Policy keeps camera/mic/screen-share for ourselves (the product
// needs them) and switches off everything the app never asks for.
app.addHook('onSend', async (_req, reply) => {
  reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('X-Frame-Options', 'DENY');
  reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  reply.header('Content-Security-Policy', CSP);
  reply.header(
    'Permissions-Policy',
    'camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=()',
  );
});
const USE_MEMORY = !process.env.DATABASE_URL || process.env.USE_MEMORY_DB === '1';

if (!USE_MEMORY) {
  // Production / docker: connect to real Postgres. Shared pool config (TLS
  // for managed providers, small pool for pooler-backed databases).
  const { createPool } = await import('./db/pool.js');
  const pool = createPool();
  app.decorate('pg', { pool });
}

// CORS: auth is Bearer-token (not cookies), so the practical risk of a
// permissive policy is lower — but reflecting ANY origin still lets a
// malicious page make authenticated-looking requests if a token ever leaks
// (XSS elsewhere, screenshots, etc.).
//   - CORS_ORIGINS set -> allow exactly those origins (comma-separated).
//   - otherwise in production -> deny all cross-origin (same-origin only;
//     the app is served from the same host).
//   - local dev -> still same-origin via the Vite proxy, so deny-all is safe
//     and correct there too.
const corsOrigins = (process.env.CORS_ORIGINS ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
await app.register(cors, {
  origin: corsOrigins.length > 0 ? corsOrigins : false,
});
await app.register(websocket);

// Rate limit all REST APIs (privacy/security NFR). The global value is a blunt
// backstop -- per-IP, 120 req/min: it protects the process, not the expensive
// work. The routes worth abusing carry their own tighter buckets in their own
// files (rooms.ts: create/join/livekit-token; stt.ts caps its WebSocket
// separately, since a WS never passes through this hook). Keep these numbers
// in sync with bootCfg.rateLimit* rather than hardcoding a second copy.
await app.register(rateLimit, {
  max: bootCfg.rateLimitMax,
  timeWindow: bootCfg.rateLimitWindowSec * 1000,
});

// Health is only "healthy" if the database behind it is usable.
//
// An audit probe caught the old version answering {"ok":true} while every data
// route returned 500 because Postgres had rejected the credentials — a deploy that
// looks green in the dashboard and is broken for users. A 503 here makes the
// platform's healthcheck see what the users see.
app.get('/health', async (req, reply) => {
  const dbUp = await pingDb();
  if (!dbUp) {
    req.log.error('[health] database unreachable');
    return reply.code(503).send({ ok: false, service: 'meetplay-server', db: 'down' });
  }
  return { ok: true, service: 'meetplay-server', db: USE_MEMORY ? 'memory' : 'postgres' };
});

// Error handler: never leak internals to the caller.
//
// Found by an audit probe: a malformed room id reached Postgres and the raw driver
// error came straight back to the client —
//   {"statusCode":500,"code":"22P02","message":"invalid input syntax for type uuid: \"not-a-uuid\""}
// That is a 500 on an UNAUTHENTICATED endpoint, and it hands an attacker error
// codes and type names. Bad input is a client mistake, so it answers 400; anything
// unexpected answers a flat 500 while the detail stays in the server log.
app.setErrorHandler((err: unknown, req, reply) => {
  const e = err as { code?: string; statusCode?: number; message?: string };
  // @fastify/rate-limit throws its 429 with a status *code* but no
  // `statusCode` field, so `e.statusCode` is undefined here and the 429 fell
  // through to the flat 500 branch. It also satisfies why the first probe
  // returned "Too many requests" via a generic handler path. Match both shapes.
  const status = e.statusCode ?? (e.code === 'FST_ERR_RATE_LIMIT' ? 429 : 500);

  // @fastify/rate-limit throws a 429 rather than sending the reply. Its
  // message embeds the window and the caller's IP, which we don't echo back;
  // Retry-After is the only thing a well-behaved client needs, and it is
  // honoured by browsers/fetch retries. RateLimit-* headers are left to the
  // plugin (addHeaders is on by default for allowed requests).
  if (status === 429) {
    req.log.warn({ err }, 'rate limit exceeded');
    const retryAfter = (err as { rateLimit?: { ttl?: number } }).rateLimit?.ttl;
    if (typeof retryAfter === 'number' && retryAfter > 0) {
      reply.header('Retry-After', Math.ceil(retryAfter / 1000).toString());
    }
    return reply.code(429).send({ error: 'Too many requests' });
  }

  if (e.code === '22P02') {
    // invalid input syntax (bad uuid / malformed value). See utils/ids.ts.
    req.log.warn({ err }, 'malformed input reached the database');
    return reply.code(400).send({ error: 'Malformed request' });
  }
  if (status >= 400 && status < 500) {
    return reply.code(status).send({ error: e.message ?? 'Request failed' });
  }
  req.log.error({ err }, 'unhandled error');
  return reply.code(500).send({ error: 'Internal Server Error' });
});

// Apply schema migrations automatically at startup (idempotent, Postgres only).
// Retries briefly so a slowly-starting Docker/RAILWAY DB doesn't leave the
// schema un-migrated; the server still boots if the DB is unreachable.
if (!USE_MEMORY) {
  let migrated = false;
  for (let attempt = 1; attempt <= 5 && !migrated; attempt++) {
    try {
      await runMigrations();
      app.log.info('[migrate] schema up to date');
      migrated = true;
    } catch (e) {
      app.log.warn(`[migrate] attempt ${attempt}/5 failed — retrying in 3s: ${(e as Error)?.message ?? e}`);
      if (attempt < 5) await new Promise((r) => setTimeout(r, 3000));
    }
  }
  // A server without its schema answers 500 on every data route while looking
  // perfectly alive — and the platform keeps sending it traffic (verified by an
  // audit probe: /health said ok while Postgres was rejecting every query).
  // Refuse to start instead, so the previous good deploy stays up.
  // DB_STRICT_START=0 boots anyway, for debugging a broken database.
  if (!migrated) {
    const msg = '[migrate] schema unavailable after 5 attempts';
    if (process.env.DB_STRICT_START === '0') {
      app.log.error(`${msg} — DB_STRICT_START=0, starting anyway (degraded)`);
    } else {
      app.log.error(`${msg} — refusing to start with a broken database`);
      process.exit(1);
    }
  }
}

// WebSocket endpoint for realtime meeting events
app.get('/ws', { websocket: true }, wsHandler);

await app.register(roomsRoutes);
await app.register(meRoutes);
await app.register(recapRoutes);
await app.register(livekitRoutes);
await app.register(sttRoutes);
await app.register(feedbackRoutes);
await app.register(adminRoutes);

await seedFirstOwner(app.log);

// Abandoned-room data retention: purge rooms idle > ROOM_RETENTION_HOURS
// (default 24h) so abandoned meetings don't keep transcripts in Postgres
// forever. Runs hourly by default; tunable via env.
startRoomCleanup();

// ---- Static frontend (production) ----
/**
 * Is this path a client-side route (so the SPA shell is the right answer)?
 *
 * True only for extensionless paths made of ordinary segments. Two rules,
 * because one was not enough:
 *
 *   - `/assets/*` is never a client route; a missing bundle must 404.
 *   - No segment, anywhere in the path, may start with a dot. Checking only the
 *     LAST segment let `/.git/config` through as a "route" -- the final segment
 *     `config` has no dot, so it looked fine, while the path as a whole was
 *     clearly a probe for a repository. Any dot-prefixed segment is a dotfile
 *     or dot-directory (`.git`, `.env`, `.well-known` aside), and none of those
 *     have any business rendering the app shell.
 *   - The final segment may not contain a dot: `/favicon.ico`, `/robots.txt`
 *     and a stale `/assets/index-old.js` are file requests and 404 when absent.
 */
function isClientRoute(urlPath: string): boolean {
  if (urlPath.startsWith('/assets/')) return false;
  const segments = urlPath.split('/').filter(Boolean);
  if (segments.some((s) => s.startsWith('.'))) return false;
  const lastSegment = segments[segments.length - 1] ?? '';
  return !lastSegment.includes('.');
}

// Serve the built Vite app from dist/ with SPA fallback. Skip if dist is
// missing (e.g. API-only mode or local dev via scripts/dev.mjs).
const staticDir = process.env.STATIC_DIR ?? path.resolve(process.cwd(), 'dist');
if (fs.existsSync(path.join(staticDir, 'index.html'))) {
  await app.register(fastifyStatic, {
    root: staticDir,
    prefix: '/',
    wildcard: false,
  });

  // SPA fallback: any non-API GET returns index.html (client-side routing)
  //
  // The fallback is deliberately narrow. An earlier version returned
  // index.html for EVERY unmatched GET, so /.env, /.git/config, /package.json
  // and /assets/missing-abc123.js all answered 200 text/html with the app
  // shell. Nothing leaked (those files simply are not in dist/), but three
  // real problems came out of it:
  //
  //   1. A missing asset looks like success. If a stale index.html references
  //      a hashed bundle that no longer exists, the browser fetches the shell,
  //      gets HTML where it expects JS, and fails with a syntax error somewhere
  //      unrelated. A 404 would have said exactly what was wrong.
  //   2. Monitoring cannot tell "route exists" from "route missing" -- probes
  //      for removed endpoints stay green forever.
  //   3. Any future mistake in the static root turns into guess-and-check,
  //      because every path answers confidently.
  //
  // So: only extensionless paths get the shell (client routes like /r/<id>,
  // /about, /account). Anything with a file extension, and everything under
  // /assets, is treated as a file request and 404s when it is not there.
  app.setNotFoundHandler((req, reply) => {
    const urlPath = req.url.split('?')[0] || '/';
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return reply.code(404).send({ error: 'Not found' });
    }
    if (urlPath.startsWith('/api') || urlPath.startsWith('/ws')) {
      return reply.code(404).send({ error: 'Not found' });
    }
    if (isClientRoute(urlPath)) {
      return reply.sendFile('index.html');
    }
    return reply.code(404).send({ error: 'Not found' });
  });
  app.log.info(`Serving static frontend from ${staticDir}`);
} else {
  app.log.warn(`No dist/index.html found at ${staticDir} — API-only mode`);
}

// In production (docker) Railway injects PORT; in dev scripts/dev.mjs runs the
// backend on 3001. The host binding stays 0.0.0.0 so the platform proxy can reach us.
const port = Number(process.env.PORT ?? 3001);
app.listen({ port, host: '0.0.0.0' }, (err) => {
  if (err) {
    app.log.error(err);
    process.exit(1);
  }
});

const shutdown = async (signal: string) => {
  app.log.info(`Received ${signal}, shutting down`);
  if (!USE_MEMORY) {
    const pgPool = (app as any).pg?.pool;
    if (pgPool) await pgPool.end();
  }
  await app.close();
  process.exit(0);
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
