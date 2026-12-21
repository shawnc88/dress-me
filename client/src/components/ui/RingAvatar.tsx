import { useEffect, useState } from 'react';
import { LIVE_RING, ringColors, ringGradient } from '@/lib/ringPalette';

interface Props {
  name: string;
  avatarUrl?: string | null;
  /** Outer size in px, ring included. */
  size?: number;
  live?: boolean;
  /** Draw the plain quiet edge instead of the revolving ring. */
  quiet?: boolean;
  className?: string;
}

function phase(seed: string) {
  let h = 0;
  for (let i = 0; i < seed.length; i += 1) h = (h * 31 + seed.charCodeAt(i)) % 4000;
  return h;
}

/**
 * A profile picture inside a glowing ring that slowly revolves. The colours
 * follow the season (lib/ringPalette); a live creator gets the live colours
 * and a faster turn.
 */
export function RingAvatar({ name, avatarUrl, size = 64, live = false, quiet = false, className = '' }: Props) {
  // The season is read after mount so the server and the browser draw the same first frame.
  const [colors, setColors] = useState<string[] | null>(null);
  useEffect(() => { setColors(ringColors()); }, []);

  const ring = Math.max(2.5, Math.round(size * 0.045));
  const gradient = ringGradient(live ? LIVE_RING : colors ?? ringColors(new Date(2000, 4, 1)));
  // Each ring starts at its own angle so a row of them does not turn in step.
  const delay = `-${phase(name)}ms`;
  const duration = live ? '2.4s' : '5s';

  return (
    <span className={`relative inline-flex flex-shrink-0 rounded-full ${className}`} style={{ width: size, height: size }}>
      {!quiet && (
        <>
          <span
            aria-hidden
            className="ring-orbit absolute rounded-full"
            style={{ inset: -1, background: gradient, filter: `blur(${Math.round(size * 0.1)}px)`, opacity: live ? 0.75 : 0.55, animationDuration: duration, animationDelay: delay }}
          />
          <span
            aria-hidden
            className="ring-orbit absolute inset-0 rounded-full"
            style={{ background: gradient, animationDuration: duration, animationDelay: delay }}
          />
        </>
      )}
      {quiet && <span aria-hidden className="absolute inset-0 rounded-full bg-white/10" />}
      <span
        className="absolute rounded-full overflow-hidden bg-ink-800 border-2 border-ink-950 flex items-center justify-center"
        style={{ inset: ring }}
      >
        {avatarUrl ? (
          <img src={avatarUrl} alt="" className="w-full h-full object-cover" loading="lazy" />
        ) : (
          <span className="font-bold text-primary" style={{ fontSize: size * 0.34 }}>
            {(name || '?').charAt(0).toUpperCase()}
          </span>
        )}
      </span>
    </span>
  );
}
