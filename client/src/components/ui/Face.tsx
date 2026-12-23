import { useEffect, useState } from 'react';
import { personHue } from '@/lib/hue';

interface FaceProps {
  name: string;
  src?: string | null;
  /** Their username: it picks the color behind the letter when there is no picture. */
  hueKey?: string | null;
  /** 28 chat, 36 crowds, 44 rows and headers, 52 the picture's edge. */
  size?: 28 | 36 | 44 | 52;
  /** Red ring: this person is live right now. The only ring there is. */
  live?: boolean;
  className?: string;
}

/** A person: their picture, or the first letter of their name on their own color. */
export function Face({ name, src, hueKey, size = 44, live, className = '' }: FaceProps) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [src]);
  const photo = !!src && !broken;
  return (
    <span
      aria-hidden
      data-hue={photo ? undefined : personHue(hueKey || name)}
      className={`inline-flex flex-none items-center justify-center overflow-hidden rounded-full text-primary ${photo ? 'bg-ink-800' : 'bg-hue-field'} ${className}`}
      style={{
        width: size,
        height: size,
        fontSize: size >= 44 ? 17 : 13,
        fontWeight: 650,
        boxShadow: live ? '0 0 0 2px rgb(var(--ink-950)), 0 0 0 4px var(--live-dot)' : undefined,
      }}
    >
      {photo ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src!} alt="" width={size} height={size} draggable={false} className="h-full w-full object-cover" onError={() => setBroken(true)} />
      ) : (
        (Array.from(name.trim())[0] || '?').toUpperCase()
      )}
    </span>
  );
}
