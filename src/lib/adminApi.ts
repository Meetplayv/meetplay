// Client for the staff area. Deliberately separate from lib/api.ts: that one
// attaches customer tokens, while staff sign in with an httpOnly cookie that
// JavaScript never sees.
import { getServerUrl } from './api';

export type Role = 'owner' | 'manager' | 'support' | 'analyst';
export type Permission =
  | 'insights.view' | 'feedback.view' | 'feedback.identity' | 'feedback.manage'
  | 'users.view' | 'export' | 'team.manage';

export interface Admin {
  id: string;
  email: string;
  name: string;
  role: Role;
  disabled: boolean;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}
export interface Session {
  admin: Admin;
  permissions: Permission[];
}

export interface WindowTotals {
  activePeople: number;
  activeAccounts: number;
  activeGuests: number;
  signups: number;
  calls: number;
  minutes: number;
  avgMinutesPerVisit: number | null;
  avgPeoplePerCall: number | null;
  avgRating: number | null;
  feedbackCount: number;
  responseRate: number | null;
}
export interface Insights {
  range: { from: string; to: string; days: number };
  timeZone: string;
  registeredUsers: number;
  knownGuests: number;
  active: { day: number; week: number; month: number };
  current: WindowTotals;
  previous: WindowTotals;
  newPeople: number;
  returningPeople: number;
  retention: number | null;
  frequency: Array<{ label: string; people: number }>;
  daily: Array<{ day: string; accounts: number; guests: number; calls: number; rating: number | null }>;
  heat: number[][];
  features: Array<{ label: string; percent: number }>;
}

export type FeedbackStatus = 'new' | 'reviewed' | 'resolved';
export interface FeedbackItem {
  id: string;
  rating: number;
  issues: string[];
  comment: string | null;
  isHost: boolean;
  status: FeedbackStatus;
  handledBy: string | null;
  handledAt: string | null;
  createdAt: string;
  /** Null when this role may not see who wrote it. */
  person: { name: string; email: string | null; registered: boolean } | null;
}
export interface Paged<T> {
  items: T[];
  total: number;
  pageSize: number;
}
export interface FeedbackPage extends Paged<FeedbackItem> {
  summary: {
    count: number;
    open: number;
    avgRating: number | null;
    ratings: Array<{ rating: number; count: number }>;
    issues: Array<{ issue: string; count: number }>;
  };
}

export type Activity = 'active' | 'slipping' | 'inactive' | 'never';
export interface UserItem {
  type: 'account' | 'guest';
  name: string;
  email: string | null;
  firstSeen: string;
  lastSeen: string | null;
  calls: number;
  activeDays: number;
  minutes: number;
  feedbackCount: number;
  avgRating: number | null;
  activity: Activity;
}
export interface UsersPage extends Paged<UserItem> {
  summary: { accounts: number; guests: number; active: number; slipping: number; inactive: number };
}
/** How a new or reset team member gets in. The password is only set when no email went out. */
export interface Access {
  emailed: boolean;
  temporaryPassword: string | null;
}
export interface AuditEntry {
  id: string;
  admin_email: string;
  action: string;
  detail: string | null;
  created_at: string;
}

type Query = Record<string, string | number | undefined>;

export function adminUrl(path: string, query: Query = {}): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== '') params.set(k, String(v));
  const qs = params.toString();
  return `${getServerUrl()}/api/admin/${path}${qs ? `?${qs}` : ''}`;
}

/** Called when the server says the session is over, so the app can show the login form. */
let onSignedOut: () => void = () => {};
export function setSignedOutHandler(fn: () => void) {
  onSignedOut = fn;
}

async function request<T>(method: string, path: string, body?: unknown, query?: Query): Promise<T> {
  const res = await fetch(adminUrl(path, query), {
    method,
    headers: {
      'X-MeetPlay-Admin': '1',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && path !== 'login') onSignedOut();
    throw new Error(data?.error ?? `Request failed (${res.status})`);
  }
  return data as T;
}

export const adminApi = {
  me: () => request<Session>('GET', 'me'),
  login: (email: string, password: string) => request<Session>('POST', 'login', { email, password }),
  logout: () => request('POST', 'logout'),
  forgotPassword: (email: string) => request<{ emailAvailable: boolean }>('POST', 'forgot-password', { email }),
  setPassword: (token: string, password: string) =>
    request<{ email: string }>('POST', 'set-password', { token, password }),
  changePassword: (current: string, next: string) => request<Session>('POST', 'password', { current, next }),
  insights: (days: number) =>
    request<Insights>('GET', 'insights', undefined, {
      days,
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }),
  feedback: (q: Query) => request<FeedbackPage>('GET', 'feedback', undefined, q),
  setFeedbackStatus: (id: string, status: FeedbackStatus) =>
    request<Pick<FeedbackItem, 'status' | 'handledBy' | 'handledAt'>>('PATCH', `feedback/${id}`, { status }),
  users: (q: Query) => request<UsersPage>('GET', 'users', undefined, q),
  team: () => request<{ emailAvailable: boolean; members: Admin[]; roles: Record<Role, Permission[]> }>('GET', 'team'),
  addMember: (m: { email: string; name: string; role: Role }) =>
    request<{ member: Admin } & Access>('POST', 'team', m),
  updateMember: (id: string, patch: { role?: Role; disabled?: boolean }) =>
    request<{ member: Admin }>('PATCH', `team/${id}`, patch),
  resetPassword: (id: string) => request<Access>('POST', `team/${id}/reset-password`),
  audit: () => request<{ entries: AuditEntry[] }>('GET', 'audit'),
};
