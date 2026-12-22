import { useEffect, useState } from 'react';

interface Props {
  name: string;
  avatarUrl?: string | null;
  /** Outer size in px, ring included. */
  size?: number;
  /** Red ring: live right now. Nobody else gets a ring. */
  live?: boolean;
  /** Kept for existing callers: without `live` every picture is plain now. */
  quiet?: boolean;
  className?: string;
}

/** A profile picture at any size. For the standard sizes use Face. */
export function RingAvatar({ name, avatarUrl, size = 64, live = false, className = '' }: Props) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [avatarUrl]);
  return (
    <span
      className={`relative inline-flex flex-shrink-0 rounded-full ${className}`}
      style={{ width: size, height: size, padding: live ? 4 : 0, boxShadow: live ? 'inset 0 0 0 2px var(--live-dot)' : undefined }}
    >
      <span className="flex h-full w-full items-center justify-center overflow-hidden rounded-full bg-ink-800">
        {avatarUrl && !broken ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={avatarUrl} alt="" className="h-full w-full object-cover" loading="lazy" draggable={false} onError={() => setBroken(true)} />
        ) : (
          <span className="font-[650] text-primary" style={{ fontSize: Math.max(13, size * 0.34) }}>
            {(Array.from(name.trim())[0] || '?').toUpperCase()}
          </span>
        )}
      </span>
    </span>
  );
}
