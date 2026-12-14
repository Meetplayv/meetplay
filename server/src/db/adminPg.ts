import { pool } from './pgQueries.js';
import type {
  AdminStore, AccountRow, AdminUserRow, AttendanceFact, AuditRow, CallFeature, CallRow, FeedbackRow,
} from './adminTypes.js';

/** pg hands back Date objects; the rest of the app works with ISO strings. */
function iso<T>(row: Record<string, unknown>): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) out[k] = v instanceof Date ? v.toISOString() : v;
  return out as T;
}

async function many<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  const { rows } = await pool.query(sql, params);
  return rows.map((r) => iso<T>(r));
}

async function one<T>(sql: string, params: unknown[] = []): Promise<T | null> {
  return (await many<T>(sql, params))[0] ?? null;
}

// Column names cannot be bound as parameters, so they come from these fixed
// lists and never from caller input.
const FEATURE_COLUMN: Record<CallFeature, string> = {
  captions: 'captions_used',
  recording: 'recording_used',
  games: 'games_used',
  chat: 'chat_used',
};
const ADMIN_COLUMNS = [
  'name', 'role', 'disabled', 'password_hash', 'must_change_password', 'last_login_at',
] as const;

// `day::text` because pg parses DATE into a local-midnight Date, which can land
// on the previous day once it is turned back into an ISO string.
const ATTENDANCE = `SELECT participant_id, day::text AS day, room_id, person_key, user_id,
  display_name, is_host, joined_at, last_seen_at, seconds FROM call_attendance`;

export const pgAdminStore: AdminStore = {
  async recordCallStart(roomId) {
    await pool.query(`INSERT INTO call_log (room_id) VALUES ($1) ON CONFLICT DO NOTHING`, [roomId]);
  },
  async recordCallEnd(roomId) {
    await pool.query(`UPDATE call_log SET ended_at = now() WHERE room_id = $1 AND ended_at IS NULL`, [roomId]);
  },
  async markCallFeature(roomId, feature) {
    const col = FEATURE_COLUMN[feature];
    await pool.query(
      `INSERT INTO call_log (room_id, ${col}) VALUES ($1, true)
       ON CONFLICT (room_id) DO UPDATE SET ${col} = true`,
      [roomId],
    );
  },
  async addAttendance(f, seconds) {
    await pool.query(
      `INSERT INTO call_attendance
         (participant_id, day, room_id, person_key, user_id, display_name, is_host, seconds)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (participant_id, day) DO UPDATE
         SET seconds = coalesce(call_attendance.seconds, 0) + EXCLUDED.seconds,
             last_seen_at = now(),
             is_host = call_attendance.is_host OR EXCLUDED.is_host`,
      [f.participant_id, f.day, f.room_id, f.person_key, f.user_id, f.display_name, f.is_host, seconds],
    );
  },
  getAttendanceByParticipant: (id) =>
    one<AttendanceFact>(`${ATTENDANCE} WHERE participant_id = $1 LIMIT 1`, [id]),
  listCalls: () => many<CallRow>(`SELECT * FROM call_log`),
  listAttendance: () => many<AttendanceFact>(ATTENDANCE),
  listAccounts: () => many<AccountRow>(`SELECT id, email, name, created_at FROM users`),

  async insertFeedback(f) {
    const { rowCount } = await pool.query(
      `INSERT INTO call_feedback
         (room_id, person_key, user_id, display_name, is_host, rating, issues, comment, source)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (room_id, person_key) DO NOTHING`,
      [f.room_id, f.person_key, f.user_id, f.display_name, f.is_host, f.rating, f.issues, f.comment, f.source],
    );
    return (rowCount ?? 0) > 0;
  },
  async hasFeedback(roomId, personKey) {
    return (await one(`SELECT 1 AS x FROM call_feedback WHERE room_id = $1 AND person_key = $2`, [roomId, personKey])) !== null;
  },
  listFeedback: () => many<FeedbackRow>(`SELECT * FROM call_feedback ORDER BY created_at DESC`),
  setFeedbackStatus: (id, status, by) =>
    one<FeedbackRow>(
      `UPDATE call_feedback SET status = $2, handled_by = $3, handled_at = now() WHERE id = $1 RETURNING *`,
      [id, status, by],
    ),

  createAdmin: (a) =>
    one<AdminUserRow>(
      `INSERT INTO admin_users (email, name, password_hash, role, must_change_password)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT (email) DO NOTHING RETURNING *`,
      [a.email, a.name, a.password_hash, a.role, a.must_change_password],
    ),
  getAdminByEmail: (email) => one<AdminUserRow>(`SELECT * FROM admin_users WHERE email = $1`, [email]),
  getAdminById: (id) => one<AdminUserRow>(`SELECT * FROM admin_users WHERE id = $1`, [id]),
  listAdmins: () => many<AdminUserRow>(`SELECT * FROM admin_users ORDER BY created_at`),
  async updateAdmin(id, patch) {
    const cols = ADMIN_COLUMNS.filter((c) => patch[c] !== undefined);
    if (cols.length === 0) return this.getAdminById(id);
    return one<AdminUserRow>(
      `UPDATE admin_users SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING *`,
      [id, ...cols.map((c) => patch[c])],
    );
  },

  async createAdminSession(tokenHash, adminId, expiresAt) {
    // Housekeeping rides along with logins, which are rare enough for it.
    await pool.query(`DELETE FROM admin_sessions WHERE expires_at <= now()`);
    await pool.query(
      `INSERT INTO admin_sessions (token_hash, admin_id, expires_at) VALUES ($1, $2, $3)`,
      [tokenHash, adminId, expiresAt],
    );
  },
  getAdminBySession: (tokenHash) =>
    one<AdminUserRow>(
      `SELECT a.* FROM admin_sessions s JOIN admin_users a ON a.id = s.admin_id
        WHERE s.token_hash = $1 AND s.expires_at > now()`,
      [tokenHash],
    ),
  async deleteAdminSession(tokenHash) {
    await pool.query(`DELETE FROM admin_sessions WHERE token_hash = $1`, [tokenHash]);
  },
  async deleteAdminSessions(adminId, exceptHash) {
    await pool.query(`DELETE FROM admin_sessions WHERE admin_id = $1 AND token_hash <> $2`, [adminId, exceptHash ?? '']);
  },

  async createPasswordToken(tokenHash, adminId, expiresAt) {
    await this.deletePasswordTokens(adminId);
    await pool.query(
      `INSERT INTO admin_password_tokens (token_hash, admin_id, expires_at) VALUES ($1, $2, $3)`,
      [tokenHash, adminId, expiresAt],
    );
  },
  // DELETE ... RETURNING makes "use once" atomic: of two simultaneous requests
  // with the same link, only one gets the row back.
  takePasswordToken: (tokenHash) =>
    one<AdminUserRow>(
      `WITH used AS (DELETE FROM admin_password_tokens WHERE token_hash = $1 RETURNING admin_id, expires_at)
       SELECT a.* FROM used JOIN admin_users a ON a.id = used.admin_id WHERE used.expires_at > now()`,
      [tokenHash],
    ),
  async deletePasswordTokens(adminId) {
    await pool.query(`DELETE FROM admin_password_tokens WHERE admin_id = $1`, [adminId]);
  },

  async addAudit(a) {
    await pool.query(
      `INSERT INTO admin_audit (admin_id, admin_email, action, detail) VALUES ($1, $2, $3, $4)`,
      [a.admin_id, a.admin_email, a.action, a.detail],
    );
  },
  listAudit: (limit) =>
    many<AuditRow>(`SELECT id, admin_email, action, detail, created_at FROM admin_audit ORDER BY created_at DESC LIMIT $1`, [limit]),
};
