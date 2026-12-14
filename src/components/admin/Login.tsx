import { useState, type FormEvent } from 'react';
import { FiEye, FiEyeOff } from 'react-icons/fi';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { adminApi, type Session } from '../../lib/adminApi';
import { buttonClass, inputClass, Page } from './ui';

function Field({ label, type, ...input }: { label: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  const [visible, setVisible] = useState(false);
  const secret = type === 'password';
  return (
    <label className="block text-sm">
      <span className="text-muted">{label}</span>
      <span className="relative block mt-1.5">
        <input required {...input} type={secret && visible ? 'text' : type} className={`${inputClass} w-full ${secret ? 'pr-11' : ''}`} />
        {secret && (
          <button
            type="button"
            onClick={() => setVisible(!visible)}
            aria-label={visible ? 'Hide password' : 'Show password'}
            aria-pressed={visible}
            className="absolute inset-y-0 right-0 px-3 flex items-center text-muted hover:text-foreground cursor-pointer"
          >
            {visible ? <FiEyeOff className="w-4 h-4" /> : <FiEye className="w-4 h-4" />}
          </button>
        )}
      </span>
    </label>
  );
}

function Centered({ title, note, children }: { title: string; note: string; children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-bg-base text-foreground flex items-center justify-center p-4">
      <div className="w-full max-w-sm bg-bg-surface border border-border rounded-2xl p-6">
        <h1 className="font-heading text-xl font-bold">{title}</h1>
        <p className="text-sm text-muted mt-1 mb-5">{note}</p>
        {children}
      </div>
    </div>
  );
}

const linkClass = 'block mx-auto text-sm text-muted hover:text-foreground cursor-pointer';

export function Login({ onSignedIn }: { onSignedIn: (s: Session) => void }) {
  const [forgot, setForgot] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      onSignedIn(await adminApi.login(email, password));
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  if (forgot) return <ForgotPassword initialEmail={email} onBack={() => setForgot(false)} />;

  return (
    <Centered title="MeetPlay administration" note="For staff only. Ask an owner if you need access.">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Email" type="email" autoComplete="username" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
        <Field label="Password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <button className={`${buttonClass} w-full`} disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        <button type="button" onClick={() => setForgot(true)} className={linkClass}>Forgot password?</button>
      </form>
    </Centered>
  );
}

function ForgotPassword({ initialEmail, onBack }: { initialEmail: string; onBack: () => void }) {
  const [email, setEmail] = useState(initialEmail);
  const [error, setError] = useState('');
  const [result, setResult] = useState<'sent' | 'no-email' | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      setResult((await adminApi.forgotPassword(email)).emailAvailable ? 'sent' : 'no-email');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Centered title="Forgot password" note="We will email you a link to choose a new one.">
      {result ? (
        <p role="status" className="text-sm mb-5">
          {result === 'sent'
            ? `If ${email} belongs to a team member, a link is on its way. It expires in 1 hour. Check your spam folder too.`
            : 'Email is not set up yet. Ask an owner to reset your password from the Team page.'}
        </p>
      ) : (
        <form onSubmit={submit} className="space-y-4 mb-4">
          <Field label="Email" type="email" autoComplete="username" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <button className={`${buttonClass} w-full`} disabled={busy}>{busy ? 'Sending…' : 'Send link'}</button>
        </form>
      )}
      <button type="button" onClick={onBack} className={linkClass}>Back to sign in</button>
    </Centered>
  );
}

/** Where invitation and reset emails lead. */
export function SetPassword({ onDone }: { onDone: () => void }) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState('');
  const [savedFor, setSavedFor] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (password !== repeat) return setError('The passwords do not match');
    try {
      setSavedFor((await adminApi.setPassword(token, password)).email);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  if (savedFor) {
    return (
      <Centered title="Password saved" note={`You can now sign in as ${savedFor}.`}>
        <button className={`${buttonClass} w-full`} onClick={() => { onDone(); navigate('/admin', { replace: true }); }}>Go to sign in</button>
      </Centered>
    );
  }
  return (
    <Centered title="Choose a password" note="At least 10 characters.">
      <form onSubmit={submit} className="space-y-4 mb-4">
        <Field label="New password" type="password" autoComplete="new-password" minLength={10} autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
        <Field label="New password again" type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} />
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <button className={`${buttonClass} w-full`}>Save password</button>
      </form>
      <Link to="/admin" className={`${linkClass} text-center`}>Back to sign in</Link>
    </Centered>
  );
}

export function ChangePassword({ forced, onDone, onCancel }: {
  /** First login with a temporary password: shown instead of the app. */
  forced?: boolean;
  onDone: (s: Session) => void;
  onCancel?: () => void;
}) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaved(false);
    if (next !== repeat) return setError('The new passwords do not match');
    try {
      const session = await adminApi.changePassword(current, next);
      setCurrent('');
      setNext('');
      setRepeat('');
      setError('');
      setSaved(true);
      onDone(session);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const form = (
    <form onSubmit={submit} className="space-y-4 max-w-sm">
      <Field label={forced ? 'Temporary password' : 'Current password'} type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
      <Field label="New password (at least 10 characters)" type="password" autoComplete="new-password" minLength={10} value={next} onChange={(e) => setNext(e.target.value)} />
      <Field label="New password again" type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} />
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {saved && <p role="status" className="text-sm text-foreground">Password changed. Your other sessions were signed out.</p>}
      <div className="flex items-center gap-4">
        <button className={buttonClass}>Change password</button>
        {onCancel && <button type="button" onClick={onCancel} className="text-sm text-muted hover:text-foreground cursor-pointer">Sign out</button>}
      </div>
    </form>
  );

  return forced ? (
    <Centered title="Choose a password" note="Your temporary password only works once. Set your own to continue.">{form}</Centered>
  ) : (
    <Page title="Change password">{form}</Page>
  );
}
