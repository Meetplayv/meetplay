/**
 * Proof: the attendance sheet reaches GET /recap/:roomId with real numbers.
 *
 * Uses the real route modules on a real Fastify instance (fastify.inject, so no
 * port juggling) against the in-memory backend. The point is the plumbing
 * between getRoomAttendance() and the recap payload, which typecheck alone
 * cannot prove: a field can be typed and still never get populated.
 */
import Fastify from 'fastify';
import { roomsRoutes } from '../server/src/routes/rooms.ts';
import { recapRoutes } from '../server/src/routes/recap.ts';
import * as db from '../server/src/db/memory.ts';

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

const app = Fastify({ logger: false });
// Route modules already carry their own /api prefix — do not add one here.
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

try {
  // ── 1. A room ────────────────────────────────────────────────
  const created = await req('POST', '/api/rooms', { name: 'CSC 401 Lecture' });
  const roomId = created.body?.room?.id ?? created.body?.id;
  const hostToken = created.body?.token ?? created.body?.room?.token;
  check('room created', created.status === 201 && !!roomId, roomId);
  check('host token issued', !!hostToken, hostToken ? 'yes' : 'missing');

  // ── 2. Two people join: one with details, one without ────────
  const withDetails = await req('POST', `/api/rooms/${roomId}/join`, {
    name: 'Chidi',
    fullName: 'Okonkwo Chidi Emmanuel',
    matricNumber: 'CSC/2021/1234',
  });
  check('attendee with details joined', withDetails.status === 201, `status ${withDetails.status}`);

  const noDetails = await req('POST', `/api/rooms/${roomId}/join`, { name: 'Ada' });
  check('attendee without details joined', noDetails.status === 201, `status ${noDetails.status}`);

  const chidi = withDetails.body?.participant;
  const ada = noDetails.body?.participant;
  check('participant ids present', !!chidi?.id && !!ada?.id, `${chidi?.id} / ${ada?.id}`);

  // ── 3. Presence sessions with known duration ─────────────────
  // Chidi stays 12 minutes and leaves; Ada is still in the call.
  await db.openParticipantSession(roomId, chidi.id);
  await db.openParticipantSession(roomId, ada.id);
  await db.closeParticipantSession(chidi.id);
  await new Promise((r) => setTimeout(r, 30));
  await db.closeParticipantSession(ada.id); // briefly, to bank a duration
  await db.openParticipantSession(roomId, ada.id); // ...then come back (reconnect)

  const recap = await db.getRecap(roomId);
  const rows = recap?.attendance ?? [];
  check('recap includes an attendance array', Array.isArray(recap?.attendance), typeof recap?.attendance);
  check('one row per present person', rows.length === 2, JSON.stringify(rows.map((a) => a.name)));

  const chidiRow = rows.find((a) => a.participantId === chidi.id);
  const adaRow = rows.find((a) => a.participantId === ada.id);
  check('full name reaches the sheet', chidiRow?.fullName === 'Okonkwo Chidi Emmanuel', chidiRow?.fullName);
  check('matric number reaches the sheet', chidiRow?.matricNumber === 'CSC/2021/1234', chidiRow?.matricNumber);
  check('display name kept separate from full name', chidiRow?.name === 'Chidi', chidiRow?.name);
  check(
    'person without details has no invented values',
    adaRow?.fullName === null && adaRow?.matricNumber === null,
    `${adaRow?.fullName} / ${adaRow?.matricNumber}`
  );
  check('departed person flagged as not present', chidiRow?.stillPresent === false, String(chidiRow?.stillPresent));
  check('reconnected person flagged still present', adaRow?.stillPresent === true, String(adaRow?.stillPresent));
  check('reconnect did not create a second visit', adaRow?.sessions === 1, String(adaRow?.sessions));
  check(
    'share is a 0..1 fraction of the meeting',
    (chidiRow?.share ?? -1) >= 0 && (chidiRow?.share ?? 2) <= 1,
    String(chidiRow?.share)
  );
  check(
    'timestamps are ISO strings',
    typeof chidiRow?.firstJoinedAt === 'string' && chidiRow?.firstJoinedAt.includes('T'),
    chidiRow?.firstJoinedAt
  );

  // ── 4. The same data over HTTP through /api/rooms/:id/recap ──
  const overHttp = await req('GET', `/api/rooms/${roomId}/recap`, undefined, hostToken);
  const httpRows = overHttp.body?.attendance ?? [];
  check(
    'recap route serves the attendance sheet',
    overHttp.status === 200 && Array.isArray(overHttp.body?.attendance),
    `status ${overHttp.status}, rows ${httpRows.length}`
  );
  check(
    'route rows carry the matric number',
    httpRows.some((r) => r.matricNumber === 'CSC/2021/1234'),
    JSON.stringify(httpRows.map((r) => r.matricNumber))
  );
  check(
    'route rows ordered longest-present first',
    httpRows.length < 2 || httpRows[0].seconds >= httpRows[1].seconds,
    httpRows.map((r) => r.seconds).join(' >= ')
  );

  // ── 5. A room nobody attended still answers cleanly ──────────
  const empty = await req('POST', '/api/rooms', { name: 'Empty Room' });
  const emptyId = empty.body?.room?.id ?? empty.body?.id;
  const emptyToken = empty.body?.token ?? empty.body?.room?.token;
  const emptyRecap = await req('GET', `/api/rooms/${emptyId}/recap`, undefined, emptyToken);
  check(
    'empty room gives an empty sheet, not an error',
    emptyRecap.status === 200 &&
      Array.isArray(emptyRecap.body?.attendance) &&
      emptyRecap.body.attendance.length === 0,
    `status ${emptyRecap.status}`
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
    ? `PASS: attendance sheet reaches the recap with real rows (${pass} checks)`
    : `FAIL: ${fail} of ${pass + fail} checks failed`
);
process.exit(fail === 0 ? 0 : 1);
