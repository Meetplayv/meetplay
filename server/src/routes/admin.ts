import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { adminStore } from '../db/adminStore.js';
import type { AdminUserRow, FeedbackRow } from '../db/adminTypes.js';
import {
  currentAdmin, endSession, newPasswordToken, passwordProblem, requireAdmin, requirePermission,
  sessionHash, sha256, startSession, temporaryPassword,
} from '../admin/auth.js';
import { can, ROLES } from '../admin/permissions.js';
import {
  computeInsights, dayOf, summariseFeedback, summariseUsers, type Facts, type UserSummary,
} from '../admin/insights.js';
import { emailConfigured, sendInvite, sendPasswordReset } from '../admin/email.js';
import { toCsv } from '../admin/csv.js';
import { hashPassword, verifyPassword } from '../utils/password.js';
import { checkPasswordAttempt, clearPasswordAttempts, recordPasswordFailure } from '../utils/passwordGuard.js';
import { isUuid } from '../utils/ids.js';

const INVITE_HOURS = 72;
const RESET_HOURS = 1;
/** Minimum gap between reset emails to one person, so nobody's inbox can be flooded. */
const RESET_GAP_MS = 2 * 60_000;

const PAGE_SIZE = 25;
const DAY_MS = 86_400_000;

const Role = z.enum(['owner', 'manager', 'support', 'analyst']);
const Days = z.coerce.number().int().min(1).max(365).default(30);
const Page = z.coerce.number().int().min(1).default(1);
const Email = z.string().trim().toLowerCase().email().max(200);
const Name = z.string().trim().min(1).max(80);

const FeedbackQuery = z.object({
  days: Days,
  page: Page,
  status: z.enum(['new', 'reviewed', 'resolved']).optional(),
  rating: z.coerce.number().int().min(1).max(5).optional(),
  q: z.string().max(100).default(''),
});
const UsersQuery = z.object({
  page: Page,
  type: z.enum(['account', 'guest']).optional(),
  activity: z.enum(['active', 'slipping', 'inactive', 'never']).optional(),
  q: z.string().max(100).default(''),
});

// Compared against when the email is unknown, so a wrong email takes as long
// as a wrong password and the response time does not reveal which accounts exist.
const DUMMY_HASH = await hashPassword(temporaryPassword());

const publicAdmin = (a: AdminUserRow) => ({
  id: a.id,
  email: a.email,
  name: a.name,
  role: a.role,
  disabled: a.disabled,
  mustChangePassword: a.must_change_password,
  lastLoginAt: a.last_login_at,
  createdAt: a.created_at,
});
const session = (a: AdminUserRow) => ({ admin: publicAdmin(a), permissions: ROLES[a.role] ?? [] });

function audit(a: AdminUserRow, action: string, detail: string | null = null) {
  return adminStore.addAudit({ admin_id: a.id, admin_email: a.email, action, detail });
}

async function loadFacts(): Promise<Facts> {
  const [calls, attendance, accounts, feedback] = await Promise.all([
    adminStore.listCalls(), adminStore.listAttendance(), adminStore.listAccounts(), adminStore.listFeedback(),
  ]);
  return { calls, attendance, accounts, feedback };
}

function sendCsv(reply: FastifyReply, name: string, csv: string) {
  return reply
    .header('Content-Type', 'text/csv; charset=utf-8')
    .header('Content-Disposition', `attachment; filename="meetplay-${name}-${dayOf(Date.now())}.csv"`)
    .send(csv);
}

const paginate = <T>(rows: T[], page: number) => ({
  total: rows.length,
  pageSize: PAGE_SIZE,
  items: rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
});

export async function adminRoutes(app: FastifyInstance) {
  // Nothing here may sit in a shared or browser cache after sign-out.
  app.addHook('onSend', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
  });

  // Bad query/body input is the caller's mistake, so it must not become a 500.
  const parse = <S extends z.ZodTypeAny>(schema: S, input: unknown): z.output<S> => {
    const r = schema.safeParse(input ?? {});
    if (!r.success) {
      const issue = r.error.issues[0];
      throw Object.assign(new Error(`${issue.path.join('.') || 'request'}: ${issue.message}`), { statusCode: 400 });
    }
    return r.data;
  };

  // ── Session ──────────────────────────────────────────────────────────

  app.post(
    '/api/admin/login',
    { config: { rateLimit: { max: 10, timeWindow: 60_000 } } },
    async (req, reply) => {
      const { email, password } = parse(
        z.object({ email: z.string().trim().toLowerCase().max(200), password: z.string().max(200) }),
        req.body,
      );
      const bucket = `admin:${email}`;
      if (!checkPasswordAttempt(bucket, req.ip).allowed) {
        return reply.code(429).send({ error: 'Too many failed attempts. Try again in 15 minutes.' });
      }
      const admin = await adminStore.getAdminByEmail(email);
      const ok = await verifyPassword(password, admin?.password_hash ?? DUMMY_HASH);
      if (!admin || !ok || admin.disabled) {
        recordPasswordFailure(bucket, req.ip);
        req.log.warn({ event: 'admin.login_failed' }, 'admin login failed');
        return reply.code(401).send({ error: 'Wrong email or password' });
      }
      clearPasswordAttempts(bucket, req.ip);
      await startSession(reply, admin.id);
      const updated = await adminStore.updateAdmin(admin.id, { last_login_at: new Date().toISOString() });
      await audit(admin, 'Signed in');
      return session(updated ?? admin);
    },
  );

  const lastReset = new Map<string, number>();

  // Says the same thing whether or not the account exists, and does not wait
  // for the email, so neither the reply nor its timing reveals who is staff.
  app.post(
    '/api/admin/forgot-password',
    { config: { rateLimit: { max: 5, timeWindow: 60_000 } } },
    async (req) => {
      const { email } = parse(z.object({ email: Email }), req.body);
      if (!emailConfigured()) return { emailAvailable: false };
      void (async () => {
        const admin = await adminStore.getAdminByEmail(email);
        if (!admin || admin.disabled) return;
        if (Date.now() - (lastReset.get(admin.id) ?? 0) < RESET_GAP_MS) return;
        lastReset.set(admin.id, Date.now());
        const sent = await sendPasswordReset(admin.email, admin.name, await newPasswordToken(admin.id, RESET_HOURS));
        if (!sent) lastReset.delete(admin.id);
        await audit(admin, 'Requested a password reset', sent ? null : 'Email could not be sent');
      })().catch((e) => req.log.error({ err: e }, 'password reset failed'));
      return { emailAvailable: true };
    },
  );

  /** Finish an invitation or a reset, using the one-time token from the email. */
  app.post(
    '/api/admin/set-password',
    { config: { rateLimit: { max: 10, timeWindow: 60_000 } } },
    async (req, reply) => {
      const { token, password } = parse(z.object({ token: z.string().max(200), password: z.string().max(200) }), req.body);
      // Checked first, so a password that is too short does not use up the link.
      const problem = passwordProblem(password);
      if (problem) return reply.code(400).send({ error: problem });
      const admin = await adminStore.takePasswordToken(sha256(token));
      if (!admin || admin.disabled) {
        return reply.code(400).send({ error: 'This link has expired or was already used. Ask for a new one.' });
      }
      await adminStore.updateAdmin(admin.id, {
        password_hash: await hashPassword(password), must_change_password: false,
      });
      await adminStore.deleteAdminSessions(admin.id);
      clearPasswordAttempts(`admin:${admin.email}`, req.ip);
      await audit(admin, 'Set a password from an email link');
      return { email: admin.email };
    },
  );

  app.post('/api/admin/logout', { preHandler: requireAdmin }, async (req, reply) => {
    await endSession(req, reply);
    return { ok: true };
  });

  app.get('/api/admin/me', { preHandler: requireAdmin }, async (req) => session(currentAdmin(req)));

  app.post(
    '/api/admin/password',
    { preHandler: requireAdmin, config: { rateLimit: { max: 10, timeWindow: 60_000 } } },
    async (req, reply) => {
      const admin = currentAdmin(req);
      const { current, next } = parse(z.object({ current: z.string().max(200), next: z.string().max(200) }), req.body);
      const problem = passwordProblem(next);
      if (problem) return reply.code(400).send({ error: problem });
      if (!(await verifyPassword(current, admin.password_hash))) {
        return reply.code(400).send({ error: 'Current password is wrong' });
      }
      if (next === current) return reply.code(400).send({ error: 'Choose a different password' });
      const updated = await adminStore.updateAdmin(admin.id, {
        password_hash: await hashPassword(next),
        must_change_password: false,
      });
      await adminStore.deleteAdminSessions(admin.id, sessionHash(req) ?? undefined);
      await adminStore.deletePasswordTokens(admin.id);
      await audit(admin, 'Changed own password');
      return session(updated!);
    },
  );

  // ── Insights ─────────────────────────────────────────────────────────

  app.get('/api/admin/insights', { preHandler: requirePermission('insights.view') }, async (req) => {
    const { days, tz } = parse(z.object({ days: Days, tz: z.string().max(60).default('UTC') }), req.query);
    let zone = tz;
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz });
    } catch {
      zone = 'UTC';
    }
    return { ...computeInsights(await loadFacts(), days, zone), timeZone: zone };
  });

  // ── Feedback ─────────────────────────────────────────────────────────

  /** Feedback in the date range, plus the subset matching the other filters. */
  async function queryFeedback(admin: AdminUserRow, q: z.output<typeof FeedbackQuery>) {
    const named = can(admin.role, 'feedback.identity');
    const since = dayOf(Date.now() - (q.days - 1) * DAY_MS);
    const [all, accounts] = await Promise.all([
      adminStore.listFeedback(),
      named ? adminStore.listAccounts() : Promise.resolve([]),
    ]);
    const byId = new Map(accounts.map((u) => [u.id, u]));
    const inRange = all.filter((f) => dayOf(f.created_at) >= since);

    const view = (f: FeedbackRow) => {
      const account = f.user_id ? byId.get(f.user_id) : undefined;
      return {
        id: f.id,
        rating: f.rating,
        issues: f.issues,
        comment: f.comment,
        source: f.source,
        isHost: f.is_host,
        status: f.status,
        handledBy: f.handled_by,
        handledAt: f.handled_at,
        createdAt: f.created_at,
        person: named
          ? { name: account?.name || f.display_name || 'Unnamed', email: account?.email ?? null, registered: Boolean(f.user_id) }
          : null,
      };
    };
    const needle = q.q.trim().toLowerCase();
    const matching = inRange
      .filter((f) => (!q.status || f.status === q.status) && (!q.rating || f.rating === q.rating))
      .map(view)
      // Searches only what the caller can see, so an analyst cannot probe names.
      .filter(
        (f) =>
          !needle ||
          [f.comment, f.person?.name, f.person?.email].some((s) => s?.toLowerCase().includes(needle)),
      );
    return { inRange, matching };
  }

  app.get('/api/admin/feedback', { preHandler: requirePermission('feedback.view') }, async (req) => {
    const q = parse(FeedbackQuery, req.query);
    const { inRange, matching } = await queryFeedback(currentAdmin(req), q);
    return { summary: summariseFeedback(inRange), ...paginate(matching, q.page) };
  });

  app.get('/api/admin/feedback.csv', { preHandler: requirePermission('export') }, async (req, reply) => {
    const admin = currentAdmin(req);
    const { matching } = await queryFeedback(admin, parse(FeedbackQuery, req.query));
    await audit(admin, 'Exported feedback', `${matching.length} rows`);
    return sendCsv(reply, 'feedback', toCsv(
      ['Date', 'Rating', 'Issues', 'Comment', 'Name', 'Email', 'Host', 'Status', 'Handled by'],
      matching.map((f) => [
        f.createdAt, f.rating, f.issues.join('; '), f.comment, f.person?.name ?? null,
        f.person?.email ?? null, f.isHost ? 'yes' : 'no', f.status, f.handledBy,
      ]),
    ));
  });

  app.patch('/api/admin/feedback/:id', { preHandler: requirePermission('feedback.manage') }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { status } = parse(z.object({ status: z.enum(['new', 'reviewed', 'resolved']) }), req.body);
    const admin = currentAdmin(req);
    const row = isUuid(id) ? await adminStore.setFeedbackStatus(id, status, admin.name) : null;
    if (!row) return reply.code(404).send({ error: 'Feedback not found' });
    await audit(admin, 'Updated feedback', `Marked as ${status}`);
    return { status: row.status, handledBy: row.handled_by, handledAt: row.handled_at };
  });

  // ── Users ────────────────────────────────────────────────────────────

  async function queryUsers(q: z.output<typeof UsersQuery>) {
    const all = summariseUsers(await loadFacts());
    const needle = q.q.trim().toLowerCase();
    const rows = all.filter(
      (u) =>
        (!q.type || u.type === q.type) &&
        (!q.activity || u.activity === q.activity) &&
        (!needle || u.name.toLowerCase().includes(needle) || (u.email ?? '').toLowerCase().includes(needle)),
    );
    return { all, rows };
  }

  app.get('/api/admin/users', { preHandler: requirePermission('users.view') }, async (req) => {
    const q = parse(UsersQuery, req.query);
    const { all, rows } = await queryUsers(q);
    const count = (test: (u: UserSummary) => boolean) => all.filter(test).length;
    return {
      summary: {
        accounts: count((u) => u.type === 'account'),
        guests: count((u) => u.type === 'guest'),
        active: count((u) => u.activity === 'active'),
        slipping: count((u) => u.activity === 'slipping'),
        inactive: count((u) => u.activity === 'inactive'),
      },
      ...paginate(rows, q.page),
    };
  });

  app.get('/api/admin/users.csv', { preHandler: requirePermission('export') }, async (req, reply) => {
    const { rows } = await queryUsers(parse(UsersQuery, req.query));
    await audit(currentAdmin(req), 'Exported users', `${rows.length} rows`);
    return sendCsv(reply, 'users', toCsv(
      ['Name', 'Email', 'Type', 'First seen', 'Last seen', 'Calls', 'Active days', 'Minutes', 'Feedback given', 'Average rating', 'Activity'],
      rows.map((u) => [
        u.name, u.email, u.type, u.firstSeen, u.lastSeen, u.calls, u.activeDays, u.minutes,
        u.feedbackCount, u.avgRating, u.activity,
      ]),
    ));
  });

  // ── Team ─────────────────────────────────────────────────────────────

  const team = { preHandler: requirePermission('team.manage') };

  /**
   * Give someone a way in: an emailed link when possible, otherwise a
   * temporary password for the owner to pass on. Any old password stops
   * working either way.
   */
  async function issueAccess(member: AdminUserRow, kind: 'invite' | 'reset') {
    const password = temporaryPassword();
    await adminStore.updateAdmin(member.id, {
      password_hash: await hashPassword(password), must_change_password: true,
    });
    await adminStore.deleteAdminSessions(member.id);
    await adminStore.deletePasswordTokens(member.id);
    if (emailConfigured()) {
      const sent = kind === 'invite'
        ? await sendInvite(member.email, member.name, member.role, await newPasswordToken(member.id, INVITE_HOURS))
        : await sendPasswordReset(member.email, member.name, await newPasswordToken(member.id, RESET_HOURS));
      if (sent) return { emailed: true, temporaryPassword: null };
      await adminStore.deletePasswordTokens(member.id);
    }
    return { emailed: false, temporaryPassword: password };
  }

  app.get('/api/admin/team', team, async () => ({
    emailAvailable: emailConfigured(),
    members: (await adminStore.listAdmins()).map(publicAdmin),
    roles: ROLES,
  }));

  app.post('/api/admin/team', team, async (req, reply) => {
    const { email, name, role } = parse(z.object({ email: Email, name: Name, role: Role }), req.body);
    const created = await adminStore.createAdmin({
      email, name, role, password_hash: await hashPassword(temporaryPassword()), must_change_password: true,
    });
    if (!created) return reply.code(409).send({ error: 'Someone with that email already has access' });
    await audit(currentAdmin(req), 'Added team member', `${email} as ${role}`);
    return reply.code(201).send({ member: publicAdmin(created), ...(await issueAccess(created, 'invite')) });
  });

  app.patch('/api/admin/team/:id', team, async (req, reply) => {
    const { id } = req.params as { id: string };
    const patch = parse(
      z.object({ name: Name.optional(), role: Role.optional(), disabled: z.boolean().optional() }),
      req.body,
    );
    const admin = currentAdmin(req);
    const target = isUuid(id) ? await adminStore.getAdminById(id) : null;
    if (!target) return reply.code(404).send({ error: 'Team member not found' });

    // Owners cannot demote or disable themselves. That alone guarantees at
    // least one working owner always remains: whoever is making the change.
    const losesAccess = patch.disabled === true || (patch.role !== undefined && patch.role !== 'owner');
    if (target.id === admin.id && losesAccess) {
      return reply.code(400).send({ error: 'You cannot remove your own owner access. Ask another owner.' });
    }
    const updated = await adminStore.updateAdmin(target.id, patch);
    if (patch.disabled) {
      await adminStore.deleteAdminSessions(target.id);
      await adminStore.deletePasswordTokens(target.id);
    }

    const changes = [
      patch.role && patch.role !== target.role ? `role ${target.role} → ${patch.role}` : null,
      patch.disabled !== undefined && patch.disabled !== target.disabled ? (patch.disabled ? 'disabled' : 'enabled') : null,
      patch.name && patch.name !== target.name ? `name → ${patch.name}` : null,
    ].filter(Boolean);
    if (changes.length) await audit(admin, 'Changed team member', `${target.email}: ${changes.join(', ')}`);
    return { member: publicAdmin(updated!) };
  });

  app.post('/api/admin/team/:id/reset-password', team, async (req, reply) => {
    const { id } = req.params as { id: string };
    const admin = currentAdmin(req);
    const target = isUuid(id) ? await adminStore.getAdminById(id) : null;
    if (!target) return reply.code(404).send({ error: 'Team member not found' });
    if (target.id === admin.id) return reply.code(400).send({ error: 'Use "Change password" for your own account' });
    if (target.disabled) return reply.code(400).send({ error: 'Enable this person first' });
    const access = await issueAccess(target, 'reset');
    await audit(admin, 'Reset password', target.email);
    return access;
  });

  app.get('/api/admin/audit', team, async () => ({ entries: await adminStore.listAudit(200) }));
}
