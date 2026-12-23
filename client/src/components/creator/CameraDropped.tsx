import { useEffect, useState } from 'react';
import { CAMERA_LIMIT_MS, countdown, type Drop } from '@/lib/cameraDrop';

interface CameraDroppedProps {
  drop: Drop;
  cameraOff: boolean;
  /** When the server will end the show, on this phone's clock. Null until it has said. */
  endsAt: number | null;
  onFix: () => void;
}

/** On the host's own screen: what stopped, what people see, how long is left, and the one button. */
export function CameraDropped({ drop, cameraOff, endsAt, onFix }: CameraDroppedProps) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);
  const left = (endsAt ?? drop.since + CAMERA_LIMIT_MS) - now;
  const elsewhere = drop.kind === 'elsewhere';

  return (
    <div className="pointer-events-none fixed inset-x-0 z-[12] mx-auto max-w-[430px] px-4" style={{ top: 'calc(env(safe-area-inset-top, 0px) + 62px)' }}>
      <div className="pointer-events-auto rounded-2xl bg-ink-900 p-4 shadow-2xl">
        <div role="alert">
          <h2 className="t-h1">{elsewhere ? 'Your show is on another screen' : drop.kind === 'connection' ? 'You lost connection' : 'Your camera stopped'}</h2>
          <p className="mt-1 text-chat text-secondary">{elsewhere ? 'You opened it somewhere else.' : cameraOff ? 'Viewers can\u2019t hear you.' : 'Viewers can\u2019t see you.'} {drop.note}</p>
        </div>
        {!elsewhere && (
          <p className="mt-1 text-chat font-semibold tabular-nums text-live" role="timer">
            {left > 0 ? `Your show ends in ${countdown(left)}` : 'Your show is ending'}
          </p>
        )}
        <button type="button" onClick={onFix} aria-busy={drop.fixing || undefined} className="q-btn q-btn-gold q-btn-lg mt-3 w-full">
          {drop.fixing ? 'Trying' : elsewhere ? 'Use this screen' : cameraOff ? 'Connect again' : 'Turn camera back on'}
        </button>
      </div>
    </div>
  );
}
