import { useEffect, useState } from 'react';
import { CAMERA_LIMIT_MS, countdown, type Drop } from '@/lib/cameraDrop';
import { haptic } from '@/utils/native';

interface CameraDroppedProps {
  drop: Drop;
  cameraOff: boolean;
  /** Before the show is live nobody is watching, and nothing is counting. */
  live: boolean;
  /** Why the show has not started, when starting it failed. */
  startError: string;
  /** When the server will end the show, on this phone's clock. Null until it has said. */
  endsAt: number | null;
  /** The keyboard is up: leave the message box free. */
  compact: boolean;
  /** How far the visible screen is scrolled down (iPhone keyboard). */
  top: number;
  onFix: () => void;
}

/** On the host's own screen: what stopped, what people see, how long is left, and the one button. */
export function CameraDropped({ drop, cameraOff, live, startError, endsAt, compact, top, onFix }: CameraDroppedProps) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);
  const { kind } = drop;
  const elsewhere = kind === 'elsewhere';
  useEffect(() => { if (!elsewhere) haptic('error'); }, [elsewhere]);

  const left = (endsAt ?? drop.since + CAMERA_LIMIT_MS) - now;
  const title = elsewhere ? 'Your show is on another screen'
    : kind === 'ours' ? 'Your picture isn\u2019t going out'
      : kind === 'connection' ? 'You lost connection' : 'Your camera stopped';
  const seen = elsewhere ? 'You opened it somewhere else.'
    : !live ? startError || 'Your show hasn\u2019t started yet.'
      : cameraOff ? 'Viewers can\u2019t hear you.' : 'Viewers can\u2019t see you.';
  const more = kind === 'ours' ? 'The problem is on our side. Stay here while we fix it.' : drop.note;
  const count = live && !elsewhere && (left > 0 ? `Your show ends in ${countdown(left)}` : 'Your show is ending');
  const action = drop.fixing ? 'Trying' : elsewhere ? 'Use this screen' : cameraOff ? 'Connect again' : 'Turn camera back on';

  return (
    <div className="pointer-events-none fixed inset-x-0 z-[12] mx-auto max-w-[430px] px-4" style={{ top: `calc(env(safe-area-inset-top, 0px) + ${top + (compact ? 54 : 62)}px)` }}>
      <div className={`pointer-events-auto rounded-2xl bg-ink-900 shadow-2xl ${compact ? 'flex items-center gap-3 px-4 py-2.5' : 'p-4'}`}>
        <div className="min-w-0 flex-1">
          <div role="alert">
            <h2 className={compact ? 'text-body font-semibold text-primary' : 't-h1'}>{title}</h2>
            {!compact && <p className="mt-1 text-chat text-secondary">{seen} {more}</p>}
          </div>
          {count && <p className={`font-semibold tabular-nums text-live ${compact ? 'text-body' : 'mt-1 text-chat'}`} role="timer">{count}</p>}
        </div>
        {kind !== 'ours' && (
          <button
            type="button"
            onClick={onFix}
            aria-busy={drop.fixing || undefined}
            aria-label={compact ? action : undefined}
            className={`q-btn q-btn-gold ${compact ? 'q-btn-sm flex-none' : 'q-btn-lg mt-3 w-full'}`}
          >
            {!compact || drop.fixing ? action : elsewhere ? 'Use this' : cameraOff ? 'Connect' : 'Turn on'}
          </button>
        )}
      </div>
    </div>
  );
}
