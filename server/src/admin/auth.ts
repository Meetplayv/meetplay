// Staff sign-in. Independent of Clerk: there is no signup route, and no
// customer token is ever accepted here.
//
// Sessions are opaque random tokens in an httpOnly cookie, looked up on every
// request. That (rather than a JWT) is what makes "disable this person" and
// role changes take effect on their very next click.
import crypto from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { adminStore, USE_MEMORY } from '../db/adminStore.js';
import type { AdminUserRow } from '../db/adminTypes.js';
import { isProductionMode } from '../config.js';
import { hashPassword } from '../utils/password.js';
import { can, type Permission } from './permissions.js';

const COOKIE = 'meetplay_admin';
const SESSION_HOURS = 12;

export const PASSWORD_MIN = 10;
/** bcrypt silently ignores everything after 72 bytes. */
const PASSWORD_MAX_BYTES = 72;

export function passwordProblem(pw: unknown): string | null {
  if (typeof pw !== 'string' || pw.length < PASSWORD_MIN) {
    return `Password must be at least ${PASSWORD_MIN} characters`;
  }
  if (Buffer.byteLength(pw) > PASSWORD_MAX_BYTES) return 'Password is too long';
  return null;
}

/** Shown to the owner once; the new person must replace it at first login. */
export function temporaryPassword(): string {
  return crypto.randomBytes(12).toString('base64url');
}

export const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

/** The hash of the caller's session token, or null without a cookie. */
export function sessionHash(req: FastifyRequest): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [name, value] = part.trim().split('=');
    if (name === COOKIE && value) return sha256(value);
  }
  return null;
}

/** Create a one-time password link token. Only its hash is stored. */
export async function newPasswordToken(adminId: string, hours: number): Promise<string> {
  const token = crypto.randomBytes(32).toString('base64url');
  await adminStore.createPasswordToken(
    sha256(token), adminId, new Date(Date.now() + hours * 3600_000).toISOString(),
  );
  return token;
}

/**
 * Create the very first owner from ADMIN_OWNER_EMAIL / ADMIN_OWNER_PASSWORD.
 *
 * Only while there are no administrators at all, so leaving the variables set
 * can never bring back a removed person or reset a password.
 */
export async function seedFirstOwner(log: { info(m: string): void; error(m: string): void }): Promise<void> {
  const email = process.env.ADMIN_OWNER_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_OWNER_PASSWORD;
  if (!email || !password || (await adminStore.listAdmins()).length > 0) return;
  const problem = passwordProblem(password);
  if (problem) return log.error(`[admin] first owner NOT created: ADMIN_OWNER_PASSWORD: ${problem}`);
  await adminStore.createAdmin({
    email,
    name: process.env.ADMIN_OWNER_NAME?.trim() || 'Owner',
    role: 'owner',
    password_hash: await hashPassword(password),
    // A password that sat in a hosting dashboard should not stay in use. In
    // memory mode it would have to be changed again after every restart.
    must_change_password: !USE_MEMORY,
  });
  await adminStore.addAudit({ admin_id: null, admin_email: 'server', action: 'Created owner', detail: email });
  log.info('[admin] created the first owner from ADMIN_OWNER_EMAIL');
}

function setCookie(reply: FastifyReply, value: string, maxAge: number) {
  const secure = isProductionMode() ? '; Secure' : '';
  reply.header(
    'Set-Cookie',
    `${COOKIE}=${value}; Path=/api/admin; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`,
  );
}

export async function startSession(reply: FastifyReply, adminId: string): Promise<void> {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + SESSION_HOURS * 3600_000).toISOString();
  await adminStore.createAdminSession(sha256(token), adminId, expires);
  setCookie(reply, token, SESSION_HOURS * 3600);
}

export async function endSession(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const hash = sessionHash(req);
  if (hash) await adminStore.deleteAdminSession(hash);
  setCookie(reply, '', 0);
}

const admins = new WeakMap<FastifyRequest, AdminUserRow>();

/** The signed-in admin. Only valid behind requireAdmin / requirePermission. */
export function currentAdmin(req: FastifyRequest): AdminUserRow {
  const admin = admins.get(req);
  if (!admin) throw new Error('currentAdmin() used on a route without an admin guard');
  return admin;
}

/** Signed in. Deliberately allows a pending password change (used by /me, /password). */
export async function requireAdmin(req: FastifyRequest, reply: FastifyReply) {
  // SameSite=Strict already stops cross-site requests from carrying the cookie;
  // a custom header on writes is a second lock, since forms cannot set one.
  if (req.method !== 'GET' && req.headers['x-meetplay-admin'] !== '1') {
    return reply.code(403).send({ error: 'Missing admin header' });
  }
  const hash = sessionHash(req);
  const admin = hash ? await adminStore.getAdminBySession(hash) : null;
  if (!admin || admin.disabled) return reply.code(401).send({ error: 'Please sign in' });
  admins.set(req, admin);
}

export function requirePermission(permission: Permission) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    await requireAdmin(req, reply);
    if (reply.sent) return reply;
    const admin = currentAdmin(req);
    if (admin.must_change_password) {
      return reply.code(403).send({ error: 'Change your temporary password first' });
    }
    if (!can(admin.role, permission)) {
      return reply.code(403).send({ error: 'Your role does not allow this' });
    }
  };
}
