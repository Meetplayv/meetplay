#!/usr/bin/env node
// End-to-end check of call feedback, usage metering, admin sign-in and roles.
//
//   ADMIN_EMAIL=... ADMIN_PASSWORD=... node scripts/verify-admin.mjs [base]
//
// To cover the email flows too, start the server with
//   CLERK_SECRET_KEY=sk_test_x EMAIL_FROM=test@example.test APP_URL=http://app.test CLERK_API_URL=http://localhost:4999
// and run this with MAIL_PORT=4999: it then plays Clerk's email API itself.
//
// Writes test rooms, feedback and team members, so run it against a local or
// disposable server only (default http://localhost:3001). Needs Node 22+.

const BASE = (process.argv[2] ?? 'http://localhost:3001').replace(/\/$/, '');
if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(BASE)) {
  console.error('Refusing to write test data to a non-local server.');
  process.exit(1);
}
import http from 'node:http';

const { MAIL_PORT, ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || detail === '' ? '' : ` -- ${JSON.stringify(detail)}`}`);
  if (!ok) failed++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(method, path, { body, token, cookie, header = true } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(header ? { 'X-MeetPlay-Admin': '1' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* csv */ }
  return { status: res.status, json, text, setCookie: res.headers.get('set-cookie') };
}
const login = async (email, password) => {
  const r = await call('POST', '/api/admin/login', { body: { email, password } });
  return { ...r, cookie: r.setCookie?.split(';')[0] };
};
const connect = (roomId, p, token) =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(`${BASE.replace('http', 'ws')}/ws?roomId=${roomId}&participantId=${p}&token=${token}`);
    ws.onmessage = () => resolve(ws);
    ws.onerror = reject;
  });

const inbox = [];
let mailDown = false;
if (MAIL_PORT) {
  http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d)).on('end', () => {
      if (!mailDown) inbox.push(JSON.parse(body));
      res.writeHead(mailDown ? 500 : 200).end('{}');
    });
  }).listen(Number(MAIL_PORT));
}
const lastToken = (to) => {
  const mail = inbox.filter((m) => m.to.address === to).pop();
  return mail?.text.match(/^http:\/\/app\.test\/#\/admin\/set-password\?token=(\S+)$/m)?.[1];
};
const setPassword = (token, password) => call('POST', '/api/admin/set-password', { body: { token, password } });

// ── A call with a host and a guest ──
const host = (await call('POST', '/api/rooms', { body: { name: 'verify', userId: crypto.randomUUID() } })).json;
const room = host.room.id;
const guest = (await call('POST', `/api/rooms/${room}/join`, { body: { participantName: '=Ada', userId: crypto.randomUUID() } })).json;
const hws = await connect(room, host.participant.id, host.token);
const gws = await connect(room, guest.participant.id, guest.token);
gws.send(JSON.stringify({ type: 'chat:send', payload: { content: 'hello' } }));
await sleep(2300);

const fb = `/api/rooms/${room}/feedback`;
const good = { rating: 2, issues: ['audio', 'audio'], comment: '=HYPERLINK("x") echo', source: 'in_call' };
check('feedback needs a room token', (await call('POST', fb, { body: good })).status === 401);
check('a token for another room is refused', (await call('POST', `/api/rooms/${crypto.randomUUID()}/feedback`, { body: good, token: guest.token })).status === 401);
check('rating is validated', (await call('POST', fb, { body: { ...good, rating: 9 }, token: guest.token })).status === 400);
check('unknown issue is refused', (await call('POST', fb, { body: { ...good, issues: ['x'] }, token: guest.token })).status === 400);
check('not submitted yet', (await call('GET', fb, { token: guest.token })).json.submitted === false);
check('guest feedback is saved', (await call('POST', fb, { body: good, token: guest.token })).status === 201);
const again = await call('POST', fb, { body: { ...good, rating: 5 }, token: guest.token });
check('second answer is ignored', again.status === 200 && again.json.alreadySubmitted === true, again);
check('server remembers the answer', (await call('GET', fb, { token: guest.token })).json.submitted === true);

gws.close();
await call('POST', `/api/rooms/${room}/end`, { token: host.token });
hws.close();
check('host can answer after ending the call', (await call('POST', fb, { body: { rating: 5, source: 'exit' }, token: host.token })).status === 201);
await sleep(300);

// ── Sign-in ──
check('no signup route', (await call('POST', '/api/admin/signup', { body: {} })).status === 404);
for (const p of ['insights', 'feedback', 'feedback.csv', 'users', 'users.csv', 'team', 'audit', 'me']) {
  check(`signed out: /${p} is 401`, (await call('GET', `/api/admin/${p}`)).status === 401);
}
check('a room token is not an admin login', (await call('GET', '/api/admin/me', { token: host.token })).status === 401);
check('wrong password is refused', (await login(ADMIN_EMAIL, 'wrong-password')).status === 401);
const owner = await login(ADMIN_EMAIL.toUpperCase(), ADMIN_PASSWORD);
check('owner signs in', owner.status === 200, owner.json);
check('cookie is httpOnly + SameSite=Strict', /HttpOnly; SameSite=Strict/.test(owner.setCookie ?? ''));
check('hash never leaves the server', !owner.text.includes('$2'));
const o = { cookie: owner.cookie };
check('writes need the admin header', (await call('POST', '/api/admin/logout', { ...o, header: false })).status === 403);

// ── What the owner sees ──
const ins = (await call('GET', '/api/admin/insights?days=7&tz=Africa/Lagos', o)).json;
check('insights count both people', ins.current?.activePeople >= 2, ins);
check('chat use is recorded', ins.features?.find((f) => f.label === 'Chat')?.percent > 0, ins.features);
check('daily covers the range', ins.daily?.length === 7);
check('bad time zone falls back', (await call('GET', '/api/admin/insights?tz=Nope/Zone', o)).json.timeZone === 'UTC');
check('bad range is a 400', (await call('GET', '/api/admin/insights?days=9999', o)).status === 400);
const list = (await call('GET', '/api/admin/feedback', o)).json;
const item = list.items.find((f) => f.person?.name === '=Ada');
check('owner sees the name and de-duplicated issues', item?.rating === 2 && item.issues.length === 1, item);
check('search finds the comment', (await call('GET', '/api/admin/feedback?q=ECHO', o)).json.total >= 1);
check('rating filter works', (await call('GET', '/api/admin/feedback?rating=5', o)).json.items.every((f) => f.rating === 5));
const csv = (await call('GET', '/api/admin/feedback.csv', o)).text;
check('CSV neutralises formulas', csv.includes("'=HYPERLINK") && csv.includes("'=Ada"), csv);
const users = (await call('GET', '/api/admin/users?q=Ada', o)).json;
check('guest is in the user list', users.items[0]?.type === 'guest' && users.items[0].calls === 1, users.items);

// ── Roles ──
const stamp = Date.now();
const add = async (role) => {
  const email = `${role}-${stamp}@example.test`;
  const r = await call('POST', '/api/admin/team', { ...o, body: { email, name: role, role } });
  if (MAIL_PORT) {
    const token = lastToken(email);
    check(`${role}: invited by email, no password shown`, r.json.emailed && r.json.temporaryPassword === null && Boolean(token), r.json);
    check(`${role}: a short password does not use up the link`, (await setPassword(token, 'short')).status === 400);
    check(`${role}: link sets the password`, (await setPassword(token, 'a-better-password')).json?.email === email);
    check(`${role}: link works only once`, (await setPassword(token, 'another-password')).status === 400);
    const signedIn = await login(email, 'a-better-password');
    check(`${role}: can sign in`, signedIn.status === 200 && !signedIn.json.admin.mustChangePassword);
    return { cookie: signedIn.cookie, id: r.json.member.id, email };
  }
  const first = await login(email, r.json.temporaryPassword);
  const c = { cookie: first.cookie };
  const blocked = await call('GET', '/api/admin/feedback', c);
  check(`${role}: temporary password must be changed first`, first.json.admin.mustChangePassword && blocked.status === 403);
  check(`${role}: short password refused`, (await call('POST', '/api/admin/password', { ...c, body: { current: r.json.temporaryPassword, next: 'short' } })).status === 400);
  const changed = await call('POST', '/api/admin/password', { ...c, body: { current: r.json.temporaryPassword, next: 'a-better-password' } });
  check(`${role}: can set a password`, changed.status === 200, changed.json);
  return { ...c, id: r.json.member.id, email };
};
const team = { manager: await add('manager'), support: await add('support'), analyst: await add('analyst') };
const expected = {
  manager: { insights: 200, feedback: 200, users: 200, 'feedback.csv': 200, 'users.csv': 200, team: 403, audit: 403 },
  support: { insights: 403, feedback: 200, users: 200, 'feedback.csv': 403, 'users.csv': 403, team: 403, audit: 403 },
  analyst: { insights: 200, feedback: 200, users: 403, 'feedback.csv': 403, 'users.csv': 403, team: 403, audit: 403 },
};
for (const [role, paths] of Object.entries(expected)) {
  for (const [p, want] of Object.entries(paths)) {
    const got = (await call('GET', `/api/admin/${p}`, team[role])).status;
    check(`${role}: /${p} is ${want}`, got === want, got);
  }
}
const patch = (who, status) => call('PATCH', `/api/admin/feedback/${item.id}`, { ...who, body: { status } });
check('analyst cannot change feedback', (await patch(team.analyst, 'resolved')).status === 403);
check('support can mark feedback handled', (await patch(team.support, 'resolved')).json.handledBy === 'support');
const anon = await call('GET', '/api/admin/feedback', team.analyst);
check('analyst never receives names', anon.json.items.every((f) => f.person === null) && !anon.text.includes('=Ada'));
check('analyst cannot search by name', (await call('GET', '/api/admin/feedback?q=Ada', team.analyst)).json.total === 0);
check('support cannot add staff', (await call('POST', '/api/admin/team', { ...team.support, body: { email: 'x@x.test', name: 'x', role: 'owner' } })).status === 403);

// ── Team management ──
const member = (id, body) => call('PATCH', `/api/admin/team/${id}`, { ...o, body });
check('duplicate email is refused', (await call('POST', '/api/admin/team', { ...o, body: { email: team.analyst.email, name: 'x', role: 'owner' } })).status === 409);
await member(team.analyst.id, { role: 'support' });
check('a role change applies at once', (await call('GET', '/api/admin/insights', team.analyst)).status === 403);
await member(team.support.id, { disabled: true });
check('disabling signs them out at once', (await call('GET', '/api/admin/me', team.support)).status === 401);
check('a disabled person cannot sign in', (await login(team.support.email, 'a-better-password')).status === 401);
const me = owner.json.admin.id;
check('owner cannot demote themselves', (await member(me, { role: 'analyst' })).status === 400);
check('owner cannot disable themselves', (await member(me, { disabled: true })).status === 400);
await call('POST', `/api/admin/team/${team.manager.id}/reset-password`, { ...o });
check('a password reset ends their sessions', (await call('GET', '/api/admin/me', team.manager)).status === 401);
const log = (await call('GET', '/api/admin/audit', o)).json.entries.map((e) => e.action);
check('actions are logged', ['Signed in', 'Added team member', 'Updated feedback', 'Exported feedback', 'Reset password'].every((a) => log.includes(a)), log);
check('cannot reset a disabled person', (await call('POST', `/api/admin/team/${team.support.id}/reset-password`, { ...o })).status === 400);
await member(team.support.id, { disabled: false });
check('an enabled person can sign in again', (await login(team.support.email, 'a-better-password')).status === 200);
await member(team.support.id, { role: 'owner' });
check('ownership can be given to someone else', (await call('GET', '/api/admin/team', { cookie: (await login(team.support.email, 'a-better-password')).cookie })).status === 200);
check('a made-up link is refused', (await setPassword('nope', 'a-better-password')).status === 400);
await sleep(61_000); // sign-in and password routes are limited per minute
const forgot = (email) => call('POST', '/api/admin/forgot-password', { body: { email } });
const known = await forgot(team.analyst.email);
const unknown = await forgot('nobody@example.test');
check('forgot password does not reveal who is staff', known.status === 200 && known.text === unknown.text, [known.text, unknown.text]);
check('it says whether email is set up', known.json.emailAvailable === Boolean(MAIL_PORT));
if (MAIL_PORT) {
  await sleep(500);
  const token = lastToken(team.analyst.email);
  check('nobody else was emailed', !inbox.some((m) => m.to[0] === 'nobody@example.test'));
  const before = inbox.length;
  await forgot(team.analyst.email);
  await sleep(500);
  check('repeat requests do not flood the inbox', inbox.length === before);
  const old = await login(team.analyst.email, 'a-better-password');
  check('asking for a reset does not lock the person out', old.status === 200);
  check('reset link sets a new password', (await setPassword(token, 'brand-new-password')).status === 200);
  check('a reset ends their sessions', (await call('GET', '/api/admin/me', { cookie: old.cookie })).status === 401);
  check('the old password stops working', (await login(team.analyst.email, 'a-better-password')).status === 401);
  check('the new password works', (await login(team.analyst.email, 'brand-new-password')).status === 200);
  await call('POST', `/api/admin/team/${team.analyst.id}/reset-password`, { ...o });
  const stale = lastToken(team.analyst.email);
  await member(team.analyst.id, { disabled: true });
  await member(team.analyst.id, { disabled: false });
  check('disabling cancels a pending link', (await setPassword(stale, 'a-better-password')).status === 400);
  mailDown = true;
  const fallback = await call('POST', `/api/admin/team/${team.analyst.id}/reset-password`, { ...o });
  check('if the email fails the owner gets a temporary password', fallback.json.emailed === false && Boolean(fallback.json.temporaryPassword));
}
await call('POST', '/api/admin/logout', { ...o });
check('signing out ends the session', (await call('GET', '/api/admin/me', o)).status === 401);

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
