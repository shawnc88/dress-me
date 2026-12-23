import { ReactNode, useState } from 'react';
import { ChevronLeft } from 'lucide-react';
import { goBack } from '@/lib/back';

/** Frame for signing in and up: Back in a 52px bar, one-line title, the form. */
export function AuthScreen({ title, lead, children, back = '/' }: { title: string; lead?: ReactNode; children: ReactNode; back?: string }) {
  return (
    <div className="under-notch min-h-[100dvh] bg-ground text-primary" style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 28px)' }}>
      <header data-hue="plum" className="on-field sticky top-0 z-20 safe-area-pt">
        <div className="mx-auto flex h-[52px] max-w-[460px] items-center pl-1">
          <button type="button" onClick={() => goBack(back)} aria-label="Back" className="top-action">
            <ChevronLeft className="h-[26px] w-[26px]" strokeWidth={1.9} />
          </button>
        </div>
      </header>
      <main>
        {/* Overlaps the bar by a pixel, so no line shows between them. */}
        <div data-hue="plum" className="on-field -mt-px rounded-b-[28px] pb-7 pt-2">
          <div className="mx-auto max-w-[460px] px-4">
            <h1 className="t-h1">{title}</h1>
            {lead && <p className="mt-2 text-chat">{lead}</p>}
          </div>
        </div>
        <div className="mx-auto max-w-[460px] px-4 pt-6">{children}</div>
      </main>
    </div>
  );
}

interface FieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: 'text' | 'email' | 'password';
  hint?: string;
  error?: string;
  autoComplete?: string;
  maxLength?: number;
}

/** A labelled field with its hint and error tied to it. Passwords get Show. */
export function AuthField({ id, label, value, onChange, type = 'text', hint, error, autoComplete, maxLength }: FieldProps) {
  const [shown, setShown] = useState(false);
  const secret = type === 'password';
  const plain = id === 'displayName';
  return (
    <div>
      <label htmlFor={id} className="mb-2 block text-body font-semibold text-primary">{label}</label>
      <div className="relative">
        <input
          id={id}
          name={id}
          type={secret && shown ? 'text' : type}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete={autoComplete}
          autoCapitalize={plain ? 'words' : 'none'}
          autoCorrect={plain ? undefined : 'off'}
          spellCheck={false}
          maxLength={maxLength}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined}
          className={`input-field ${secret ? '!pr-[76px]' : ''} ${error ? 'shadow-[inset_0_0_0_1px_#FF5A66]' : ''}`}
        />
        {secret && (
          <button
            type="button"
            onClick={() => setShown((v) => !v)}
            aria-pressed={shown}
            aria-label={shown ? 'Hide password' : 'Show password'}
            className="absolute right-1 top-0.5 flex h-11 min-w-[60px] items-center justify-center text-body font-semibold text-secondary"
          >
            {shown ? 'Hide' : 'Show'}
          </button>
        )}
      </div>
      {error ? (
        <p id={`${id}-error`} role="alert" className="mt-1.5 text-body text-live">{error}</p>
      ) : hint ? (
        <p id={`${id}-hint`} className="mt-1.5 text-body text-secondary">{hint}</p>
      ) : null}
    </div>
  );
}

/** Someone tapped "Remind me" while signed out (see hooks/useReminder). */
export function reminderWaiting(): boolean {
  try {
    const want = JSON.parse(sessionStorage.getItem('bwm:reminder') || 'null');
    return !!want?.showId && Date.now() - want.at < 30 * 60_000;
  } catch {
    return false;
  }
}

export const looksLikeEmail = (v: string) => /^\S+@\S+\.\S+$/.test(v.trim());
