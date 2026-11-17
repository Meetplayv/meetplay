import { readFileSync, existsSync } from 'node:fs';
import pg from 'pg';

// Minimal .env loader: the repo keeps DATABASE_URL in .env, and this script
// must run outside the server's boot path to inspect the schema independently.
for (const f of ['.env', '.env.local']) {
  if (!existsSync(f)) continue;
  for (const line of readFileSync(f, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (!m) continue;
    if (process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
}

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

// Scope every lookup to the public schema. `information_schema.columns` is
// NOT schema-scoped by default, so `table_name='users'` also matches Supabase's
// own auth.users — which made the first run look like our table existed with
// auth's columns.
const SCHEMA = 'public';

try {
  const cols = await pool.query(
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema = $1 AND table_name = 'users'
      ORDER BY ordinal_position`,
    [SCHEMA],
  );
  const names = cols.rows.map((r) => r.column_name);
  console.log('  public.users columns:', names.length ? names.join(', ') : '(table missing)');
  console.log('  has points column:      ', names.includes('points'));
  console.log('  has total_points column:', names.includes('total_points'));

  const aw = await pool.query(
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema = $1 AND table_name = 'point_awards'`,
    [SCHEMA],
  );
  console.log(
    '  public.point_awards:',
    aw.rows.length ? aw.rows.map((r) => r.column_name).join(', ') : '(table missing)',
  );

  if (names.length) {
    const counts = await pool.query(
      `SELECT (SELECT COUNT(*) FROM public.users)::int AS users,
              (SELECT COUNT(*) FROM public.point_awards)::int AS awards`,
    );
    console.log('  rows:', JSON.stringify(counts.rows[0]));
  }

  // The actual failing statement, in a rolled-back transaction so the live DB
  // is not modified: this is the RED proof the award path was broken.
  if (names.length) {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(
        'UPDATE public.users SET points = points + 1 WHERE id = (SELECT id FROM public.users LIMIT 1)',
      );
      await c.query('ROLLBACK');
      console.log('  UPDATE users SET points -> OK (award path works)');
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {});
      console.log('  UPDATE users SET points -> FAILED:', e.code, e.message);
    } finally {
      c.release();
    }
  }
} catch (e) {
  console.log('  ERR', e.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
