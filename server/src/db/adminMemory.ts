import { v4 as uuid } from 'uuid';
import { listUsers } from './memory.js';
import type {
  AdminStore, AdminUserRow, AttendanceFact, AuditRow, CallRow, FeedbackRow,
} from './adminTypes.js';

const calls = new Map<string, CallRow>();
const attendance = new Map<string, AttendanceFact>();
const feedback = new Map<string, FeedbackRow>();
const admins = new Map<string, AdminUserRow>();
const sessions = new Map<string, { adminId: string; expiresAt: string }>();
const passwordTokens = new Map<string, { adminId: string; expiresAt: string }>();
const audit: AuditRow[] = [];

const now = () => new Date().toISOString();

function call(roomId: string): CallRow {
  let row = calls.get(roomId);
  if (!row) {
    row = {
      room_id: roomId, started_at: now(), ended_at: null,
      captions_used: false, recording_used: false, games_used: false, chat_used: false,
    };
    calls.set(roomId, row);
  }
  return row;
}

export const memoryAdminStore: AdminStore = {
  async recordCallStart(roomId) {
    call(roomId);
  },
  async recordCallEnd(roomId) {
    const row = calls.get(roomId);
    if (row && !row.ended_at) row.ended_at = now();
  },
  async markCallFeature(roomId, feature) {
    call(roomId)[`${feature}_used`] = true;
  },
  async addAttendance(fact, seconds) {
    const key = `${fact.participant_id}:${fact.day}`;
    const row = attendance.get(key);
    if (row) {
      row.seconds = (row.seconds ?? 0) + seconds;
      row.last_seen_at = now();
      row.is_host = row.is_host || fact.is_host;
    } else {
      attendance.set(key, { ...fact, joined_at: now(), last_seen_at: now(), seconds });
    }
  },
  async getAttendanceByParticipant(participantId) {
    return [...attendance.values()].find((a) => a.participant_id === participantId) ?? null;
  },
  async listCalls() {
    return [...calls.values()];
  },
  async listAttendance() {
    return [...attendance.values()];
  },
  async listAccounts() {
    return (await listUsers()).map(({ id, email, name, created_at }) => ({ id, email, name, created_at }));
  },

  async insertFeedback(row) {
    if (await this.hasFeedback(row.room_id, row.person_key)) return false;
    const id = uuid();
    feedback.set(id, { ...row, id, status: 'new', handled_by: null, handled_at: null, created_at: now() });
    return true;
  },
  async hasFeedback(roomId, personKey) {
    return [...feedback.values()].some((f) => f.room_id === roomId && f.person_key === personKey);
  },
  async listFeedback() {
    return [...feedback.values()].reverse();
  },
  async setFeedbackStatus(id, status, by) {
    const row = feedback.get(id);
    if (!row) return null;
    Object.assign(row, { status, handled_by: by, handled_at: now() });
    return row;
  },

  async createAdmin(row) {
    if (await this.getAdminByEmail(row.email)) return null;
    const created: AdminUserRow = { ...row, id: uuid(), disabled: false, last_login_at: null, created_at: now() };
    admins.set(created.id, created);
    return { ...created };
  },
  async getAdminByEmail(email) {
    const row = [...admins.values()].find((a) => a.email === email);
    return row ? { ...row } : null;
  },
  async getAdminById(id) {
    const row = admins.get(id);
    return row ? { ...row } : null;
  },
  async listAdmins() {
    return [...admins.values()].map((a) => ({ ...a }));
  },
  async updateAdmin(id, patch) {
    const row = admins.get(id);
    if (!row) return null;
    Object.assign(row, patch);
    return { ...row };
  },

  async createAdminSession(tokenHash, adminId, expiresAt) {
    sessions.set(tokenHash, { adminId, expiresAt });
  },
  async getAdminBySession(tokenHash) {
    const s = sessions.get(tokenHash);
    if (!s) return null;
    if (s.expiresAt <= now()) {
      sessions.delete(tokenHash);
      return null;
    }
    return this.getAdminById(s.adminId);
  },
  async deleteAdminSession(tokenHash) {
    sessions.delete(tokenHash);
  },
  async deleteAdminSessions(adminId, exceptHash) {
    for (const [hash, s] of sessions) {
      if (s.adminId === adminId && hash !== exceptHash) sessions.delete(hash);
    }
  },

  async createPasswordToken(tokenHash, adminId, expiresAt) {
    await this.deletePasswordTokens(adminId);
    passwordTokens.set(tokenHash, { adminId, expiresAt });
  },
  async takePasswordToken(tokenHash) {
    const t = passwordTokens.get(tokenHash);
    passwordTokens.delete(tokenHash);
    return t && t.expiresAt > now() ? this.getAdminById(t.adminId) : null;
  },
  async deletePasswordTokens(adminId) {
    for (const [hash, t] of passwordTokens) if (t.adminId === adminId) passwordTokens.delete(hash);
  },

  async addAudit({ admin_email, action, detail }) {
    audit.unshift({ id: uuid(), admin_email, action, detail, created_at: now() });
  },
  async listAudit(limit) {
    return audit.slice(0, limit);
  },
};
