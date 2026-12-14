// Idempotent schema migrations, applied automatically at server startup.
//
// No manual psql / init.sql step is needed no matter where Postgres runs
// (Docker, Railway, Render, managed DB, ...). Every statement must be safe
// to run repeatedly — prefer `ADD COLUMN IF NOT EXISTS` / `CREATE ... IF NOT
// EXISTS` so a redeploy on an old or new schema is always a no-op success.
//
// Add new schema changes as new entries at the END of the list.

// ─── Base schema (bootstrap) ────────────────────────────────────────────────
//
// This used to live ONLY in db/init.sql, which docker-compose mounts into the
// Postgres container's entrypoint. That works locally and silently breaks
// production: a managed database (Supabase/Railway/Neon/RDS) never sees that
// file, so the first migration would fail with `relation "rooms" does not
// exist`. Bootstrapping here means "point DATABASE_URL at an empty database
// and start the server" is all it takes.
//
// db/init.sql is kept in sync for local docker-compose users and for anyone
// who prefers to apply the schema by hand.
const BOOTSTRAP: Array<{ sql: string; optional?: boolean }> = [
  // gen_random_uuid() is built into Postgres 13+; this is only for older
  // servers. Some managed plans don't allow CREATE EXTENSION, so it must not
  // be able to abort the boot.
  { sql: `CREATE EXTENSION IF NOT EXISTS "pgcrypto"`, optional: true },

  {
    sql: `CREATE TABLE IF NOT EXISTS rooms (
       id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
       name TEXT,
       password_hash TEXT,
       host_participant_id UUID,
       transcription_enabled BOOLEAN DEFAULT true,
       state TEXT DEFAULT 'active',
       created_at TIMESTAMPTZ DEFAULT now(),
       ended_at TIMESTAMPTZ
     )`,
  },
  {
    sql: `CREATE TABLE IF NOT EXISTS participants (
       id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
       room_id UUID REFERENCES rooms(id) ON DELETE CASCADE,
       name TEXT NOT NULL,
       is_host BOOLEAN DEFAULT false,
       is_muted BOOLEAN DEFAULT false,
       is_camera_off BOOLEAN DEFAULT false,
       joined_at TIMESTAMPTZ DEFAULT now(),
       livekit_identity TEXT UNIQUE,
       user_id TEXT
     )`,
  },
  {
    sql: `CREATE TABLE IF NOT EXISTS chat_messages (
       id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
       room_id UUID REFERENCES rooms(id) ON DELETE CASCADE,
       participant_id UUID REFERENCES participants(id),
       content TEXT NOT NULL,
       created_at TIMESTAMPTZ DEFAULT now()
     )`,
  },
  // A host kick must survive the page reload that follows it. Deleting the
  // participant row alone is NOT a kick: the join route recreates the row on
  // the next request, so the person walks straight back in. This table is the
  // durable record that the removal was deliberate — join checks it before
  // adding anyone back.
  {
    sql: `CREATE TABLE IF NOT EXISTS room_bans (
       room_id UUID REFERENCES rooms(id) ON DELETE CASCADE,
       user_id TEXT NOT NULL,
       participant_name TEXT,
       removed_by TEXT,
       created_at TIMESTAMPTZ DEFAULT now(),
       PRIMARY KEY (room_id, user_id)
     )`,
  },
  {
    sql: `CREATE TABLE IF NOT EXISTS transcript_events (
       id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
       room_id UUID REFERENCES rooms(id) ON DELETE CASCADE,
       participant_id UUID REFERENCES participants(id),
       text TEXT NOT NULL,
       is_final BOOLEAN DEFAULT false,
       created_at TIMESTAMPTZ DEFAULT now()
     )`,
  },
  {
    sql: `CREATE TABLE IF NOT EXISTS game_rounds (
       id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
       room_id UUID REFERENCES rooms(id) ON DELETE CASCADE,
       game_type TEXT NOT NULL,
       state TEXT DEFAULT 'open',
       round_data JSONB,
       started_at TIMESTAMPTZ DEFAULT now(),
       ended_at TIMESTAMPTZ
     )`,
  },
  {
    sql: `CREATE TABLE IF NOT EXISTS game_submissions (
       id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
       round_id UUID REFERENCES game_rounds(id) ON DELETE CASCADE,
       participant_id UUID REFERENCES participants(id),
       submission JSONB,
       score INTEGER DEFAULT 0,
       created_at TIMESTAMPTZ DEFAULT now(),
       UNIQUE(round_id, participant_id)
     )`,
  },
  // Indexes. NOTE: must be IF NOT EXISTS — these run on every boot.
  { sql: `CREATE INDEX IF NOT EXISTS idx_participants_room ON participants(room_id)` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_chat_room ON chat_messages(room_id)` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_transcript_room ON transcript_events(room_id)` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_game_rounds_room ON game_rounds(room_id)` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_game_submissions_round ON game_submissions(round_id)` },
];

const MIGRATIONS: string[] = [
  // 2026-08-06 — host camera-off moderation flag (participant:camera event)
  `ALTER TABLE participants ADD COLUMN IF NOT EXISTS is_camera_off BOOLEAN DEFAULT false`,

  // 2026-12-11 — host-granted mic permission (lecture mode).
  //
  // Above AUDIO_SUBSCRIPTION_GATE (15) the client only decodes mics that are
  // unmuted, which is what keeps a 50-person lecture from melting every
  // browser's audio mixer. But nothing could GRANT a mic: everyone joined
  // muted, and the only host control was force-MUTING someone. So in a large
  // room nobody could ever be heard. This flag is the missing half.
  `ALTER TABLE participants ADD COLUMN IF NOT EXISTS mic_allowed BOOLEAN DEFAULT false`,

  // 2026-08-08 — captions/transcription ON by default (main attraction):
  // new rooms start with transcription enabled so the demo works instantly.
  // Existing rooms are flipped on too — captions are the site's main feature
  // and the host can still toggle off per-room if they want.
  `ALTER TABLE rooms ALTER COLUMN transcription_enabled SET DEFAULT true`,
  `UPDATE rooms SET transcription_enabled = true WHERE transcription_enabled IS NULL OR transcription_enabled = false`,

  // 2026-09-16 — call recordings (LiveKit Egress → S3-compatible bucket).
  // Persisted so the recap page can play the file back; egress finalizes the
  // upload after the room is deleted, so the URL has to outlive the call.
  `CREATE TABLE IF NOT EXISTS room_recordings (
     id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
     room_id UUID REFERENCES rooms(id) ON DELETE CASCADE,
     egress_id TEXT,
     download_url TEXT,
     filepath TEXT,
     audio_only BOOLEAN DEFAULT false,
     duration_sec INTEGER DEFAULT 0,
     started_at TIMESTAMPTZ,
     created_at TIMESTAMPTZ DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS idx_room_recordings_room ON room_recordings(room_id)`,

  // 2026-09-18 — DURABLE ROOM OWNERSHIP (host-rights bug).
  //
  // host_participant_id is a participant ROW id, and promoteToHost() used to
  // overwrite it whenever an interim host was appointed after the owner dropped.
  // That erased the owner's claim: on rejoin the "host heal" in routes/rooms.ts
  // compares host_participant_id against the returning row, found the interim
  // host's id, and never restored host powers — the owner was demoted for the
  // life of the room. host_user_id is the stable client identity (localStorage),
  // so the owner can be recognised regardless of which row they come back on.
  `ALTER TABLE rooms ADD COLUMN IF NOT EXISTS host_user_id TEXT`,

  // 2026-09-16 — FIX DELETES BLOCKED BY PARTICIPANT FKs (production bug).
  //
  // chat_messages.participant_id, transcript_events.participant_id and
  // game_submissions.participant_id referenced participants(id) WITHOUT a
  // delete rule. Deleting a room cascades to participants (and to the child
  // rows via their room_id/round_id cascades), but Postgres enforces the
  // participant FK immediately, mid-cascade, and aborts:
  //
  //   update or delete on table "participants" violates foreign key
  //   constraint "...participant_id_fkey" on table "chat_messages"
  //
  // Two real consequences: the abandoned-room privacy purge
  // (cleanup.ts → DELETE FROM rooms) never removed anything, and a host
  // removing a participant mid-meeting failed silently. Rows belonging to a
  // removed participant are deleted with them (same privacy posture as the
  // room purge, and those rows are already unreachable in the recap because
  // the recap joins participants).
  //
  // Guarded by confdeltype: 'c' = CASCADE, so this is a no-op once applied.
  `DO $$
   DECLARE
     ref RECORD;
   BEGIN
     FOR ref IN
       SELECT * FROM (VALUES
         ('chat_messages', 'participant_id', 'chat_messages_participant_id_fkey'),
         ('transcript_events', 'participant_id', 'transcript_events_participant_id_fkey'),
         ('game_submissions', 'participant_id', 'game_submissions_participant_id_fkey')
       ) AS t(tbl, col, conname)
     LOOP
       IF EXISTS (
         SELECT 1 FROM pg_constraint
         WHERE conname = ref.conname AND confdeltype <> 'c'
       ) THEN
         EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', ref.tbl, ref.conname);
         EXECUTE format(
           'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES participants(id) ON DELETE CASCADE',
           ref.tbl, ref.conname, ref.col
         );
         RAISE NOTICE 'meetplay: added ON DELETE CASCADE to %.%', ref.tbl, ref.conname;
       END IF;
     END LOOP;
   END $$`,

  // 2026-09-16 — STOP THE PUBLIC DATA API FROM READING APP TABLES (security).
  //
  // MeetPlay's backend talks to Postgres directly as the table owner, so the
  // Supabase Data API (PostgREST) needs NO access to these tables. Without
  // RLS they were anon-readable — verified against the live project:
  //
  //   GET https://<ref>.supabase.co/rest/v1/transcript_events
  //     apikey: <publishable key>   → HTTP 200  [ ...rows... ]
  //
  // The publishable key is designed to ship inside client bundles (it is in
  // ours), so "anyone with the key" means anyone. For a product holding
  // students' meeting transcripts, chat and recording URLs that is a data
  // breach waiting for the first real session.
  //
  // RLS with NO policies = deny by default for anon/authenticated, while the
  // table owner (our server's role) still bypasses RLS, so the app is
  // unaffected. Deliberately NOT "FORCE ROW LEVEL SECURITY" — that would
  // apply the deny-all to the owner and lock the app out of its own data.
  // On plain Postgres the revoke block is skipped (no such roles).
  `ALTER TABLE rooms ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE participants ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE chat_messages ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE transcript_events ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE game_rounds ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE game_submissions ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE room_recordings ENABLE ROW LEVEL SECURITY`,
  `DO $$
   BEGIN
     IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
        AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
       -- Existing tables.
       REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
       -- And tables added later by this role, so new app tables are not born
       -- exposed (Supabase grants these by default in public).
       ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
       RAISE NOTICE 'meetplay: revoked anon/authenticated access to public tables';
     END IF;
   END $$`,

  // 2026-09-25 — TURN PROVENANCE ON THE PERSISTED TRANSCRIPT (recap bug).
  //
  // A resumed Flux turn arrives as two finals: the eager one in full ("we should
  // ship"), then the refined one carrying only the NEW tail ("it friday"). The
  // tail is the countable payload, so `text` must keep holding exactly that —
  // and the recap page rendered both rows verbatim, one sentence as two lines.
  //
  // The live caption display joins them from the turn identity the adapter
  // stamps on each emission (Utterance.turnText/turnSeq). A row in this table
  // cannot recover that identity from its own text: "the rest of that sentence"
  // and "a new sentence that opens with the same words" are indistinguishable,
  // which is exactly why the merge rule refuses to guess. So the identity is
  // PERSISTED here and the recap merges at read time with the same verified rule
  // (server/src/stt/turnText.ts).
  //
  // Both columns are nullable and additive: rows written before this change keep
  // working (they simply never merge), and `text` is untouched for every counter
  // — word accounting never reads these columns.
  `ALTER TABLE transcript_events ADD COLUMN IF NOT EXISTS turn_text TEXT`,
  `ALTER TABLE transcript_events ADD COLUMN IF NOT EXISTS turn_seq INTEGER`,

  // 2026-11-03 -- NAIJAVOX CORRECTIONS IN THE RECAP.
  // The live overlay rewrites a caption in place when NaijaVox re-hears it, but
  // the persisted row kept only Deepgram's flattening, so the recap could never
  // show what was actually said. These two columns hold the override; `text`
  // stays exactly as decoded so word accounting and search are unaffected.
  `ALTER TABLE transcript_events ADD COLUMN IF NOT EXISTS corrected_text TEXT`,
  `ALTER TABLE transcript_events ADD COLUMN IF NOT EXISTS correction_reason TEXT`,

  // 2026-09-26 — ACCOUNTS (Clerk) — the first slice of the parked "users/orgs/auth".
  //
  // Deliberately additive and behaviour-preserving. Identity today is client-side
  // (a localStorage userId, persisted as participants.user_id and
  // rooms.host_user_id), and README decision #5 keeps guest joining
  // account-free: someone with a link still gets in with just a display name.
  // Clerk therefore layers ON TOP. It gives a host an account that owns rooms
  // and survives a cleared browser — it must never gate the join flow.
  //
  // clerk_user_id is the join key and is UNIQUE, so a retried sign-in or a
  // second browser upserts onto one row instead of duplicating a person. That
  // matters because there is no webhook yet: rows are created lazily on the
  // first authenticated request, so the UNIQUE constraint is what makes that
  // safe under concurrency (two parallel requests race to INSERT; one wins,
  // the loser treats it as a conflict and re-reads).
  //
  // email/name/image_url are a CACHE of Clerk's copy, which stays the source of
  // truth. They exist so a room list or recap never needs a Clerk round trip.
  //
  // RLS is enabled explicitly even though ALTER DEFAULT PRIVILEGES above already
  // revoked anon/authenticated for tables created later by this role. This table
  // holds email addresses, so it is denied twice over rather than left to a
  // default a future migration could relax. The owner role still bypasses RLS
  // (not FORCE), so the server is unaffected.
  `CREATE TABLE IF NOT EXISTS users (
     id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
     clerk_user_id TEXT UNIQUE NOT NULL,
     email TEXT,
     name TEXT,
     image_url TEXT,
     created_at TIMESTAMPTZ DEFAULT now(),
     updated_at TIMESTAMPTZ DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS idx_users_clerk_id ON users(clerk_user_id)`,
  `ALTER TABLE users ENABLE ROW LEVEL SECURITY`,

  // Link a room to the account that owns it. NULLABLE on purpose: every room
  // created before this, and every room created by a signed-out host, keeps
  // NULL and keeps working exactly as it does now. This is what makes an
  // account worth having — rooms a host can find again — without changing how
  // an anonymous host is treated.
  //
  // Distinct from the existing rooms.host_user_id (the localStorage identity):
  // that one decides who holds host powers INSIDE a live call and cannot be
  // rewritten, whereas owner_user_id is the durable account link used by lists
  // and recap access. Collapsing the two would break the host-heal path in
  // routes/rooms.ts, which compares host_user_id on rejoin.
  `ALTER TABLE rooms ADD COLUMN IF NOT EXISTS owner_user_id UUID REFERENCES users(id) ON DELETE SET NULL`,
  `CREATE INDEX IF NOT EXISTS idx_rooms_owner ON rooms(owner_user_id)`,

  // ---------------------------------------------------------------------
  // Points + ranks (see server/src/ranks.ts for the formula).
  //
  // total_points is a CACHE of SUM(point_awards.points), kept on users so a
  // profile read is one row instead of an aggregate. The ledger is the truth:
  // if the cache and the ledger ever disagree, the ledger wins and the cache
  // is rebuilt. Denormalising without the ledger would make a double payout
  // impossible to detect after the fact.
  // ---------------------------------------------------------------------
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS total_points INTEGER NOT NULL DEFAULT 0`,

  // `total_points` above was added by an earlier migration but nothing ever
  // read or wrote it, while the award path wrote `points` — a column that was
  // never created. That made every partial-unique award roll back on Postgres
  // with 42703, and the error was swallowed at the end-of-meeting call site,
  // so points silently never landed outside memory mode.
  //
  // ALTER AND BACKFILL ARE SEPARATE ENTRIES ON PURPOSE. A single `UPDATE ... u`
  // after the ALTER failed on Postgres with "missing FROM-clause entry for
  // table u", which aborted the whole migration run before point_awards was
  // ever created. Two plain statements cannot fail that way.
  //
  // ORDER MATTERS: the ALTER must precede the backfill, and both must precede
  // the point_awards CREATE below, because the backfill reads that table.
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS points INTEGER NOT NULL DEFAULT 0`,

  // One row per (user, room). The UNIQUE constraint is the idempotency guard:
  // ending a meeting twice, or two end paths racing (WS + HTTP fallback), must
  // not pay twice. ON CONFLICT DO NOTHING + a re-read is the whole mechanism.
  //
  // ROWS ARE KEPT AFTER THE ROOM IS DELETED (room_id goes NULL). Losing a
  // user's history because a room aged out of the 24h cleanup would make the
  // profile page silently shrink over time.
  `CREATE TABLE IF NOT EXISTS point_awards (
     id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
     user_id UUID REFERENCES users(id) ON DELETE CASCADE,
     room_id UUID REFERENCES rooms(id) ON DELETE SET NULL,
     points INTEGER NOT NULL,
     place INTEGER NOT NULL,
     players INTEGER NOT NULL,
     rounds_played INTEGER NOT NULL,
     base INTEGER NOT NULL,
     competition REAL NOT NULL,
     depth REAL NOT NULL,
     created_at TIMESTAMPTZ DEFAULT now()
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_point_awards_user_room
     ON point_awards(user_id, room_id) WHERE room_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_point_awards_user ON point_awards(user_id, created_at DESC)`,
  `ALTER TABLE point_awards ENABLE ROW LEVEL SECURITY`,

  // ── Presence sessions (attendance) ────────────────────────────────────
  // One row per continuous stretch of attendance. A reconnect EXTENDS the open
  // row instead of starting a new one, because attendance is total time in
  // the call, not a list of visits: a student whose wifi blips for 3 minutes
  // was present for the whole lecture, and splitting their record would
  // under-count them.
  `CREATE TABLE IF NOT EXISTS participant_sessions (
     id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
     room_id UUID REFERENCES rooms(id) ON DELETE CASCADE,
     participant_id UUID REFERENCES participants(id) ON DELETE CASCADE,
     joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     left_at TIMESTAMPTZ
   )`,
  // At most ONE open session per participant. This partial unique index is
  // the whole idempotency guarantee: reconnects, double-fires and racing
  // close/open events can't produce two open rows for the same person.
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_participant_sessions_open
     ON participant_sessions(participant_id) WHERE left_at IS NULL`,
  `CREATE INDEX IF NOT EXISTS idx_participant_sessions_room
     ON participant_sessions(room_id, joined_at DESC)`,
  `ALTER TABLE participant_sessions ENABLE ROW LEVEL SECURITY`,
  // ATTENDANCE FIELDS.
  //
  // These are deliberately separate from `name`. `name` is a display handle
  // (shown in chat, games, tiles, enforced unique per room); these are the
  // academic record used to generate the attendance sheet at the end of a
  // call. A student may appear in chat as "Chidi" and on the sheet as
  // "Chidi Okonkwo — 2021/1234".
  //
  // Nullable on purpose: existing joins and host-created rows have no
  // attendance data, and the join form may be collapsed. An empty sheet row
  // is recoverable; a refused join because a student is missing a field is
  // not.
  `ALTER TABLE participants ADD COLUMN IF NOT EXISTS full_name TEXT`,
  `ALTER TABLE participants ADD COLUMN IF NOT EXISTS matric_number TEXT`,
  // One matric number per room. Two browsers claiming the same matric number
  // in one lecture is either a shared laptop or a proxy-attendance attempt;
  // either way the sheet must not contain the same student twice. The join
  // route turns this into a clear 409 rather than a 500.
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_participants_room_matric
     ON participants(room_id, lower(matric_number))
     WHERE matric_number IS NOT NULL AND matric_number <> ''`,

  // ── Usage history, feedback and administration ────────────────────────
  //
  // call_log / call_attendance are PERMANENT, so they deliberately have NO
  // foreign key to rooms or participants: the abandoned-room purge must be able
  // to delete a room (and its chat + transcript) without taking the usage
  // numbers with it. They hold who was there, when, for how long and which
  // features were used. Never put anything that was SAID in these tables.
  `CREATE TABLE IF NOT EXISTS call_log (
     room_id UUID PRIMARY KEY,
     started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     ended_at TIMESTAMPTZ,
     captions_used BOOLEAN NOT NULL DEFAULT false,
     recording_used BOOLEAN NOT NULL DEFAULT false,
     games_used BOOLEAN NOT NULL DEFAULT false,
     chat_used BOOLEAN NOT NULL DEFAULT false
   )`,
  // One row per person per UTC day, not per call: a room can stay open and be
  // reused for days, and "daily active" has to count each of those days.
  // `seconds` is NULL when the duration is unknown (calls that predate
  // presence tracking), so averages can skip it instead of counting a zero.
  `CREATE TABLE IF NOT EXISTS call_attendance (
     participant_id UUID NOT NULL,
     day DATE NOT NULL,
     room_id UUID NOT NULL,
     person_key TEXT NOT NULL,
     user_id UUID,
     display_name TEXT,
     is_host BOOLEAN NOT NULL DEFAULT false,
     joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     seconds INTEGER,
     PRIMARY KEY (participant_id, day)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_call_attendance_day ON call_attendance(day)`,
  `CREATE INDEX IF NOT EXISTS idx_call_attendance_person ON call_attendance(person_key)`,
  `ALTER TABLE call_log ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE call_attendance ENABLE ROW LEVEL SECURITY`,

  // One-time backfill from rooms that already exist. Gated on call_log being
  // empty, so it runs on the first boot after this ships and never again.
  // Attendance goes FIRST because call_log is the gate for both.
  `INSERT INTO call_attendance
     (participant_id, day, room_id, person_key, user_id, display_name, is_host, joined_at, last_seen_at, seconds)
   SELECT p.id, (x.joined_at AT TIME ZONE 'UTC')::date, p.room_id,
          CASE WHEN u.id IS NOT NULL THEN 'user:' || u.id
               WHEN p.user_id IS NOT NULL THEN 'guest:' || p.user_id
               ELSE 'anon:' || p.id END,
          u.id, p.name, coalesce(p.is_host, false), x.joined_at, x.last_seen_at, x.seconds
     FROM participants p
     LEFT JOIN users u ON u.id::text = p.user_id::text
     CROSS JOIN LATERAL (
       SELECT coalesce(min(s.joined_at), p.joined_at, now()) AS joined_at,
              coalesce(max(s.last_seen_at), p.joined_at, now()) AS last_seen_at,
              sum(extract(epoch FROM (coalesce(s.left_at, s.last_seen_at) - s.joined_at)))::int AS seconds
         FROM participant_sessions s WHERE s.participant_id = p.id
     ) x
    WHERE p.room_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM call_log)
   ON CONFLICT DO NOTHING`,
  `INSERT INTO call_log (room_id, started_at, ended_at, captions_used, recording_used, games_used, chat_used)
   SELECT r.id, coalesce(r.created_at, now()), r.ended_at,
          EXISTS (SELECT 1 FROM transcript_events t WHERE t.room_id = r.id),
          EXISTS (SELECT 1 FROM room_recordings c WHERE c.room_id = r.id),
          EXISTS (SELECT 1 FROM game_rounds g JOIN game_submissions gs ON gs.round_id = g.id WHERE g.room_id = r.id),
          EXISTS (SELECT 1 FROM chat_messages m WHERE m.room_id = r.id)
     FROM rooms r
    WHERE NOT EXISTS (SELECT 1 FROM call_log)
   ON CONFLICT DO NOTHING`,

  // One answer per person per call; the UNIQUE constraint is the guard.
  `CREATE TABLE IF NOT EXISTS call_feedback (
     id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
     room_id UUID NOT NULL,
     person_key TEXT NOT NULL,
     user_id UUID,
     display_name TEXT,
     is_host BOOLEAN NOT NULL DEFAULT false,
     rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
     issues TEXT[] NOT NULL DEFAULT '{}',
     comment TEXT,
     source TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'new',
     handled_by TEXT,
     handled_at TIMESTAMPTZ,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     UNIQUE (room_id, person_key)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_call_feedback_created ON call_feedback(created_at DESC)`,
  `ALTER TABLE call_feedback ENABLE ROW LEVEL SECURITY`,

  // Staff accounts. Separate from `users` (customers, Clerk) on purpose: no
  // customer sign-in path can ever produce an administrator.
  `CREATE TABLE IF NOT EXISTS admin_users (
     id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
     email TEXT UNIQUE NOT NULL,
     name TEXT NOT NULL,
     password_hash TEXT NOT NULL,
     role TEXT NOT NULL,
     must_change_password BOOLEAN NOT NULL DEFAULT true,
     disabled BOOLEAN NOT NULL DEFAULT false,
     last_login_at TIMESTAMPTZ,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  // Only the SHA-256 of the session token is stored, so a leaked dump cannot
  // be replayed as a login.
  `CREATE TABLE IF NOT EXISTS admin_sessions (
     token_hash TEXT PRIMARY KEY,
     admin_id UUID NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     expires_at TIMESTAMPTZ NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_admin_sessions_admin ON admin_sessions(admin_id)`,
  // One-time links for invitations and forgotten passwords. Hashed like sessions.
  `CREATE TABLE IF NOT EXISTS admin_password_tokens (
     token_hash TEXT PRIMARY KEY,
     admin_id UUID NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
     expires_at TIMESTAMPTZ NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_admin_password_tokens_admin ON admin_password_tokens(admin_id)`,
  `ALTER TABLE admin_password_tokens ENABLE ROW LEVEL SECURITY`,
  `CREATE TABLE IF NOT EXISTS admin_audit (
     id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
     admin_id UUID,
     admin_email TEXT NOT NULL,
     action TEXT NOT NULL,
     detail TEXT,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS idx_admin_audit_created ON admin_audit(created_at DESC)`,
  `ALTER TABLE admin_users ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE admin_sessions ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE admin_audit ENABLE ROW LEVEL SECURITY`,
];

export async function runMigrations(): Promise<void> {
  // Lazy import so memory-mode deployments never load the `pg` package.
  const { pool } = await import('./pgQueries.js');

  const run = async (sql: string, label: string, optional = false) => {
    try {
      await pool.query(sql);
      console.log(`[migrate] ok: ${label}`);
    } catch (e) {
      if (optional) {
        console.warn(`[migrate] skipped (optional): ${label} - ${(e as Error)?.message ?? e}`);
        return;
      }
      console.error(`[migrate] failed: ${label} - ${(e as Error)?.message ?? e}`);
      throw e;
    }
  };

  // 1. Base schema first — an empty database must become a working one.
  for (const { sql, optional } of BOOTSTRAP) {
    await run(sql, sql.replace(/\s+/g, ' ').slice(0, 90), optional);
  }

  // 2. Incremental changes (idempotent, safe to re-run on every boot).
  for (const sql of MIGRATIONS) {
    await run(sql, sql.replace(/\s+/g, ' ').slice(0, 90));
  }
}
