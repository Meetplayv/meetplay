# DEPLOY.md — Deploy MeetPlay to production

The app is a **single-container** deployment: the Fastify backend serves the
built frontend (SPA fallback) + REST API + WebSocket, all on **one port**.
The browser only talks to one origin — no CORS, no WebSocket edge problems.

**All configuration is via environment variables.** There are no committed
secrets in the repo. Set them in your platform's dashboard (see table below).

## Deploy to Railway (recommended — free, WebSocket-friendly)

This repo includes `railway.json` (Dockerfile builder, `/health` probe).

1. Push this repo to GitHub (already at github.com/Cloud99p/meetplay).
2. Railway → **New Project** → **Deploy from GitHub repo** → pick `Cloud99p/meetplay`.
3. Railway auto-detects `railway.json` + `Dockerfile` (single container).
4. **Add the required env vars** (below) in Railway → Variables. Railway
   injects build-time vars (`VITE_*`) into the Docker build automatically, and
   runtime vars (`LIVEKIT_*`, `JWT_SECRET`, `DATABASE_URL`) into the container.
5. Railway health-checks `/health` and gives you a public URL. Done.

## Required env vars (no app runs without LiveKit)

| Var | Example | Purpose |
|-----|---------|---------|
| `LIVEKIT_URL` | `wss://meetplay-xxx.livekit.cloud` | LiveKit Cloud (or local) server URL |
| `LIVEKIT_API_KEY` | `API...` | LiveKit Cloud API key (cloud.livekit.io → Settings) |
| `LIVEKIT_API_SECRET` | (64-char secret) | LiveKit Cloud API secret — keep it out of the repo, set it only in your platform's dashboard |

## Optional env vars

| Var | Default | Purpose |
|-----|---------|---------|
| `JWT_SECRET` | `meetplay-dev-secret` | Room token signing — **set a long random string in prod** (`openssl rand -hex 32`) |
| `ADMIN_OWNER_EMAIL` / `ADMIN_OWNER_PASSWORD` | — | Creates the first owner for `/#/admin` while no administrator exists. Remove the password after first sign-in |
| `EMAIL_FROM` | — | Admin invitations and password resets by email, sent through Clerk (needs `CLERK_SECRET_KEY` and a sending domain verified in Clerk). Unset = temporary passwords on screen |
| `APP_URL` | Railway domain | Public address used in email links |
| `DATABASE_URL` | (none → in-memory) | Postgres connection string for persistence; set `USE_MEMORY_DB=0`. **Use the session pooler (port 5432)** — the direct host is IPv6-only on Supabase's free tier and the 6543 transaction pooler breaks migrations/backups. Migrations run automatically at boot — see [docs/POSTGRES.md](docs/POSTGRES.md) |
| `USE_MEMORY_DB` | `1` | In-memory DB (data resets on restart). Set `0` in prod |
| `DATABASE_SSL` | auto | TLS for managed databases. `require` (default off-localhost), `verify`, `disable` |
| `DATABASE_POOL_MAX` | `10` | Pool size — keep within your pooler's per-project limit |
| `RATE_LIMIT_MAX` | `120` | API rate limit per IP per minute |
| `PORT` | `3001` | Server port (Railway injects it automatically) |
| `DEEPGRAM_API_KEY` | — | Deepgram key (server-side /api/stt proxy) — required when `VITE_STT_MODE=deepgram` |
| `DEEPGRAM_MODEL` | `nova-2` | `nova-2` (v1, diarized multi-speaker — needed for games) or `flux-general-en` (v2, turn-based, no diarization) |
| `VITE_STT_MODE` | `mock` | `mock` \| `webspeech` \| `deepgram` (baked at build time) |
| `VITE_LIVEKIT_URL` | — | Client-side LiveKit URL override (baked at build time) |
| `VITE_SERVER_URL` | `''` (same-origin) | Override API/WS base URL |
| `S3_BUCKET` | — | **Call recording**: bucket for egress uploads. Unset = record button disabled with a reason |
| `S3_ACCESS_KEY` / `S3_SECRET` | — | Credentials for that bucket (R2/S3/B2/MinIO) |
| `S3_ENDPOINT` | AWS default | e.g. `https://<acct>.r2.cloudflarestorage.com` (omit for real AWS) |
| `S3_REGION` | `auto` | `auto` for R2; e.g. `us-east-1` for AWS |
| `S3_FORCE_PATH_STYLE` | `1` | Required by R2/MinIO/B2; `0` for AWS |
| `S3_PUBLIC_BASE_URL` | — | Public/CDN base URL so the recap can **play** the recording inline (alias `R2_PUBLIC_BASE_URL`) |
| `RECORDING_AUDIO_ONLY` | `0` | `1` = audio-only `.ogg` — 4× cheaper egress minutes |
| `RECORDING_PRESET` | `H264_1080P_30` | Egress video preset (`H264_720P_30` = smaller files) |
| `RECORDING_ENABLED` | `1` | `0` force-disables recording |

> ⚠️ **VITE_* vars are baked into the frontend at build time** — changing them
> requires a redeploy. **Server vars (LIVEKIT_*, JWT_SECRET, DATABASE_URL) are
> read at runtime** — changing them just needs a restart.

## Deploy to Render / Fly.io / any VPS

- Render: Blueprint or Docker service → same Dockerfile → set env vars above.
- Fly.io: `fly launch` with this Dockerfile → `fly secrets set LIVEKIT_URL=... ...` → `fly deploy`.
- VPS: `docker build -t meetplay . && docker run -p 3001:3001 --env-file .env meetplay`.

## Local dev

1. `cp .env.example .env` and fill in `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` (from cloud.livekit.io).
2. `npm run dev` — backend :3001 + Vite :5173, mock STT by default.
3. For real STT: set `VITE_STT_MODE=deepgram` and `DEEPGRAM_API_KEY` (console.deepgram.com) — the key is used server-side by the `/api/stt` proxy, never in the browser.

## Demo checklist for judges

1. Open the deployed URL in two browser tabs.
2. Tab A: create room → **Host**; Tab B: join by link.
3. Host clicks **CC** → captions appear → Games panel fills in ~15s.
4. Play "Who Said That?", Scrabble, Word Count Bet; leaderboard updates live.
5. End meeting → recap page shows transcript + rounds.
