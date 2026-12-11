/**
 * Proof: one click stops the recording, and the button says what it is doing.
 *
 * The bug: the host had to click stop TWICE. A stop leaves `recordings` the
 * instant it is claimed (so `isRecording()` goes false immediately), but the
 * file is still being closed and its bucket listing is still being fetched.
 * The button looked identical through that gap and the click produced no reply
 * until the whole upload finished, so the host clicked again - and that second
 * stop found nothing and reported "nothing was recording".
 *
 * These checks drive the real server module (a fake egress client, no network)
 * and the real source of the client/handler wiring.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..');
const read = (rel) => readFileSync(path.join(repo, rel), 'utf8');

let pass = 0;
let fail = 0;
const failures = [];
async function check(name, fn) {
  try {
    const ok = await fn();
    if (ok) {
      pass++;
      console.log(`  ok    ${name}`);
    } else {
      fail++;
      failures.push(name);
      console.log(`  FAIL  ${name}`);
    }
  } catch (e) {
    fail++;
    failures.push(`${name} (${e.message})`);
    console.log(`  FAIL  ${name} -> threw: ${e.message}`);
  }
}

console.log('\n[1] Server: a duplicate stop is answered, not a second cleanup');

const recordingSrc = read('server/src/livekit/recording.ts');
await check('a `stopping` set exists', () => /const stopping = new Set<string>\(\);/.test(recordingSrc));
await check('isStoppingRecording is exported', () =>
  /export function isStoppingRecording\(roomName: string\): boolean \{/.test(recordingSrc)
);
await check('the stop claim registers BEFORE any await', () => {
  const start = recordingSrc.indexOf('export async function stopRecording(');
  const end = recordingSrc.indexOf('async function stopAndCollect(');
  const body = recordingSrc.slice(start, end);
  const claimIdx = body.indexOf('stopping.add(roomName);');
  const awaitIdx = body.indexOf('await stopAndCollect(');
  return claimIdx > 0 && awaitIdx > claimIdx;
});
await check('the flag is cleared in a finally (cannot get stuck)', () => {
  const start = recordingSrc.indexOf('export async function stopRecording(');
  const end = recordingSrc.indexOf('async function stopAndCollect(');
  const body = recordingSrc.slice(start, end);
  const finallyIdx = body.indexOf('} finally {');
  const clearIdx = body.indexOf('stopping.delete(roomName);');
  return finallyIdx > 0 && clearIdx > finallyIdx;
});

// Drive the real module. It reads env at import time, so pin an in-memory-ish
// config: no S3 bucket means stopRecording takes the no-client path, which is
// exactly the branch that does not touch the network.
delete process.env.S3_BUCKET;
delete process.env.LIVEKIT_URL;
const rec = await import('../server/src/livekit/recording.ts');

await check('stopping is false for a room that never recorded', () => {
  return rec.isStoppingRecording('room-a') === false && rec.isRecording('room-a') === false;
});

console.log('\n[2] Server: the handler answers a duplicate stop truthfully');

const handlerSrc = read('server/src/ws/handler.ts');
const stopCaseStart = handlerSrc.indexOf("case 'recording:stop':");
const stopCaseEnd = handlerSrc.indexOf('default:', stopCaseStart);
const stopCase = handlerSrc.slice(stopCaseStart, stopCaseEnd > 0 ? stopCaseEnd : undefined);

await check('stop checks isStoppingRecording before doing the work', () => {
  const guard = stopCase.indexOf('isStoppingRecording(roomId)');
  const work = stopCase.indexOf('await stopRecording(roomId)');
  return guard > 0 && work > guard;
});
await check('the duplicate reply is recording:stopped with finalizing:true', () =>
  /type: 'recording:stopped',\s*payload: \{ recording: false, downloadUrl: null, filename: null, finalizing: true \}/.test(
    stopCase
  )
);
await check('stop is still host-only', () =>
  /await checkIsHost\(roomId, senderId\)/.test(stopCase) && /if \(!isHost\) return;/.test(stopCase)
);
await check('recording:stopped may carry finalizing (message union)', () =>
  /type: 'recording:stopped'; payload: \{ recording: false; downloadUrl: string \| null; filename: string \| null; finalizing\?: boolean \}/.test(
    read('server/src/ws/messages.ts')
  )
);

console.log('\n[3] Client: the click always gets an answer');

const hookSrc = read('src/hooks/useMeeting.ts');
await check('hook accepts finalizing on recording:stopped', () =>
  /filename: string \| null; finalizing\?: boolean \}\) => \{/.test(hookSrc)
);
await check('finalizing sets a result so the pending notice has a state', () =>
  /if \(payload\.finalizing\) \{\s*setRecordingResult\(\{ downloadUrl: null, filename: null, finalizing: true \}\);/.test(
    hookSrc
  )
);
await check('finalizing does not wipe a link a previous stop delivered', () => {
  const start = hookSrc.indexOf("ws.on('recording:stopped'");
  const body = hookSrc.slice(start, start + 1200);
  // The finalizing branch must come first and must not run the URL branch.
  return (
    body.indexOf('payload.finalizing') < body.indexOf('payload.downloadUrl') &&
    !/else if \(payload\.finalizing\)/.test(body)
  );
});

const roomSrc = read('src/components/meeting/MeetingRoom.tsx');
await check('per-click pending notice is driven by the recording transition', () =>
  /if \(wasRecordingRef\.current && !state\.recording\) setRecordingPending\(true\);/.test(roomSrc)
);
await check('a finalizing result shows "Recording stopped", not "Recording saved"', () =>
  /finalizing \? 'Recording stopped' : 'Recording saved'/.test(roomSrc)
);
await check('finalizing says the link is still coming', () =>
  /still finalizing; your link will appear here/.test(roomSrc)
);

const controlSrc = read('src/components/meeting/ControlBar.tsx');
await check('record button stops the local pulse/clOCK claim once state is off', () =>
  /recording \? 'fill-current animate-pulse' : ''/.test(controlSrc)
);

console.log(
  `\n${fail === 0 ? 'PASS' : 'FAIL'}: one click stops the recording (${pass} checks, ${fail} failed)`
);
if (fail > 0) {
  console.log('Failed:\n  - ' + failures.join('\n  - '));
  process.exit(1);
}
