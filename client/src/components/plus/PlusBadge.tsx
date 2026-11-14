/**
 * PlusBadge — the ONLY solid gold tile with dark ink in the app.
 *
 * Form, not hue, is what keeps four statuses legible at 14px: Supporter, VIP
 * and Inner Circle are tinted glass pills with colored text that sit AFTER the
 * name; Plus is a filled tile that sits BEFORE it. Gold and amber are
 * neighbours on the wheel and still never get confused, because Plus is the
 * only filled badge in the room and the only prefix.
 *
 * Standing rule: no other badge may ever be a solid fill.
 *
 * Signature is fixed — other lanes render `<PlusBadge size="sm" />` (chat
 * prefix, 14px) and `<PlusBadge size="md" />` (beside a display name, 18px).
 */
import React from 'react';

const PX: Record<string, number> = { sm: 14, md: 18, lg: 24, xl: 34 };

export default function PlusBadge({
  size = 'sm',
  className = '',
  title = 'Plus member',
  glow,
}: {
  size?: 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
  title?: string;
  /** Defaults to off at chat size — a glow per message is noise at 14px. */
  glow?: boolean;
}) {
  const px = PX[size] ?? PX.sm;
  const showGlow = glow ?? size !== 'sm';

  return (
    <svg
      viewBox="0 0 24 24"
      width={px}
      height={px}
      role="img"
      aria-label={title}
      className={`inline-block shrink-0 align-[-0.15em] ${className}`}
      style={showGlow ? { filter: 'drop-shadow(0 0 5px rgba(245,192,68,0.45))' } : undefined}
    >
      <title>{title}</title>
      <defs>
        {/* Unique per size so two badges on one screen can't share a stale def */}
        <linearGradient id={`plus-tile-${size}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#FFD98E" />
          <stop offset="0.55" stopColor="#F5C044" />
          <stop offset="1" stopColor="#EE9E28" />
        </linearGradient>
      </defs>
      <rect width="24" height="24" rx="7" fill={`url(#plus-tile-${size})`} />
      <path d="M12 6.4v11.2M6.4 12h11.2" stroke="#2A1804" strokeWidth="3.4" strokeLinecap="round" />
    </svg>
  );
}

/** Named export for callers that prefer it; same component. */
export { PlusBadge };
