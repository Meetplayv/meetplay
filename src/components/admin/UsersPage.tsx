import { useState } from 'react';
import { FiDownload } from 'react-icons/fi';
import { adminApi, adminUrl, type Activity, type Permission } from '../../lib/adminApi';
import { date, Empty, inputClass, num, Page, Pager, quietButtonClass, Stat, Status, useDebounced, useLoad } from './ui';

const ACTIVITY: Record<Activity, { label: string; dot: string }> = {
  active: { label: 'Active', dot: 'bg-success' },
  slipping: { label: 'Slipping away', dot: 'bg-warning' },
  inactive: { label: 'Stopped using', dot: 'bg-destructive' },
  never: { label: 'No calls yet', dot: 'bg-muted' },
};

export default function UsersPage({ permissions }: { permissions: Permission[] }) {
  const [type, setType] = useState('');
  const [activity, setActivity] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const q = useDebounced(search);
  const filters = { type, activity, q };
  const { data, error, loading } = useLoad(() => adminApi.users({ ...filters, page }), JSON.stringify({ ...filters, page }));
  const on = (set: (v: string) => void) => (e: { target: { value: string } }) => {
    set(e.target.value);
    setPage(1);
  };

  return (
    <Page
      title="Users"
      actions={permissions.includes('export') && (
        <a href={adminUrl('users.csv', filters)} className={quietButtonClass}><FiDownload />Export CSV</a>
      )}
    >
      {data && (
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-4 mb-6">
          <Stat label="Registered" value={num(data.summary.accounts)} />
          <Stat label="Guests" value={num(data.summary.guests)} hint="Counted per browser" />
          <Stat label="Active" value={num(data.summary.active)} hint="On a call in the last 7 days" />
          <Stat label="Slipping away" value={num(data.summary.slipping)} hint="Last call 8 to 30 days ago" />
          <Stat label="Stopped using" value={num(data.summary.inactive)} hint="No call for over 30 days" />
        </div>
      )}
      <div className="flex flex-wrap gap-2 mb-4">
        <input type="search" aria-label="Search users" placeholder="Search names or emails" value={search} onChange={on(setSearch)} className={`${inputClass} flex-1 min-w-[200px]`} />
        <select aria-label="Type" value={type} onChange={on(setType)} className={inputClass}>
          <option value="">Everyone</option>
          <option value="account">Registered</option>
          <option value="guest">Guests</option>
        </select>
        <select aria-label="Activity" value={activity} onChange={on(setActivity)} className={inputClass}>
          <option value="">Any activity</option>
          {Object.entries(ACTIVITY).map(([id, a]) => <option key={id} value={id}>{a.label}</option>)}
        </select>
      </div>
      <Status error={error} loading={loading && !data} />
      {data && !error && (
        <>
          <div className="overflow-x-auto bg-bg-surface border border-border rounded-xl">
            <table className="w-full text-sm text-left">
              <thead className="text-xs text-muted">
                <tr>
                  {['Person', 'Activity', 'Last call', 'First seen'].map((h) => <th key={h} className="px-4 py-3 font-medium whitespace-nowrap">{h}</th>)}
                  {['Calls', 'Active days', 'Minutes', 'Feedback'].map((h) => <th key={h} className="px-4 py-3 font-medium text-right whitespace-nowrap">{h}</th>)}
                </tr>
              </thead>
              <tbody>
                {data.items.map((u, i) => (
                  <tr key={`${u.firstSeen}-${i}`} className="border-t border-border">
                    <td className="px-4 py-3">
                      <p className="font-medium text-foreground">{u.name}</p>
                      <p className="text-xs text-muted">{u.email ?? (u.type === 'guest' ? 'Guest' : 'Registered')}</p>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <span className="inline-flex items-center gap-2"><span className={`w-2 h-2 rounded-full ${ACTIVITY[u.activity].dot}`} />{ACTIVITY[u.activity].label}</span>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">{date(u.lastSeen)}</td>
                    <td className="px-4 py-3 whitespace-nowrap">{date(u.firstSeen)}</td>
                    <td className="px-4 py-3 text-right">{num(u.calls)}</td>
                    <td className="px-4 py-3 text-right">{num(u.activeDays)}</td>
                    <td className="px-4 py-3 text-right">{num(u.minutes)}</td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">{u.feedbackCount ? `${u.feedbackCount} (avg ${u.avgRating})` : '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {data.items.length === 0 && <Empty>No users match these filters.</Empty>}
          </div>
          <Pager page={page} total={data.total} pageSize={data.pageSize} onPage={setPage} />
        </>
      )}
    </Page>
  );
}
