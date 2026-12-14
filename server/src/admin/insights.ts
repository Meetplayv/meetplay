// Every number in the admin area, as pure functions over the stored facts.
//
// Computed here rather than in SQL so the in-memory and Postgres backends
// cannot disagree. That means loading the whole usage history per request,
// which is fine for tens of thousands of rows; past that, move the aggregation
// into SQL.
import type { AccountRow, AttendanceFact, CallRow, FeedbackRow } from '../db/adminTypes.js';

export interface Facts {
  calls: CallRow[];
  attendance: AttendanceFact[];
  accounts: AccountRow[];
  feedback: FeedbackRow[];
}

const DAY_MS = 86_400_000;
export const dayOf = (t: number | string) => new Date(t).toISOString().slice(0, 10);
const shiftDay = (day: string, by: number) => dayOf(Date.parse(day) + by * DAY_MS);
const uniq = <T>(items: T[]) => new Set(items).size;
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const round = (x: number | null, dp = 1) => (x === null ? null : Number(x.toFixed(dp)));
const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : null);

function groupBy<T>(items: T[], key: (t: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = out.get(k);
    if (list) list.push(item);
    else out.set(k, [item]);
  }
  return out;
}

/** Headline numbers for one window of days, inclusive. */
function windowTotals(f: Facts, from: string, to: string) {
  const inRange = (day: string) => day >= from && day <= to;
  const att = f.attendance.filter((a) => inRange(a.day));
  const calls = f.calls.filter((c) => inRange(dayOf(c.started_at)));
  const feedback = f.feedback.filter((x) => inRange(dayOf(x.created_at)));

  const perVisit = [...groupBy(att, (a) => `${a.room_id}|${a.person_key}`).values()];
  const visitSeconds = perVisit
    .filter((rows) => rows.some((r) => r.seconds !== null))
    .map((rows) => rows.reduce((n, r) => n + (r.seconds ?? 0), 0));
  const byRoom = groupBy(att, (a) => a.room_id);

  return {
    activePeople: uniq(att.map((a) => a.person_key)),
    activeAccounts: uniq(att.filter((a) => a.user_id).map((a) => a.person_key)),
    activeGuests: uniq(att.filter((a) => !a.user_id).map((a) => a.person_key)),
    signups: f.accounts.filter((u) => inRange(dayOf(u.created_at))).length,
    calls: calls.length,
    minutes: Math.round(visitSeconds.reduce((a, b) => a + b, 0) / 60),
    avgMinutesPerVisit: round((mean(visitSeconds) ?? NaN) / 60 || null),
    avgPeoplePerCall: round(mean([...byRoom.values()].map((rows) => uniq(rows.map((r) => r.person_key))))),
    avgRating: round(mean(feedback.map((x) => x.rating)), 2),
    feedbackCount: feedback.length,
    responseRate: pct(feedback.length, perVisit.length),
  };
}

export function computeInsights(f: Facts, days: number, tz: string, now = Date.now()) {
  const today = dayOf(now);
  const from = shiftDay(today, -(days - 1));
  const prevTo = shiftDay(from, -1);
  const prevFrom = shiftDay(prevTo, -(days - 1));

  const att = f.attendance.filter((a) => a.day >= from && a.day <= today);
  const prevPeople = new Set(
    f.attendance.filter((a) => a.day >= prevFrom && a.day <= prevTo).map((a) => a.person_key),
  );
  const people = groupBy(att, (a) => a.person_key);

  const firstSeen = new Map<string, string>();
  for (const a of f.attendance) {
    const cur = firstSeen.get(a.person_key);
    if (!cur || a.day < cur) firstSeen.set(a.person_key, a.day);
  }

  // How often: distinct days each person was on a call in this window.
  const frequency = [
    { label: '1 day', min: 1, max: 1, people: 0 },
    { label: '2–3 days', min: 2, max: 3, people: 0 },
    { label: '4–7 days', min: 4, max: 7, people: 0 },
    { label: '8+ days', min: 8, max: Infinity, people: 0 },
  ];
  for (const rows of people.values()) {
    const n = uniq(rows.map((r) => r.day));
    frequency.find((b) => n >= b.min && n <= b.max)!.people++;
  }

  const attByDay = groupBy(att, (a) => a.day);
  const callsByDay = groupBy(f.calls, (c) => dayOf(c.started_at));
  const feedbackByDay = groupBy(f.feedback, (x) => dayOf(x.created_at));
  const daily = Array.from({ length: days }, (_, i) => {
    const day = shiftDay(from, i);
    const rows = attByDay.get(day) ?? [];
    return {
      day,
      accounts: uniq(rows.filter((r) => r.user_id).map((r) => r.person_key)),
      guests: uniq(rows.filter((r) => !r.user_id).map((r) => r.person_key)),
      calls: callsByDay.get(day)?.length ?? 0,
      rating: round(mean((feedbackByDay.get(day) ?? []).map((x) => x.rating)), 2),
    };
  });

  // Busiest times, in the viewer's own time zone. [weekday Mon..Sun][hour].
  const heat = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, weekday: 'short', hour: 'numeric', hourCycle: 'h23',
  });
  const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  for (const a of att) {
    const parts = fmt.formatToParts(new Date(a.joined_at));
    const wd = WEEKDAYS.indexOf(parts.find((p) => p.type === 'weekday')!.value);
    heat[wd][Number(parts.find((p) => p.type === 'hour')!.value)]++;
  }

  const calls = f.calls.filter((c) => dayOf(c.started_at) >= from && dayOf(c.started_at) <= today);
  const share = (key: 'captions_used' | 'games_used' | 'chat_used' | 'recording_used') =>
    pct(calls.filter((c) => c[key]).length, calls.length) ?? 0;

  const active = (n: number) =>
    uniq(f.attendance.filter((a) => a.day > shiftDay(today, -n) && a.day <= today).map((a) => a.person_key));

  return {
    range: { from, to: today, days },
    registeredUsers: f.accounts.length,
    knownGuests: uniq(f.attendance.filter((a) => !a.user_id).map((a) => a.person_key)),
    active: { day: active(1), week: active(7), month: active(30) },
    current: windowTotals(f, from, today),
    previous: windowTotals(f, prevFrom, prevTo),
    newPeople: [...people.keys()].filter((k) => firstSeen.get(k)! >= from).length,
    returningPeople: [...people.keys()].filter((k) => firstSeen.get(k)! < from).length,
    /** Of everyone active in the previous window, how many came back in this one. */
    retention: pct([...prevPeople].filter((k) => people.has(k)).length, prevPeople.size),
    frequency: frequency.map(({ label, people: n }) => ({ label, people: n })),
    daily,
    heat,
    features: [
      { label: 'Captions', percent: share('captions_used') },
      { label: 'Games', percent: share('games_used') },
      { label: 'Chat', percent: share('chat_used') },
      { label: 'Recording', percent: share('recording_used') },
    ],
  };
}

export type Activity = 'active' | 'slipping' | 'inactive' | 'never';

export interface UserSummary {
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

function activityOf(lastSeen: string | null, now: number): Activity {
  if (!lastSeen) return 'never';
  const age = now - Date.parse(lastSeen);
  return age <= 7 * DAY_MS ? 'active' : age <= 30 * DAY_MS ? 'slipping' : 'inactive';
}

/** One row per account (even with no calls yet) and per guest browser. */
export function summariseUsers(f: Facts, now = Date.now()): UserSummary[] {
  const att = groupBy(f.attendance, (a) => a.person_key);
  const fb = groupBy(f.feedback, (x) => x.person_key);
  const accounts = new Map(f.accounts.map((u) => [`user:${u.id}`, u]));

  return [...new Set([...accounts.keys(), ...att.keys()])]
    .map((key): UserSummary => {
      const account = accounts.get(key);
      const rows = [...(att.get(key) ?? [])].sort((a, b) => (a.last_seen_at < b.last_seen_at ? 1 : -1));
      const ratings = (fb.get(key) ?? []).map((x) => x.rating);
      const lastSeen = rows[0]?.last_seen_at ?? null;
      // Whoever creates a room is stored as "Host", which names nobody.
      const callName = rows.find((r) => r.display_name && r.display_name !== 'Host')?.display_name;
      return {
        type: account ? 'account' : 'guest',
        name: account?.name || callName || account?.email || (rows.some((r) => r.is_host) ? 'Unnamed host' : 'Unnamed guest'),
        email: account?.email ?? null,
        firstSeen: [account?.created_at, ...rows.map((r) => r.joined_at)].filter((t): t is string => !!t).sort()[0],
        lastSeen,
        calls: uniq(rows.map((r) => r.room_id)),
        activeDays: uniq(rows.map((r) => r.day)),
        minutes: Math.round(rows.reduce((n, r) => n + (r.seconds ?? 0), 0) / 60),
        feedbackCount: ratings.length,
        avgRating: round(mean(ratings)),
        activity: activityOf(lastSeen, now),
      };
    })
    .sort((a, b) => ((a.lastSeen ?? '') < (b.lastSeen ?? '') ? 1 : -1));
}

export function summariseFeedback(rows: FeedbackRow[]) {
  const issues = new Map<string, number>();
  for (const r of rows) for (const i of r.issues) issues.set(i, (issues.get(i) ?? 0) + 1);
  return {
    count: rows.length,
    avgRating: round(mean(rows.map((r) => r.rating)), 2),
    ratings: [5, 4, 3, 2, 1].map((n) => ({ rating: n, count: rows.filter((r) => r.rating === n).length })),
    issues: [...issues].map(([issue, count]) => ({ issue, count })).sort((a, b) => b.count - a.count),
    open: rows.filter((r) => r.status === 'new').length,
  };
}
