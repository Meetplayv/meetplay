// Row shapes shared by both backends of the admin store. Timestamps are always
// ISO strings here: Postgres returns Date objects, and letting that difference
// escape is exactly the dev/prod divergence this project keeps getting bitten by.

export type CallFeature = 'captions' | 'recording' | 'games' | 'chat';
export type FeedbackStatus = 'new' | 'reviewed' | 'resolved';
export type AdminRole = 'owner' | 'manager' | 'support' | 'analyst';

export interface CallRow {
  room_id: string;
  started_at: string;
  ended_at: string | null;
  captions_used: boolean;
  recording_used: boolean;
  games_used: boolean;
  chat_used: boolean;
}

export interface AttendanceFact {
  participant_id: string;
  /** UTC day, YYYY-MM-DD. */
  day: string;
  room_id: string;
  /** `user:<id>` for accounts, `guest:<browser id>` for guests. */
  person_key: string;
  user_id: string | null;
  display_name: string | null;
  is_host: boolean;
  joined_at: string;
  last_seen_at: string;
  /** Null when the duration is unknown (calls older than presence tracking). */
  seconds: number | null;
}

export interface FeedbackRow {
  id: string;
  room_id: string;
  person_key: string;
  user_id: string | null;
  display_name: string | null;
  is_host: boolean;
  rating: number;
  issues: string[];
  comment: string | null;
  source: string;
  status: FeedbackStatus;
  handled_by: string | null;
  handled_at: string | null;
  created_at: string;
}

export type NewFeedback = Pick<
  FeedbackRow,
  'room_id' | 'person_key' | 'user_id' | 'display_name' | 'is_host' | 'rating' | 'issues' | 'comment' | 'source'
>;

export interface AccountRow {
  id: string;
  email: string | null;
  name: string | null;
  created_at: string;
}

export interface AdminUserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  role: AdminRole;
  must_change_password: boolean;
  disabled: boolean;
  last_login_at: string | null;
  created_at: string;
}

export interface AuditRow {
  id: string;
  admin_email: string;
  action: string;
  detail: string | null;
  created_at: string;
}

export interface AdminStore {
  recordCallStart(roomId: string): Promise<void>;
  recordCallEnd(roomId: string): Promise<void>;
  markCallFeature(roomId: string, feature: CallFeature): Promise<void>;
  /** Upsert the (participant, day) row and add `seconds` to it. */
  addAttendance(
    fact: Omit<AttendanceFact, 'joined_at' | 'last_seen_at' | 'seconds'>,
    seconds: number,
  ): Promise<void>;
  getAttendanceByParticipant(participantId: string): Promise<AttendanceFact | null>;
  listCalls(): Promise<CallRow[]>;
  listAttendance(): Promise<AttendanceFact[]>;
  listAccounts(): Promise<AccountRow[]>;

  /** False when this person already answered for this call. */
  insertFeedback(row: NewFeedback): Promise<boolean>;
  hasFeedback(roomId: string, personKey: string): Promise<boolean>;
  /** Newest first. */
  listFeedback(): Promise<FeedbackRow[]>;
  setFeedbackStatus(id: string, status: FeedbackStatus, by: string): Promise<FeedbackRow | null>;

  /** Null when the email is already taken. */
  createAdmin(
    row: Pick<AdminUserRow, 'email' | 'name' | 'password_hash' | 'role' | 'must_change_password'>,
  ): Promise<AdminUserRow | null>;
  getAdminByEmail(email: string): Promise<AdminUserRow | null>;
  getAdminById(id: string): Promise<AdminUserRow | null>;
  listAdmins(): Promise<AdminUserRow[]>;
  updateAdmin(
    id: string,
    patch: Partial<
      Pick<AdminUserRow, 'name' | 'role' | 'disabled' | 'password_hash' | 'must_change_password' | 'last_login_at'>
    >,
  ): Promise<AdminUserRow | null>;

  createAdminSession(tokenHash: string, adminId: string, expiresAt: string): Promise<void>;
  /** The admin behind a live session, or null when expired/unknown. */
  getAdminBySession(tokenHash: string): Promise<AdminUserRow | null>;
  deleteAdminSession(tokenHash: string): Promise<void>;
  /** Sign an admin out everywhere, optionally keeping one session. */
  deleteAdminSessions(adminId: string, exceptHash?: string): Promise<void>;

  /** Replaces any earlier link for this admin, so only the newest one works. */
  createPasswordToken(tokenHash: string, adminId: string, expiresAt: string): Promise<void>;
  /** Consume a link: returns its admin exactly once, null if used or expired. */
  takePasswordToken(tokenHash: string): Promise<AdminUserRow | null>;
  deletePasswordTokens(adminId: string): Promise<void>;

  addAudit(row: { admin_id: string | null; admin_email: string; action: string; detail: string | null }): Promise<void>;
  listAudit(limit: number): Promise<AuditRow[]>;
}
