/**
 * Proof: the 50% attendance floor actually decides who counts.
 *
 * Red/green against the real rule module and the real recap assembly, not
 * mocks. The interesting cases are the boundaries — exactly 50%, one second
 * short, a two-minute cameo — because that is where an off-by-one turns "she
 * attended" into "she didn't" on a real register.
 */
import Fastify from 'fastify';
import { roomsRoutes } from '../server/src/routes/rooms.ts';
import { recapRoutes } from '../server/src/routes/recap.ts';
import * as db from '../server/src/db/memory.ts';
import {
  countsAsAttended,
  attendancePercent,
  ATTENDANCE_MIN_SHARE,
} from '../server/src/attendance/rules.ts';

let pass = 0;
let fail = 0;
function check(name, ok, detail) {
  if (ok) {
    pass++;
    console.log(`  ok    ${name}  -> ${detail ?? ''}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name}  -> ${detail ?? ''}`);
  }
}

// ── 1. The rule itself, at the boundaries ────────────────────
check('floor is 50%', ATTENDANCE_MIN_SHARE === 0.5, String(ATTENDANCE_MIN_SHARE));
const HOUR = 3600;
check('full attendance counts', countsAsAttended(HOUR, HOUR), '100%');
check('exactly 50% counts', countsAsAttended(HOUR / 2, HOUR), '50%');
check('one second under 50% does not count', !countsAsAttended(HOUR / 2 - 1, HOUR), '49.98%');
check('a two-minute cameo does not count', !countsAsAttended(120, HOUR), '3%');
check('51% counts', countsAsAttended(HOUR * 0.51, HOUR), '51%');
check('unknown meeting length never counts', !countsAsAttended(HOUR, 0), 'duration 0');
check('zero seconds never counts', !countsAsAttended(0, HOUR), '0s');
check('negative seconds never counts', !countsAsAttended(-5, HOUR), '-5s');
check('percent rounds', attendancePercent(HOUR / 3, HOUR) === 33, String(attendancePercent(HOUR / 3, HOUR)));

// ── 2. Through the real recap assembly ───────────────────────
const app = Fastify({ logger: false });
// Route modules already carry their own /api prefix.
await app.register(roomsRoutes);
await app.register(recapRoutes);
await app.ready();

async function req(method, url, payload, token) {
  const res = await app.inject({
    method,
    url,
    payload,
    headers: token ? { authorization: `Bearer ${token}` } : undefined,
  });
  let body = null;
  try {
    body = res.json();
  } catch {
    body = null;
  }
  return { status: res.statusCode, body };
}

const HOUR_MS = HOUR * 1000;

try {
  const created = await req('POST', '/api/rooms', { name: 'CSC 401 Lecture' });
  const roomId = created.body?.room?.id ?? created.body?.id;
  const hostToken = created.body?.token ?? created.body?.room?.token;
  check('room created', created.status === 201 && !!roomId, roomId);

  const full = await req('POST', `/api/rooms/${roomId}/join`, {
    participantName: 'Full Attendance',
    fullName: 'Adeyemi Tunde',
    matricNumber: 'CSC/2021/0001',
  });
  const cameo = await req('POST', `/api/rooms/${roomId}/join`, {
    participantName: 'Cameo',
    fullName: 'Bello Amaka',
    matricNumber: 'CSC/2021/0002',
  });
  check(
    'both students joined',
    full.status === 201 && cameo.status === 201,
    `${full.status}/${cameo.status}`
  );

  const fullId = full.body?.participant?.id;
  const cameoId = cameo.body?.participant?.id;

  // Give the meeting a known length: it began an hour ago. The rule compares
  // presence against the meeting's wall-clock duration, so this is the only
  // honest way to exercise it without waiting an hour.
  const startMs = Date.now() - HOUR_MS;
  await db.updateRoom(roomId, { created_at: new Date(startMs).toISOString() });

  // Student A: present from the first minute (still connected now).
  await db.openParticipantSessionAt(roomId, fullId, new Date(startMs).toISOString());
  // Student B: joined 58 minutes in, so 2 minutes of a 60-minute meeting.
  await db.openParticipantSessionAt(
    roomId,
    cameoId,
    new Date(startMs + 58 * 60 * 1000).toISOString()
  );

  const recap = await db.getRecap(roomId);
  const rows = recap?.attendance ?? [];
  const fullRow = rows.find((r) => r.participantId === fullId);
  const cameoRow = rows.find((r) => r.participantId === cameoId);

  check('both people appear in the sheet', rows.length === 2, String(rows.length));
  check(
    'full attendance is counted',
    fullRow?.counts === true,
    `${fullRow?.seconds}s = ${fullRow?.percent}%`
  );
  check(
    'two-minute cameo is not counted',
    cameoRow?.counts === false,
    `${cameoRow?.seconds}s = ${cameoRow?.percent}%`
  );
  check(
    'the cameo is still listed, with their matric no.',
    !!cameoRow && cameoRow.matricNumber === 'CSC/2021/0002',
    cameoRow?.matricNumber
  );
  check(
    'summary splits counted from below-floor',
    recap?.attendanceSummary?.counted === 1 && recap?.attendanceSummary?.belowFloor === 1,
    JSON.stringify(recap?.attendanceSummary)
  );
  check(
    'summary advertises the real floor',
    recap?.attendanceSummary?.minSharePercent === 50,
    String(recap?.attendanceSummary?.minSharePercent)
  );

  // The same numbers must survive the HTTP route the UI actually calls.
  const overHttp = await req('GET', `/api/rooms/${roomId}/recap`, undefined, hostToken);
  const httpRows = overHttp.body?.attendance ?? [];
  const httpCameo = httpRows.find((r) => r.participantId === cameoId);
  check(
    'route carries the counts flag',
    overHttp.status === 200 && typeof httpCameo?.counts === 'boolean',
    `status ${overHttp.status}, counts=${httpCameo?.counts}`
  );
  check(
    'route carries the percent used in the ruling',
    typeof httpCameo?.percent === 'number',
    `${httpCameo?.percent}%`
  );
  check(
    'route summary matches the direct call',
    overHttp.body?.attendanceSummary?.counted === 1,
    JSON.stringify(overHttp.body?.attendanceSummary)
  );

  // ── 3. A second meeting: exactly half the time must count ──
  const half = await req('POST', '/api/rooms', { name: 'Half Meeting' });
  const halfId = half.body?.room?.id ?? half.body?.id;
  const halfStudent = await req('POST', `/api/rooms/${halfId}/join`, {
    participantName: 'Exactly Half',
    fullName: 'Chukwu Ngozi',
    matricNumber: 'CSC/2021/0003',
  });
  const halfStart = Date.now() - HOUR_MS;
  await db.updateRoom(halfId, { created_at: new Date(halfStart).toISOString() });
  // Joined 30 minutes in: exactly 50% of a 60-minute meeting.
  await db.openParticipantSessionAt(
    halfId,
    halfStudent.body?.participant?.id,
    new Date(halfStart + 30 * 60 * 1000).toISOString()
  );
  const halfRecap = await db.getRecap(halfId);
  const halfRow = (halfRecap?.attendance ?? [])[0];
  check(
    'exactly 50% counts as attendance',
    halfRow?.counts === true,
    `${halfRow?.seconds}s = ${halfRow?.percent}%`
  );
} catch (err) {
  fail++;
  console.log('  FAIL  proof crashed  -> ' + (err?.stack ?? err));
} finally {
  await app.close();
}

console.log('');
console.log(
  fail === 0
    ? `PASS: the 50% floor decides attendance, boundaries included (${pass} checks)`
    : `FAIL: ${fail} of ${pass + fail} checks failed`
);
process.exit(fail === 0 ? 0 : 1);
