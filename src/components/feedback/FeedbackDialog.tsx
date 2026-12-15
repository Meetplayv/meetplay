import { useEffect, useRef, useState } from 'react';
import { FiCheckCircle, FiStar, FiX } from 'react-icons/fi';
import { ISSUES, type FeedbackAnswer } from '../../lib/callFeedback';

interface Props {
  /** `in_call` is a corner card that leaves the meeting usable; `exit` is a modal. */
  mode: 'in_call' | 'exit';
  onSubmit: (answer: Omit<FeedbackAnswer, 'source'>) => Promise<void>;
  onClose: () => void;
}

const RATING_LABELS = ['Very poor', 'Poor', 'Okay', 'Good', 'Excellent'];

export default function FeedbackDialog({ mode, onSubmit, onClose }: Props) {
  const [rating, setRating] = useState(0);
  const [hover, setHover] = useState(0);
  const [issues, setIssues] = useState<string[]>([]);
  const [comment, setComment] = useState('');
  const [phase, setPhase] = useState<'form' | 'sending' | 'sent'>('form');
  const [error, setError] = useState('');
  const cardRef = useRef<HTMLDivElement>(null);
  const exit = mode === 'exit';

  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // Only the modal takes focus and Escape. Mid-call, stealing either would
  // interrupt someone typing in chat.
  useEffect(() => {
    if (!exit) return;
    if (!cardRef.current?.contains(document.activeElement)) cardRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [exit]);

  useEffect(() => {
    if (phase !== 'sent') return;
    const t = setTimeout(() => closeRef.current(), 2000);
    return () => clearTimeout(t);
  }, [phase]);

  const submit = async () => {
    setPhase('sending');
    setError('');
    try {
      // Issues are only offered for low ratings, so drop any picked before
      // the rating was raised.
      await onSubmit({ rating, issues: rating <= 3 ? issues : [], comment: comment.trim() });
      setPhase('sent');
    } catch {
      setError('That did not send. Please try again.');
      setPhase('form');
    }
  };

  const shown = hover || rating;

  const card = (
    <div
      ref={cardRef}
      role="dialog"
      aria-modal={exit}
      aria-labelledby="feedback-title"
      tabIndex={-1}
      className={
        'bg-bg-surface border border-border rounded-2xl shadow-2xl p-5 outline-none overflow-y-auto ' +
        (exit
          ? 'w-full max-w-md max-h-full'
          : 'fixed z-40 bottom-24 left-3 right-3 sm:left-4 sm:right-auto sm:w-80 max-h-[70vh]')
      }
    >
      {phase === 'sent' ? (
        <div role="status" className="flex items-center gap-3 text-foreground">
          <FiCheckCircle className="w-6 h-6 text-success flex-shrink-0" />
          <p className="text-sm font-medium">Thank you. Your feedback was sent.</p>
        </div>
      ) : (
        <>
          <div className="flex items-start justify-between gap-3">
            <h2 id="feedback-title" className="font-heading font-semibold text-foreground">
              {exit ? 'How was your call?' : 'How is the call going?'}
            </h2>
            <button
              onClick={onClose}
              aria-label="Close feedback"
              className="p-1 -m-1 rounded-md text-muted hover:text-foreground cursor-pointer"
            >
              <FiX className="w-5 h-5" />
            </button>
          </div>

          <div className="mt-3 flex items-center gap-1" onMouseLeave={() => setHover(0)}>
            {RATING_LABELS.map((label, i) => {
              const n = i + 1;
              return (
                <button
                  key={n}
                  onClick={() => setRating(n)}
                  onMouseEnter={() => setHover(n)}
                  aria-pressed={rating === n}
                  aria-label={`${n} out of 5: ${label}`}
                  className="p-1 cursor-pointer"
                >
                  <FiStar
                    className={`w-7 h-7 ${n <= shown ? 'text-warning fill-current' : 'text-muted'}`}
                  />
                </button>
              );
            })}
            <span className="ml-2 text-sm text-muted">{shown ? RATING_LABELS[shown - 1] : ''}</span>
          </div>

          {rating > 0 && rating <= 3 && (
            <fieldset className="mt-4">
              <legend className="text-sm text-muted mb-2">What went wrong?</legend>
              <div className="flex flex-wrap gap-2">
                {ISSUES.map(({ id, label }) => {
                  const on = issues.includes(id);
                  return (
                    <button
                      key={id}
                      onClick={() => setIssues(on ? issues.filter((x) => x !== id) : [...issues, id])}
                      aria-pressed={on}
                      className={`px-3 py-1.5 rounded-full text-sm border cursor-pointer transition-colors ${
                        on
                          ? 'bg-primary text-on-primary border-primary'
                          : 'border-border text-foreground hover:bg-bg-elevated'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </fieldset>
          )}

          {rating > 0 && (
            <label className="block mt-4">
              <span className="text-sm text-muted">Anything to add? (optional)</span>
              <textarea
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                maxLength={2000}
                rows={3}
                className="mt-1.5 w-full rounded-lg bg-bg-base border border-border px-3 py-2 text-sm text-foreground resize-none"
              />
            </label>
          )}

          {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}

          <div className="mt-4 flex items-center justify-between gap-3">
            <p className="text-xs text-muted">Your name is included so we can follow up.</p>
            <button
              onClick={submit}
              disabled={!rating || phase === 'sending'}
              className="flex-shrink-0 px-4 py-2 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-sm font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {phase === 'sending' ? 'Sending…' : 'Send'}
            </button>
          </div>
        </>
      )}
    </div>
  );

  // The wrapper element is the same in both modes so switching between them
  // keeps the card mounted, and with it whatever was already typed.
  return (
    <div className={exit ? 'fixed inset-0 z-50 flex items-center justify-center p-4 bg-overlay' : ''}>{card}</div>
  );
}
