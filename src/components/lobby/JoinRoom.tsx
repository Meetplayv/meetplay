import { useState } from 'react';
import { FiUserPlus, FiLock, FiChevronDown, FiChevronUp } from 'react-icons/fi';
import { getSavedName, saveName } from '../../lib/identity';

interface Props {
  roomId: string;
  onJoin: (
    roomId: string,
    name: string,
    password?: string,
    attendance?: { fullName?: string; matricNumber?: string }
  ) => Promise<void>;
  hasPassword: boolean;
}

export default function JoinRoom({ roomId, onJoin, hasPassword }: Props) {
  const [name, setName] = useState(getSavedName() ?? '');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // Attendance sheet fields. Open by default so a lecture gets a full roster
  // without anyone remembering to expand it; collapsible because a quick
  // one-to-one call should not have to fill in a register.
  const [fullName, setFullName] = useState('');
  const [matricNumber, setMatricNumber] = useState('');
  const [attendanceOpen, setAttendanceOpen] = useState(true);
  // Wrong-password lockout: max 3 attempts, then 30s cooldown
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [lockedUntil, setLockedUntil] = useState(0);

  const lockoutSeconds = Math.max(0, Math.ceil((lockedUntil - Date.now()) / 1000));
  const isLocked = lockoutSeconds > 0;

  const handleJoin = async () => {
    if (isLocked) return;
    if (!name.trim()) {
      setError('Please enter your name');
      return;
    }
    setLoading(true);
    setError('');
    try {
      saveName(name.trim());
      await onJoin(roomId, name.trim(), password || undefined, {
        // Trim and omit empties: the server treats absent as "not supplied",
        // which is different from "supplied but blank" when deciding whether
        // a matric number is already claimed.
        fullName: fullName.trim() || undefined,
        matricNumber: matricNumber.trim() || undefined,
      });
    } catch (e: any) {
      const msg = e?.message ?? 'Failed to join room';
      if (msg.toLowerCase().includes('wrong password')) {
        const attempts = failedAttempts + 1;
        setFailedAttempts(attempts);
        if (attempts >= 3) {
          setLockedUntil(Date.now() + 30_000);
          setFailedAttempts(0);
          setError('Too many wrong password attempts. Try again in 30 seconds.');
        } else {
          setError(`Wrong password. ${3 - attempts} attempt${3 - attempts === 1 ? '' : 's'} left.`);
        }
      } else {
        setError(msg);
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="p-6 max-w-md mx-auto space-y-5">
      <div className="flex items-center gap-3 mb-2">
        <div className="flex items-center justify-center w-10 h-10 rounded-full bg-secondary/20">
          <FiUserPlus className="w-5 h-5 text-secondary" />
        </div>
        <div>
          <h2 className="text-lg font-heading font-semibold text-foreground">Join Room</h2>
          <p className="text-xs text-muted">Room: {roomId.slice(0, 8)}…</p>
        </div>
      </div>

      <div>
        <label className="block text-sm font-medium text-muted mb-1.5">Your Name</label>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Enter your display name"
          maxLength={40}
          autoFocus
          className="w-full px-3 py-2.5 bg-bg-surface border border-border rounded-lg text-foreground placeholder:text-muted/50 focus:border-primary focus:ring-1 focus:ring-primary outline-none transition-colors text-sm"
        />
      </div>

      {/* Attendance roster — collapsible, open by default.

          Open by default because a lecture needs a complete register and
          nobody remembers to expand a collapsed section. The PDF/Markdown
          sheet generated at the end of the call is built from these two
          fields, so an empty section means a blank sheet row.

          `type="button"` on the toggle matters: inside a form a bare button
          defaults to submit, which would fire handleJoin on a collapse click. */}
      <div className="rounded-lg border border-border overflow-hidden">
        <button
          type="button"
          onClick={() => setAttendanceOpen((open) => !open)}
          aria-expanded={attendanceOpen}
          aria-controls="attendance-fields"
          className="w-full flex items-center justify-between gap-2 px-3 py-2.5 bg-bg-elevated/60 hover:bg-bg-elevated transition-colors cursor-pointer text-left"
        >
          <span className="text-sm font-medium text-foreground">
            Attendance details
            <span className="text-xs text-muted font-normal"> — used for the attendance sheet</span>
          </span>
          {attendanceOpen ? (
            <FiChevronUp className="w-4 h-4 text-muted flex-shrink-0" />
          ) : (
            <FiChevronDown className="w-4 h-4 text-muted flex-shrink-0" />
          )}
        </button>

        {attendanceOpen && (
          <div id="attendance-fields" className="p-3 space-y-3 border-t border-border">
            <div>
              <label className="block text-sm font-medium text-muted mb-1.5">Full Name</label>
              <input
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Surname first, e.g. Okonkwo Chidi"
                maxLength={80}
                className="w-full px-3 py-2.5 bg-bg-surface border border-border rounded-lg text-foreground placeholder:text-muted/50 focus:border-primary focus:ring-1 focus:ring-primary outline-none transition-colors text-sm"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-muted mb-1.5">Matric Number</label>
              <input
                value={matricNumber}
                onChange={(e) => setMatricNumber(e.target.value)}
                placeholder="e.g. 2021/1234"
                maxLength={40}
                className="w-full px-3 py-2.5 bg-bg-surface border border-border rounded-lg text-foreground placeholder:text-muted/50 focus:border-primary focus:ring-1 focus:ring-primary outline-none transition-colors text-sm"
              />
              <p className="text-[11px] text-muted/80 mt-1">
                One matric number per meeting — it identifies you on the sheet.
              </p>
            </div>
          </div>
        )}
      </div>

      {hasPassword && (
        <div>
          <label className="block text-sm font-medium text-muted mb-1.5 flex items-center gap-1.5">
            <FiLock className="w-3.5 h-3.5" /> Room Password
          </label>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Enter room password"
            className="w-full px-3 py-2.5 bg-bg-surface border border-border rounded-lg text-foreground placeholder:text-muted/50 focus:border-primary focus:ring-1 focus:ring-primary outline-none transition-colors text-sm"
          />
        </div>
      )}

      {error && (
        <div className="text-destructive text-sm bg-destructive/10 px-3 py-2 rounded-lg">{error}</div>
      )}

      <button
        onClick={handleJoin}
        disabled={loading || isLocked}
        className="w-full py-2.5 bg-secondary hover:opacity-90 text-on-primary font-medium rounded-lg transition-all duration-150 active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer text-sm"
      >
        {isLocked
          ? `Locked — try again in ${lockoutSeconds}s`
          : loading
            ? 'Joining…'
            : 'Join Meeting'}
      </button>
    </div>
  );
}