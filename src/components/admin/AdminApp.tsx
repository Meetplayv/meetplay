import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { FiActivity, FiBarChart2, FiKey, FiLogOut, FiMessageSquare, FiShield, FiTrendingUp, FiUsers } from 'react-icons/fi';
import ThemeToggle from '../ThemeToggle';
import { adminApi, setSignedOutHandler, type Permission, type Session } from '../../lib/adminApi';
import { ChangePassword, Login, SetPassword } from './Login';
import { OverviewPage, UsagePage } from './InsightsPages';
import FeedbackPage from './FeedbackPage';
import UsersPage from './UsersPage';
import { ActivityLogPage, TeamPage } from './TeamPages';

interface Section {
  path: string;
  label: string;
  icon: ReactNode;
  needs: Permission;
  page: (s: Session) => ReactNode;
}

// The server enforces permissions on every request. This list only decides
// what is worth showing.
const SECTIONS: Section[] = [
  { path: 'overview', label: 'Overview', icon: <FiBarChart2 />, needs: 'insights.view', page: () => <OverviewPage /> },
  { path: 'usage', label: 'Usage', icon: <FiTrendingUp />, needs: 'insights.view', page: () => <UsagePage /> },
  { path: 'feedback', label: 'Feedback', icon: <FiMessageSquare />, needs: 'feedback.view', page: (s) => <FeedbackPage permissions={s.permissions} /> },
  { path: 'users', label: 'Users', icon: <FiUsers />, needs: 'users.view', page: (s) => <UsersPage permissions={s.permissions} /> },
  { path: 'team', label: 'Team', icon: <FiShield />, needs: 'team.manage', page: (s) => <TeamPage me={s.admin} /> },
  { path: 'activity', label: 'Activity log', icon: <FiActivity />, needs: 'team.manage', page: () => <ActivityLogPage /> },
];

export default function AdminApp() {
  // undefined = still checking, null = signed out.
  const [session, setSession] = useState<Session | null | undefined>(undefined);

  useEffect(() => {
    setSignedOutHandler(() => setSession(null));
    adminApi.me().then(setSession, () => setSession(null));
    return () => setSignedOutHandler(() => {});
  }, []);

  const { pathname } = useLocation();

  const signOut = useCallback(() => {
    adminApi.logout().catch(() => undefined).finally(() => setSession(null));
  }, []);

  // Reached from an email, so it must work signed out, and even when someone
  // else is signed in on this browser.
  if (pathname === '/admin/set-password') return <SetPassword onDone={() => setSession(null)} />;
  if (session === undefined) return <div className="min-h-screen bg-bg-base" />;
  if (session === null) return <Login onSignedIn={setSession} />;
  if (session.admin.mustChangePassword) {
    return <ChangePassword forced onDone={setSession} onCancel={signOut} />;
  }

  const sections = SECTIONS.filter((s) => session.permissions.includes(s.needs));
  const link = ({ isActive }: { isActive: boolean }) =>
    'flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm whitespace-nowrap transition-colors ' +
    (isActive ? 'bg-bg-elevated text-foreground font-medium' : 'text-muted hover:text-foreground');

  return (
    <div className="min-h-screen bg-bg-base text-foreground md:flex">
      <aside className="md:w-56 md:h-screen md:sticky md:top-0 flex-shrink-0 border-b md:border-b-0 md:border-r border-border bg-bg-surface p-4 flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <div>
            <p className="font-heading font-bold">MeetPlay</p>
            <p className="text-xs text-muted">Administration</p>
          </div>
          <ThemeToggle />
        </div>
        <nav className="flex md:flex-col gap-1 overflow-x-auto">
          {sections.map((s) => (
            <NavLink key={s.path} to={`/admin/${s.path}`} className={link}>{s.icon}{s.label}</NavLink>
          ))}
        </nav>
        <div className="md:mt-auto flex md:flex-col items-center md:items-stretch gap-1 md:border-t border-border md:pt-3">
          <div className="px-3 mr-auto md:mb-1 min-w-0">
            <p className="text-sm font-medium truncate">{session.admin.name}</p>
            <p className="text-xs text-muted capitalize">{session.admin.role}</p>
          </div>
          <NavLink to="/admin/password" className={link}><FiKey />Password</NavLink>
          <button onClick={signOut} className={`${link({ isActive: false })} cursor-pointer`}><FiLogOut />Sign out</button>
        </div>
      </aside>
      <main className="flex-1 min-w-0 p-4 md:p-8">
        <Routes>
          {sections.map((s) => <Route key={s.path} path={s.path} element={s.page(session)} />)}
          <Route path="password" element={<ChangePassword onDone={setSession} />} />
          <Route path="*" element={<Navigate to={`/admin/${sections[0]?.path ?? 'password'}`} replace />} />
        </Routes>
      </main>
    </div>
  );
}
