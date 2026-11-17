// Shared shell for the secondary pages (How it works, Pricing, Account).
//
// WHY a shared shell: the rail is the app's navigation, so a secondary page
// that swapped it out would feel like leaving the product. These pages keep the
// same left rail and top-right account controls as the landing page, and only
// the main canvas changes — the same model the landing page already uses.
//
// The rail deliberately does NOT repeat the landing page's "Rooms / Recent /
// Join a room" create-flow items; on a secondary page those would be noise.
// Instead it offers the way back plus a link to each sibling page.

import { ReactNode } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { FiArrowLeft, FiBookOpen, FiTag, FiUser } from 'react-icons/fi';
import ThemeToggle from './ThemeToggle';
import AccountMenu from './AccountMenu';
import { clerkConfigured } from './AccountsProvider';

interface Props {
  title: string;
  subtitle?: string;
  children: ReactNode;
}

const PAGES = [
  { path: '/about', label: 'How it works', icon: <FiBookOpen /> },
  { path: '/pricing', label: 'Pricing', icon: <FiTag /> },
  { path: '/account', label: 'Account', icon: <FiUser /> },
];

export default function DocsShell({ title, subtitle, children }: Props) {
  const navigate = useNavigate();
  const { pathname } = useLocation();

  return (
    <div className="min-h-screen w-screen bg-bg text-foreground">
      <header className="sticky top-0 z-20 border-b border-border bg-bg/90 backdrop-blur">
        <div className="flex items-center justify-between px-5 md:px-8 py-3">
          <div className="flex items-center gap-3">
            <button
              onClick={() => navigate('/')}
              className="flex items-center gap-1.5 text-sm text-muted hover:text-foreground transition-colors cursor-pointer"
              title="Back to MeetPlay"
            >
              <FiArrowLeft className="w-4 h-4" />
              <span className="hidden sm:inline">Back</span>
            </button>
            <span className="text-border">|</span>
            <button
              onClick={() => navigate('/')}
              className="font-heading font-bold text-foreground text-[15px] cursor-pointer"
            >
              MeetPlay
            </button>
          </div>
          <div className="flex items-center gap-2">
            {clerkConfigured && <AccountMenu />}
            <ThemeToggle />
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-5xl px-5 md:px-8 py-10 md:py-14 flex gap-10">
        {/* Side nav: same rail idea as the landing page, kept small. */}
        <aside className="hidden md:block w-52 shrink-0">
          <nav className="sticky top-24 space-y-1">
            {PAGES.map((p) => {
              const active = pathname === p.path;
              return (
                <button
                  key={p.path}
                  onClick={() => navigate(p.path)}
                  className={
                    'w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm transition-colors cursor-pointer text-left ' +
                    (active
                      ? 'bg-bg-surface text-foreground font-medium'
                      : 'text-muted hover:text-foreground hover:bg-bg-surface/60')
                  }
                >
                  <span className="w-4 h-4 flex items-center justify-center shrink-0">{p.icon}</span>
                  {p.label}
                </button>
              );
            })}
          </nav>
        </aside>

        <main className="min-w-0 flex-1 max-w-2xl">
          <h1 className="font-heading text-2xl md:text-[28px] font-bold text-foreground">{title}</h1>
          {subtitle && <p className="text-sm text-muted mt-2">{subtitle}</p>}
          <div className="mt-8">{children}</div>
        </main>
      </div>
    </div>
  );
}

/** A titled block, so both docs pages share one section rhythm. */
export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mb-8">
      <h2 className="font-heading text-base font-semibold text-foreground mb-2.5">{title}</h2>
      <div className="text-sm text-muted leading-relaxed space-y-2.5">{children}</div>
    </section>
  );
}

/** Code-ish callout for endpoint examples, matching the API-doc inspiration. */
export function CodeBlock({ children }: { children: ReactNode }) {
  return (
    <pre className="mt-2 rounded-lg border border-border bg-bg-surface px-3.5 py-3 text-[12px] font-mono text-foreground overflow-x-auto">
      {children}
    </pre>
  );
}
