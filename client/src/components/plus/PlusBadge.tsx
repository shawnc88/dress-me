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
}: {
  size?: 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
  title?: string;
  /** No longer used: the badge is flat. Kept so existing callers still type-check. */
  glow?: boolean;
}) {
  const px = PX[size] ?? PX.sm;

  return (
    <svg
      viewBox="0 0 24 24"
      width={px}
      height={px}
      role="img"
      aria-label={title}
      className={`inline-block shrink-0 align-[-0.15em] ${className}`}
    >
      <title>{title}</title>
      <rect width="24" height="24" rx="7" fill="#F5C044" />
      <path d="M12 6.4v11.2M6.4 12h11.2" stroke="#2A1804" strokeWidth="3.4" strokeLinecap="round" />
    </svg>
  );
}

/** Named export for callers that prefer it; same component. */
export { PlusBadge };
