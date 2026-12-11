/**
 * Proves the room context the app PROVIDES is the one MeetingRoom CONSUMES.
 *
 * The bug this catches shipped: App.tsx had its own `createContext()` while
 * MeetingRoom read RoomContext from @livekit/components-react. Two context
 * objects never match, so `useContext` returned undefined, the media branch
 * never rendered, and every call showed "Video & audio are unavailable"
 * even though LiveKit had connected.
 *
 * This is a source-level check on purpose: identity is what broke, and a unit
 * test that renders with a Provider would have passed either way because it
 * would have supplied the context directly instead of going through App.
 *
 * Run: node scripts/verify-room-context.mjs
 */
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

let fail = 0;
const ok = (cond, label) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}`);
  if (!cond) fail++;
};

const shared = read('src/lib/roomContext.ts');
const app = read('src/App.tsx');
const room = read('src/components/meeting/MeetingRoom.tsx');

// 1. A single shared module defines the context.
ok(/export const LocalRoomContext = createContext/.test(shared), 'shared context module exports LocalRoomContext');
ok(/import type \{ Room \} from 'livekit-client'/.test(shared), 'shared module uses a TYPE-only SDK import');
ok(!/^import \{[^}]*\} from 'livekit-client'/m.test(shared), 'shared module has no runtime livekit import');

// 2. Both sides import that same binding.
ok(/from '\.\/lib\/roomContext'/.test(app), 'App.tsx imports LocalRoomContext from the shared module');
ok(/from '\.\.\/\.\.\/lib\/roomContext'/.test(room), 'MeetingRoom imports LocalRoomContext from the shared module');

// 3. Neither side creates its own. Strip comments first: the explanation of
//    THIS bug necessarily mentions createContext and RoomContext, and matching
//    prose would make the check fail on its own documentation.
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
const appCode = stripComments(app);
const roomCode = stripComments(room);

ok(!/createContext/.test(appCode), 'App.tsx does not call createContext');
ok(!/useContext\(RoomContext\)/.test(roomCode), 'MeetingRoom does not read the library RoomContext');
ok(!/RoomContext\b/.test(roomCode.replace(/LocalRoomContext/g, '')), 'MeetingRoom has no bare RoomContext reference in code');

// 4. The provider and consumer really are the same name.
ok(/<LocalRoomContext\.Provider/.test(app), 'App.tsx provides through LocalRoomContext');
ok(/useContext\(LocalRoomContext\)/.test(room), 'MeetingRoom consumes LocalRoomContext');

console.log(fail ? `\nFAIL: ${fail} check(s)` : '\nPASS: provider and consumer share one context object');
process.exit(fail ? 1 : 0);
