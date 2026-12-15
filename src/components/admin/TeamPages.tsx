import { useState, type FormEvent } from 'react';
import { adminApi, type Access, type Admin, type Permission, type Role } from '../../lib/adminApi';
import { buttonClass, Card, date, dateTime, Empty, inputClass, Page, quietButtonClass, Status, useLoad } from './ui';

const ROLES: Role[] = ['owner', 'manager', 'support', 'analyst'];
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

const PERMISSIONS: Array<[Permission, string]> = [
  ['insights.view', 'Overview and usage'],
  ['feedback.view', 'Read feedback'],
  ['feedback.identity', 'See who wrote feedback'],
  ['feedback.manage', 'Mark feedback as handled'],
  ['users.view', 'User names and emails'],
  ['export', 'Export CSV files'],
  ['team.manage', 'Team and activity log'],
];

export function TeamPage({ me }: { me: Admin }) {
  const { data, error, loading, reload } = useLoad(() => adminApi.team(), 'team');
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<Role>('support');
  const [problem, setProblem] = useState('');
  /** Any password in here is shown once: the server only keeps a hash. */
  const [issued, setIssued] = useState<({ email: string } & Access) | null>(null);
  /** Second click confirms, so a stray one cannot lock somebody out. */
  const [confirming, setConfirming] = useState('');

  const run = async (action: () => Promise<void>) => {
    setConfirming('');
    try {
      await action();
      setProblem('');
    } catch (e) {
      setProblem((e as Error).message);
    }
    await reload();
  };

  const add = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await adminApi.addMember({ email, name, role });
      setIssued({ email: r.member.email, emailed: r.emailed, temporaryPassword: r.temporaryPassword });
      setEmail('');
      setName('');
    });
  };

  const confirmable = (key: string, label: string, action: () => Promise<void>) =>
    confirming === key ? (
      <button className={`${quietButtonClass} border-destructive text-destructive`} onClick={() => void run(action)}>Confirm</button>
    ) : (
      <button className={quietButtonClass} onClick={() => setConfirming(key)}>{label}</button>
    );

  return (
    <Page title="Team">
      <div className="space-y-4">
        <Card title="Add someone" note={
          data?.emailAvailable
            ? 'They get an email with a link to choose their own password.'
            : 'Email is not set up, so you will get a temporary password to pass on. They choose their own when they first sign in.'
        }>
          <form onSubmit={add} className="flex flex-wrap gap-2">
            <input required aria-label="Name" placeholder="Name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} className={`${inputClass} flex-1 min-w-[160px]`} />
            <input required type="email" aria-label="Email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} className={`${inputClass} flex-1 min-w-[200px]`} />
            <select aria-label="Role" value={role} onChange={(e) => setRole(e.target.value as Role)} className={inputClass}>
              {ROLES.map((r) => <option key={r} value={r}>{cap(r)}</option>)}
            </select>
            <button className={buttonClass}>Add</button>
          </form>
        </Card>

        {issued && (
          <div role="status" className="border border-primary rounded-xl p-4 text-sm flex flex-wrap items-center gap-3">
            {issued.emailed ? (
              <p className="flex-1 min-w-[220px]">We emailed <strong>{issued.email}</strong> a link to choose a password.</p>
            ) : (
            <p className="flex-1 min-w-[220px]">
              {data?.emailAvailable && <span className="block text-destructive mb-1">The email could not be sent.</span>}
              Temporary password for <strong>{issued.email}</strong>:{' '}
              <code className="font-mono bg-bg-elevated px-2 py-1 rounded select-all">{issued.temporaryPassword}</code>
              <span className="block text-muted mt-1">Copy it now and send it privately. It will not be shown again.</span>
            </p>
            )}
            <button className={quietButtonClass} onClick={() => setIssued(null)}>Done</button>
          </div>
        )}
        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
        <Status error={error} loading={loading && !data} />

        {data && (
          <>
            <div className="overflow-x-auto bg-bg-surface border border-border rounded-xl">
              <table className="w-full text-sm text-left">
                <thead className="text-xs text-muted">
                  <tr>{['Person', 'Role', 'Last sign-in', ''].map((h) => <th key={h} className="px-4 py-3 font-medium whitespace-nowrap">{h}</th>)}</tr>
                </thead>
                <tbody>
                  {data.members.map((m) => {
                    const self = m.id === me.id;
                    return (
                      <tr key={m.id} className="border-t border-border">
                        <td className="px-4 py-3">
                          <p className="font-medium">{m.name}{self && <span className="text-muted font-normal"> (you)</span>}{m.disabled && <span className="text-destructive font-normal"> · Disabled</span>}</p>
                          <p className="text-xs text-muted">{m.email}</p>
                        </td>
                        <td className="px-4 py-3">
                          <select
                            aria-label={`Role for ${m.name}`}
                            value={m.role}
                            disabled={self}
                            onChange={(e) => void run(async () => { await adminApi.updateMember(m.id, { role: e.target.value as Role }); })}
                            className={`${inputClass} disabled:opacity-50`}
                          >
                            {ROLES.map((r) => <option key={r} value={r}>{cap(r)}</option>)}
                          </select>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap text-muted">{m.lastLoginAt ? date(m.lastLoginAt) : 'Never'}</td>
                        <td className="px-4 py-3">
                          {!self && (
                            <div className="flex justify-end gap-2 whitespace-nowrap">
                              {!m.disabled && confirmable(`reset-${m.id}`, 'Reset password', async () => {
                                const r = await adminApi.resetPassword(m.id);
                                setIssued({ email: m.email, ...r });
                              })}
                              {m.disabled ? (
                                <button className={quietButtonClass} onClick={() => void run(async () => { await adminApi.updateMember(m.id, { disabled: false }); })}>Enable</button>
                              ) : (
                                confirmable(`disable-${m.id}`, 'Disable', async () => { await adminApi.updateMember(m.id, { disabled: true }); })
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Card title="What each role can do" note="Nobody here can open transcripts, chat, recordings or matric numbers.">
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="text-xs text-muted">
                    <tr><th className="py-2 font-medium" />{ROLES.map((r) => <th key={r} className="py-2 px-3 font-medium">{cap(r)}</th>)}</tr>
                  </thead>
                  <tbody>
                    {PERMISSIONS.map(([p, label]) => (
                      <tr key={p} className="border-t border-border">
                        <td className="py-2">{label}</td>
                        {ROLES.map((r) => <td key={r} className="py-2 px-3">{data.roles[r].includes(p) ? 'Yes' : <span className="text-muted">No</span>}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          </>
        )}
      </div>
    </Page>
  );
}

export function ActivityLogPage() {
  const { data, error, loading } = useLoad(() => adminApi.audit(), 'audit');
  return (
    <Page title="Activity log">
      <Status error={error} loading={loading} />
      {data && (
        <Card note="The latest 200 actions by administrators.">
          {data.entries.length === 0 && <Empty>Nothing yet.</Empty>}
          <ul>
            {data.entries.map((e) => (
              <li key={e.id} className="py-2.5 border-t border-border text-sm flex flex-wrap gap-x-3">
                <span className="text-muted w-32">{dateTime(e.created_at)}</span>
                <span className="font-medium">{e.action}</span>
                {e.detail && <span className="text-muted">{e.detail}</span>}
                <span className="ml-auto text-muted">{e.admin_email}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </Page>
  );
}
