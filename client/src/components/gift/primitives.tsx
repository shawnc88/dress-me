/**
 * Gifting primitives — shared by the off-stage sheet, the gift wall and the
 * creator's away card.
 *
 * Two house rules live here so no surface can break them:
 *   1. NEVER a letter avatar in public. A missing portrait renders as a
 *      silhouette in the creator's accent (see the brand-kit ban on
 *      letter-avatar fallbacks in public lists).
 *   2. Threads are a currency: a glyph plus a number, never a bare integer.
 */
import React from 'react';
import { Crown, Diamond, Flame, Flower2, Heart, PartyPopper, Sparkles, Star, Gift as GiftIcon } from 'lucide-react';

/**
 * Where a sheet that opens from inside another sheet (or the Stage) should be
 * drawn: outside every transformed parent, but inside the app's own wrapper,
 * which carries the fonts. `document.body` itself does not.
 */
export function pageRoot(): HTMLElement {
  return document.querySelector<HTMLElement>('#__next > div') ?? document.body;
}

/** The Threads token — a thread spool seen end-on. Gold by default. */
export function ThreadGlyph({ size = 11, className = '' }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 12 12" width={size} height={size} aria-hidden="true" className={className} style={{ display: 'inline-block', verticalAlign: '-0.1em' }}>
      <circle cx="6" cy="6" r="4.3" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="6" cy="6" r="1.5" fill="currentColor" />
    </svg>
  );
}

/** "◦ 8,740" — the one way Threads are written in UI. */
export function Threads({ value, className = '', glyph = 11 }: { value: number; className?: string; glyph?: number }) {
  return (
    <span className={`inline-flex items-center gap-1 tabular-nums ${className}`}>
      <ThreadGlyph size={glyph} />
      {value.toLocaleString()}
    </span>
  );
}

const GIFT_ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  heart: Heart,
  rose: Flower2,
  outfit: Star,
  spotlight: Flame,
  fireworks: PartyPopper,
  crown: Crown,
  diamond: Diamond,
  halo: Sparkles,
};

/** Gift artwork stand-in — a lucide glyph per catalog id, tinted by the gift. */
export function GiftGlyph({ id, className = 'w-7 h-7' }: { id: string; className?: string }) {
  const Icon = GIFT_ICONS[id] || GiftIcon;
  return <Icon className={className} />;
}

/** #RRGGBB → rgba(). Written out rather than `color-mix` so the tint also
 *  lands on the older WKWebViews the iOS shell still runs on. */
function tint(hex: string, alpha: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return `rgba(245,192,68,${alpha})`;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

/**
 * A fan or creator portrait. `accent` tints the silhouette fallback so an
 * avatarless supporter still belongs to this creator's room.
 */
export function Portrait({
  src,
  size = 32,
  accent = '#F5C044',
  alt = '',
  ring = false,
  className = '',
}: {
  src?: string | null;
  size?: number;
  accent?: string;
  alt?: string;
  ring?: boolean;
  className?: string;
}) {
  return (
    <span
      className={`inline-block rounded-full overflow-hidden shrink-0 align-middle ${className}`}
      style={{
        width: size,
        height: size,
        background: tint(accent, 0.14),
        boxShadow: ring ? `0 0 0 1.5px ${accent}` : `inset 0 0 0 1px rgba(255,255,255,0.10)`,
      }}
    >
      {src ? (
        <img src={src} alt={alt} loading="lazy" decoding="async" className="w-full h-full object-cover" />
      ) : (
        <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
          <circle cx="12" cy="9" r="3.6" fill={accent} opacity="0.55" />
          <path d="M4.6 21c0-4 3.3-6.4 7.4-6.4S19.4 17 19.4 21Z" fill={accent} opacity="0.4" />
        </svg>
      )}
    </span>
  );
}
