import { useEffect, useState } from 'react';
import { getGift } from '@/lib/liveEffects/catalog';
import { markThumbMissing, onManifestChange, thumbUrl } from '@/components/live-effects/glb/manifest';

interface GiftArtProps {
  /** Catalog id: "rose", "crown". Unknown ids draw a plain gift. */
  id: string;
  /** 28 in a chat line, 56 in the tray, larger for a big gift. */
  size?: number;
  className?: string;
}

/** A gift's own artwork. If the picture is missing it falls back to the gift's emoji, so it is never blank. */
export function GiftArt({ id, size = 40, className = '' }: GiftArtProps) {
  const [, bump] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => onManifestChange(() => bump((n) => n + 1)), []);
  useEffect(() => setFailed(false), [id]);
  const src = failed ? null : thumbUrl(id);
  if (!src) {
    return (
      <span aria-hidden className={`inline-flex flex-none items-center justify-center leading-none ${className}`} style={{ width: size, height: size, fontSize: size * 0.7 }}>
        {getGift(id).emoji}
      </span>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src} alt="" width={size} height={size} decoding="async" draggable={false}
      className={`inline-block flex-none object-contain ${className}`}
      style={{ width: size, height: size }}
      onError={() => { markThumbMissing(id); setFailed(true); }}
    />
  );
}
