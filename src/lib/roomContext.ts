/**
 * The room context shared between the eager app shell and the lazy meeting
 * room.
 *
 * Lives alone on purpose: the only import is `createContext`, so the eager
 * bundle gets the context IDENTITY without dragging in `livekit-client` or
 * `@livekit/components-react` (518 KB) before anyone clicks a room.
 *
 * Both sides must import THIS binding:
 *   - App.tsx         <LocalRoomContext.Provider value={state.liveKitRoom ?? undefined}>
 *   - MeetingRoom.tsx const room = useContext(LocalRoomContext)
 *
 * Do not create a second `createContext()` for rooms anywhere. Two calls make
 * two objects; a Provider of one is invisible to a consumer of the other and
 * `useContext` silently returns `undefined` — which looks exactly like "the
 * media server isn't reachable" while the SDK is happily connected.
 *
 * The type is the `Room` from livekit-client, but it is declared structurally
 * here (and imported type-only at the use site) so this module stays free of
 * runtime SDK imports.
 */
import { createContext } from 'react';
import type { Room } from 'livekit-client';

export const LocalRoomContext = createContext<Room | undefined>(undefined);
