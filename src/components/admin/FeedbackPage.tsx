import { useState } from 'react';
import { FiDownload, FiStar } from 'react-icons/fi';
import { ISSUES } from '../../lib/callFeedback';
import { adminApi, adminUrl, type FeedbackItem, type FeedbackStatus, type Permission } from '../../lib/adminApi';
import { Bars } from './charts';
import { Card, dateTime, Empty, inputClass, num, Page, Pager, quietButtonClass, RangePicker, Stat, Status, useDebounced, useLoad } from './ui';

const STATUSES: Array<{ id: FeedbackStatus; label: string }> = [
  { id: 'new', label: 'New' },
  { id: 'reviewed', label: 'Reviewed' },
  { id: 'resolved', label: 'Resolved' },
];
const issueLabel = (id: string) => ISSUES.find((i) => i.id === id)?.label ?? id;

export default function FeedbackPage({ permissions }: { permissions: Permission[] }) {
  const [days, setDays] = useState(30);
  const [status, setStatus] = useState('');
  const [rating, setRating] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [saveError, setSaveError] = useState('');
  const q = useDebounced(search);
  const filters = { days, status, rating, q };
  const { data, error, loading, reload } = useLoad(
    () => adminApi.feedback({ ...filters, page }),
    JSON.stringify({ ...filters, page }),
  );
  /** Any filter change goes back to the first page. */
  const on = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setPage(1);
  };

  const changeStatus = async (item: FeedbackItem, next: FeedbackStatus) => {
    try {
      await adminApi.setFeedbackStatus(item.id, next);
      setSaveError('');
    } catch (e) {
      setSaveError((e as Error).message);
    }
    await reload();
  };

  return (
    <Page
      title="Feedback"
      actions={
        <>
          <RangePicker days={days} onChange={on(setDays)} />
          {permissions.includes('export') && (
            <a href={adminUrl('feedback.csv', filters)} className={quietButtonClass}><FiDownload />Export CSV</a>
          )}
        </>
      }
    >
      {data && (
        <div className="grid lg:grid-cols-3 gap-4 mb-6">
          <div className="grid grid-cols-2 lg:grid-cols-1 gap-4">
            <Stat label="Average rating"
              tip="The average of all star ratings in the selected date range. The search, status and rating filters below do not change it."
              value={num(data.summary.avgRating, ' / 5')} hint={`From ${num(data.summary.count)} responses`} />
            <Stat label="Waiting for review"
              tip="Feedback in the selected date range still marked New. It leaves this count when someone changes it to Reviewed or Resolved."
              value={num(data.summary.open)} />
          </div>
          <Card title="Ratings"
            tip="How many people chose each number of stars in the selected date range."
          >
            <Bars rows={data.summary.ratings.map((r) => ({ label: `${r.rating} ${r.rating === 1 ? 'star' : 'stars'}`, value: r.count }))} />
          </Card>
          <Card title="What went wrong"
            tip="Problems people ticked when giving feedback. One person can tick several, so these can add up to more than the number of responses."
          >
            {data.summary.issues.length ? (
              <Bars rows={data.summary.issues.map((i) => ({ label: issueLabel(i.issue), value: i.count }))} />
            ) : (
              <Empty>No problems reported.</Empty>
            )}
          </Card>
        </div>
      )}

      <div className="flex flex-wrap gap-2 mb-4">
        <input
          type="search"
          aria-label="Search feedback"
          placeholder={permissions.includes('feedback.identity') ? 'Search comments or names' : 'Search comments'}
          value={search}
          onChange={(e) => on(setSearch)(e.target.value)}
          className={`${inputClass} flex-1 min-w-[200px]`}
        />
        <select aria-label="Status" value={status} onChange={(e) => on(setStatus)(e.target.value)} className={inputClass}>
          <option value="">Any status</option>
          {STATUSES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
        <select aria-label="Rating" value={rating} onChange={(e) => on(setRating)(e.target.value)} className={inputClass}>
          <option value="">Any rating</option>
          {[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{n} {n === 1 ? 'star' : 'stars'}</option>)}
        </select>
      </div>

      {saveError && <p role="alert" className="text-sm text-destructive mb-3">{saveError}</p>}
      <Status error={error} loading={loading && !data} />
      {data && !error && (
        <>
          <ul className="space-y-3">
            {data.items.map((f) => (
              <li key={f.id} className="bg-bg-surface border border-border rounded-xl p-4">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <span className="inline-flex" role="img" aria-label={`${f.rating} out of 5`}>
                    {[1, 2, 3, 4, 5].map((n) => (
                      <FiStar key={n} className={`w-4 h-4 ${n <= f.rating ? 'text-warning fill-current' : 'text-border'}`} />
                    ))}
                  </span>
                  {f.person && (
                    <span className="text-sm">
                      <strong className="font-medium">{f.person.name}</strong>
                      <span className="text-muted"> {f.person.email ?? (f.person.registered ? '' : 'Guest')}</span>
                    </span>
                  )}
                  <span className="text-xs text-muted">{f.isHost ? 'Host · ' : ''}{dateTime(f.createdAt)}</span>
                  <span className="ml-auto">
                    {permissions.includes('feedback.manage') ? (
                      <select
                        aria-label="Change status"
                        value={f.status}
                        onChange={(e) => void changeStatus(f, e.target.value as FeedbackStatus)}
                        className={inputClass}
                      >
                        {STATUSES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                      </select>
                    ) : (
                      <span className="text-xs text-muted">{STATUSES.find((s) => s.id === f.status)?.label}</span>
                    )}
                  </span>
                </div>
                {f.issues.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {f.issues.map((i) => (
                      <span key={i} className="px-2 py-0.5 rounded-full bg-bg-elevated text-xs text-foreground">{issueLabel(i)}</span>
                    ))}
                  </div>
                )}
                {f.comment && <p className="mt-2 text-sm text-foreground whitespace-pre-wrap break-words">{f.comment}</p>}
                {f.handledBy && f.handledAt && (
                  <p className="mt-2 text-xs text-muted">Last updated by {f.handledBy}, {dateTime(f.handledAt)}</p>
                )}
              </li>
            ))}
          </ul>
          {data.items.length === 0 && <Empty>No feedback matches these filters.</Empty>}
          <Pager page={page} total={data.total} pageSize={data.pageSize} onPage={setPage} />
        </>
      )}
    </Page>
  );
}
