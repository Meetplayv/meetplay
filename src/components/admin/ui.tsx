import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

export const inputClass =
  'rounded-lg bg-bg-base border border-border px-3 py-2 text-sm text-foreground placeholder:text-muted';
export const buttonClass =
  'px-4 py-2 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-sm font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed';
export const quietButtonClass =
  'inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-border text-sm text-foreground hover:bg-bg-elevated cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed';

/**
 * Load on mount and whenever `key` changes. The previous data stays on screen
 * meanwhile, and a slow response for an older key can never overwrite a newer one.
 */
export function useLoad<T>(load: () => Promise<T>, key: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const loadRef = useRef(load);
  loadRef.current = load;
  const latest = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++latest.current;
    setLoading(true);
    try {
      const result = await loadRef.current();
      if (mine !== latest.current) return;
      setData(result);
      setError('');
    } catch (e) {
      if (mine === latest.current) setError((e as Error).message);
    } finally {
      if (mine === latest.current) setLoading(false);
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [key, reload]);
  return { data, setData, error, loading, reload };
}

export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function Page({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="max-w-6xl mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <h1 className="font-heading text-2xl font-bold text-foreground">{title}</h1>
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      </div>
      {children}
    </div>
  );
}

export function Card({ title, note, children }: { title?: string; note?: string; children: ReactNode }) {
  return (
    <section className="bg-bg-surface border border-border rounded-xl p-5 min-w-0">
      {title && <h2 className="font-heading text-sm font-semibold text-foreground">{title}</h2>}
      {note && <p className="text-xs text-muted mt-0.5">{note}</p>}
      <div className={title ? 'mt-4' : ''}>{children}</div>
    </section>
  );
}

interface StatProps {
  label: string;
  value: ReactNode;
  hint?: string;
  /** Same measure for the period before, to show the change. */
  now?: number | null;
  before?: number | null;
}

export function Stat({ label, value, hint, now, before }: StatProps) {
  let change: string | null = null;
  if (now != null && before) {
    const pct = Math.round(((now - before) / before) * 100);
    change = pct === 0 ? 'Same as previous period' : `${pct > 0 ? '▲' : '▼'} ${Math.abs(pct)}% vs previous period`;
  }
  return (
    <div className="bg-bg-surface border border-border rounded-xl p-4">
      <p className="text-xs text-muted">{label}</p>
      <p className="mt-1 font-heading text-2xl font-bold text-foreground">{value}</p>
      {(change ?? hint) && <p className="mt-1 text-xs text-muted">{change ?? hint}</p>}
    </div>
  );
}

export function Status({ error, loading }: { error: string; loading: boolean }) {
  if (error) {
    return <p role="alert" className="text-sm text-destructive py-6">{error}</p>;
  }
  return loading ? <p role="status" className="text-sm text-muted py-6">Loading…</p> : null;
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="text-sm text-muted py-6 text-center">{children}</p>;
}

export const RANGES = [7, 30, 90, 365];

export function RangePicker({ days, onChange }: { days: number; onChange: (d: number) => void }) {
  return (
    <select aria-label="Date range" value={days} onChange={(e) => onChange(Number(e.target.value))} className={inputClass}>
      {RANGES.map((d) => (
        <option key={d} value={d}>Last {d === 365 ? '12 months' : `${d} days`}</option>
      ))}
    </select>
  );
}

export function Pager({ page, total, pageSize, onPage }: {
  page: number; total: number; pageSize: number; onPage: (p: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="flex items-center justify-between mt-4 text-sm text-muted">
      <span>{total.toLocaleString()} {total === 1 ? 'result' : 'results'}</span>
      {pages > 1 && (
        <div className="flex items-center gap-2">
          <button className={quietButtonClass} disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
          <span>Page {page} of {pages}</span>
          <button className={quietButtonClass} disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</button>
        </div>
      )}
    </div>
  );
}

export const num = (n: number | null | undefined, suffix = '') => (n == null ? '–' : `${n.toLocaleString()}${suffix}`);
export const date = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '–';
export const dateTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
