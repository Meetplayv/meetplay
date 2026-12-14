import { useEffect, useRef, useState, lazy, Suspense } from 'react';
import { HashRouter, Routes, Route, useNavigate, useParams, Navigate } from 'react-router-dom';
import { useMeeting } from './hooks/useMeeting';
import { useCallFeedback } from './hooks/useCallFeedback';
import { detectDeviceProfile } from './lib/deviceProfile';
import Lobby from './components/lobby/Lobby';
import HomePage from './components/HomePage';
import JoinFlow from './components/lobby/JoinFlow';

// CODE SPLITTING — the join screen must paint on a weak machine.
//
// Everything used to be one 1.06 MB bundle: React, Clerk, the games engine, the
// recap page and the LiveKit meeting room all parsed before the first pixel of
// the front door. On a slow CPU the parse alone is seconds. Only the front door
// (HomePage, Lobby, JoinFlow) stays eager; the rest loads when a route needs it.
const MeetingRoom = lazy(() => import('./components/meeting/MeetingRoom'));

/**
 * The room context handed to MeetingRoom.
 *
 * This MUST be the same context object MeetingRoom reads from, so it lives in
 * its own module that only imports `createContext` from React — importing the
 * live context from '@livekit/components-react' here would pull the 518 KB SDK
 * into the eager shell, which is what the split exists to prevent.
 *
 * WHY THIS IS A SEPARATE MODULE AND NOT A LOCAL createContext():
 *
 * Two `createContext()` calls produce two DIFFERENT objects even when their
 * types match. A Provider of one is invisible to a consumer of the other, and
 * useContext returns the default (undefined) forever. That shipped: App
 * provided a local context while MeetingRoom read the library's, so the room
 * was never seen. LiveKit connected fine — the console log showed
 * "connected to Livekit Server version 1.13.11" — but the component still
 * rendered the "Video & audio are unavailable" branch and no video, audio or
 * media controls appeared on ANY call.
 *
 * The fix is not a cast or a fallback; it is that both sides must import the
 * same binding.
 */
import { LocalRoomContext } from './lib/roomContext';
const RecapPage = lazy(() => import('./components/recap/RecapPage'));
const RecentPage = lazy(() => import('./components/RecentPage'));
const SignInPage = lazy(() => import('./components/SignInPage'));
const DashboardPage = lazy(() => import('./components/DashboardPage'));
const AboutPage = lazy(() => import('./components/AboutPage'));
const PricingPage = lazy(() => import('./components/PricingPage'));
const AccountPage = lazy(() => import('./components/AccountPage'));
const ProfilePage = lazy(() => import('./components/ProfilePage'));
const AdminApp = lazy(() => import('./components/admin/AdminApp'));
import { useSignedIn } from './hooks/useSignedIn';
import { clerkConfigured } from './components/AccountsProvider';

export default function App() {
  // Detect the device ONCE, before the first route renders, so createRoom()
  // and the grids already know whether this is a weak machine. The profile is
  // memoised in the module, so this await is only slow on the very first run.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let cancelled = false;
    detectDeviceProfile()
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  if (!ready) return null;

  return (
    <HashRouter>
      <Suspense fallback={<RouteLoading />}>
        <AppRoutes />
      </Suspense>
    </HashRouter>
  );
}

/** Shown while a lazily-loaded route chunk downloads and parses. */
function RouteLoading() {
  return (
    <div className="min-h-screen bg-bg-base flex items-center justify-center">
      <div className="w-10 h-10 rounded-full border-4 border-border border-t-primary animate-spin" />
    </div>
  );
}

function useParamsRoomId(): string | null {
  const { roomId } = useParams<{ roomId: string }>();
  return roomId ?? null;
}

function AppRoutes() {
  const [state, actions] = useMeeting();
  const navigate = useNavigate();
  const feedback = useCallFeedback(state.room);

  // When the meeting ends (host ends), go to recap
  useEffect(() => {
    if (state.room?.state === 'ended' && state.room.id) {
      navigate(`/recap/${state.room.id}`);
    }
  }, [state.room?.state, state.room?.id, navigate]);

  const handleCreate = async (name?: string, password?: string) => {
    const roomId = await actions.createAndJoin(name, password);
    navigate(`/meeting/${roomId}`);
    return roomId;
  };

  const handleJoin = async (
    roomId: string,
    name: string,
    password?: string,
    attendance?: { fullName?: string; matricNumber?: string }
  ) => {
    await actions.joinRoom(roomId, name, password, attendance);
    navigate(`/meeting/${roomId}`);
  };

  const handleLeave = () => {
    feedback.askOnExit();
    actions.leave();
    navigate(clerkConfigured ? '/home' : '/');
  };

  // Leaving the recap must also clear the ended-room state, otherwise the
  // "room ended -> recap" effect above re-fires on the next render and bounces
  // the user straight back to the recap.
  const handleRecapBack = () => {
    actions.leave();
    navigate(clerkConfigured ? '/dashboard' : '/rooms');
  };

  return (
    <>
    <Routes>
      {/* Front door: the workspace itself (product-first, Google Classroom
          shape). Create and join are on screen immediately; no marketing hero.

          Sign in / Sign up live top-right in the page header (AccountMenu),
          NOT as a gate — the room form works as a guest, so accounts are an
          offer. /signin remains as a dedicated route for those buttons. */}
      <Route
        path="/"
        element={<HomePage onCreate={handleCreate} />}
      />
      {/* The workspace: product-first (Google Classroom shape) — create and
          join on screen immediately, no marketing hero. Requires an account
          when accounts are configured, so a direct visit to /home while signed
          out goes back to the front door instead of rendering a shell the user
          has no identity in. */}
      <Route
        path="/home"
        element={
          <RequireAuth>
            <HomePage onCreate={handleCreate} />
          </RequireAuth>
        }
      />
      <Route
        path="/signin"
        element={clerkConfigured ? <SignInPage /> : <Navigate to="/rooms" replace />}
      />
      <Route
        path="/dashboard"
        element={
          <RequireAuth>
            <DashboardPage />
          </RequireAuth>
        }
      />
      {/* Room forms. Creating is the gated action (see Lobby), not viewing. */}
      <Route
        path="/rooms"
        element={<Lobby state={state} onCreate={handleCreate} />}
      />
      <Route
        path="/join/:roomId"
        element={<JoinFlow state={state} onJoin={handleJoin} />}
      />
      <Route
        path="/meeting/:roomId"
        element={<MeetingRoute state={state} actions={actions} onLeave={handleLeave} />}
      />
      <Route path="/recent" element={<RecentPage />} />
      <Route
        path="/recap/:roomId"
        element={<RecapPageWrapper onBack={handleRecapBack} />}
      />
      {/* Secondary pages. They render standalone (not behind RequireAuth):
          a guest should be able to read what an account is before making one. */}
      <Route path="/about" element={<AboutPage />} />
      <Route path="/pricing" element={<PricingPage />} />
      <Route path="/account" element={<AccountPage />} />
              <Route path="/profile" element={<ProfilePage />} />
      {/* Staff only. Its own email + password sign-in, unrelated to Clerk. */}
      <Route path="/admin/*" element={<AdminApp />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    {feedback.dialog}
    </>
  );
}

/**
 * Gate for account-only routes.
 *
 * Waits for Clerk to resolve before deciding, so a signed-in user reloading
 * /dashboard is not bounced to the landing page mid-load. When accounts are
 * unconfigured the route is not gated at all — there is nothing to sign in to.
 */
function RequireAuth({ children }: { children: React.ReactNode }) {
  const { loading, signedIn, configured } = useSignedIn();
  if (!configured) return <>{children}</>;
  if (loading) {
    return (
      <div className="min-h-screen bg-bg-base flex items-center justify-center">
        <div className="w-10 h-10 rounded-full border-4 border-border border-t-primary animate-spin" />
      </div>
    );
  }
  if (!signedIn) return <Navigate to="/" replace />;
  return <>{children}</>;
}

function MeetingRoute({
  state,
  actions,
  onLeave,
}: {
  state: ReturnType<typeof useMeeting>[0];
  actions: ReturnType<typeof useMeeting>[1];
  onLeave: () => void;
}) {
  const roomId = useParamsRoomId();
  const [resuming, setResuming] = useState(false);
  const [resumeFailed, setResumeFailed] = useState(false);
  const triedRef = useRef(false);

  // Refresh recovery: if we landed on /meeting/:roomId with no active room in
  // memory (page reload), try to resume from the session snapshot instead of
  // bouncing the user back to the lobby with no way back in.
  useEffect(() => {
    if (state.room || !roomId || triedRef.current) return;
    triedRef.current = true;
    setResuming(true);
    actions
      .resumeSession()
      .then((ok) => {
        if (!ok) setResumeFailed(true);
      })
      .catch(() => setResumeFailed(true))
      .finally(() => setResuming(false));
  }, [state.room, roomId, actions]);

  if (resuming || (!state.room && !resumeFailed)) {
    // Either the resume is in flight, or it hasn't started yet (first
    // render after a refresh). NEVER navigate away here — the old code
    // rendered <Navigate to="/"> on first render (state.room is null)
    // before the resume effect ran, so a refresh always bounced to the
    // landing page. Only resume failure is allowed to kick us out.
    return (
      <div className="h-screen w-screen flex flex-col items-center justify-center gap-3 bg-bg text-foreground px-6">
        <div className="w-10 h-10 rounded-full border-4 border-border border-t-primary animate-spin" />
        <p className="text-sm text-muted">Rejoining your meeting…</p>
      </div>
    );
  }

  if (resumeFailed) {
    return <Navigate to="/" replace />;
  }

  if (!state.room || state.room.id !== roomId) {
    return <Navigate to="/" replace />;
  }

  // Meeting ended (host ended it): bounce to the landing page WITHOUT
  // rendering MeetingRoom — its video hooks (useTracks, useRemoteParticipants)
  // require a RoomContext, and liveKitRoom is already null here, so rendering
  // it would throw "No room provided" and blank the whole app.
  if (state.room?.state === 'ended') {
    return <Navigate to="/" replace />;
  }

  return (
    <LocalRoomContext.Provider value={state.liveKitRoom ?? undefined}>
      <MeetingRoom state={state} actions={actions} onLeave={onLeave} />
    </LocalRoomContext.Provider>
  );
}

function RecapPageWrapper({ onBack }: { onBack: () => void }) {
  const { roomId } = useParams<{ roomId: string }>();
  if (!roomId) return <Navigate to="/" replace />;
  return <RecapPage roomId={roomId} onBack={onBack} />;
}
