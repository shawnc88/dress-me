/**
 * Plus primitives — the wordmark, the four perk glyphs, and the portrait tile.
 *
 * Why these are hand-drawn SVGs rather than lucide icons: Halo IS the
 * membership's signature object (a gold ring tilted −16°, highlight arc
 * top-left) and Double Impact is a literal "×2" in a rounded frame. Neither
 * exists in an icon set, and a generic star/bolt would make the four perks
 * read as stock. Pin and Replay are drawn to match their weight.
 *
 * Everything here is decorative-by-default (`aria-hidden`), because the label
 * beside each glyph already says what it is.
 */
import React from 'react';

/* ── The wordmark ───────────────────────────────────────────────────────────
   "BE WITH ME" eyebrow over "Plus" in the display face at width 75 / weight
   800. Title case, always — never all-caps, never "PLUS+". Never below 28px;
   under that the face loses its character and PlusBadge is the right mark. */

export function PlusWordmark({
  size = 84,
  eyebrow = true,
  className = '',
}: {
  /** Rendered px. 84 paywall · 50 manage title · 38 hub card. */
  size?: number;
  eyebrow?: boolean;
  className?: string;
}) {
  return (
    <div className={className}>
      {eyebrow && (
        <span className="block text-[11px] font-semibold uppercase tracking-[0.18em] text-tertiary">
          Be With Me
        </span>
      )}
      <span
        className="font-plus text-plus-gold block"
        style={{ fontSize: size, marginLeft: '-0.03em' }}
      >
        Plus
      </span>
    </div>
  );
}

/* ── Halo — the Plus gift's artwork ─────────────────────────────────────────
   Gold is allowed here as the one exception to "gift art uses the other
   hues": Halo is Plus's own object. */

export function HaloGlyph({ size = 28, className = '', glow = true }: { size?: number; className?: string; glow?: boolean }) {
  return (
    <svg
      viewBox="0 0 32 32"
      width={size}
      height={size}
      aria-hidden="true"
      className={`shrink-0 ${className}`}
      style={glow ? { filter: 'drop-shadow(0 0 8px rgba(245,192,68,0.55))' } : undefined}
    >
      <defs>
        <linearGradient id="plus-halo-g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#FFF3D6" />
          <stop offset="0.45" stopColor="#F5C044" />
          <stop offset="1" stopColor="#D99B21" />
        </linearGradient>
      </defs>
      <ellipse cx="16" cy="16" rx="12.5" ry="5.4" transform="rotate(-16 16 16)" fill="none" stroke="#F5C044" strokeOpacity="0.3" strokeWidth="7.5" />
      <ellipse cx="16" cy="16" rx="12.5" ry="5.4" transform="rotate(-16 16 16)" fill="none" stroke="url(#plus-halo-g)" strokeWidth="3.1" />
      <path d="M6.5 13.4c3.2-3 8.6-3.9 14.2-2.6" transform="rotate(-16 16 16)" stroke="#FFFBF0" strokeWidth="1.3" strokeLinecap="round" fill="none" opacity="0.95" />
    </svg>
  );
}

/** Double Impact — a ×2 in a rounded frame. */
export function ComboGlyph({ size = 26, className = '' }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" className={`shrink-0 ${className}`}>
      <rect x="2.5" y="4.5" width="19" height="15" rx="5" fill="none" stroke="#FFD98E" strokeWidth="1.7" />
      <text x="12" y="16" textAnchor="middle" fontFamily="Inter, system-ui, sans-serif" fontWeight="800" fontSize="9.5" fill="#FFD98E">
        ×2
      </text>
    </svg>
  );
}

/** Pin a message. */
export function PinGlyph({ size = 22, className = '' }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" className={`shrink-0 ${className}`}>
      <path
        d="M14.5 3.5l6 6-3 1-3.5 3.5.5 4.5-2 2-4.5-4.5L4.5 19.5l-1-1 3.5-3.5L2.5 10.5l2-2 4.5.5 3.5-3.5z"
        fill="none"
        stroke="#FFD98E"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** 14-day replays. */
export function ReplayGlyph({ size = 22, className = '' }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" className={`shrink-0 ${className}`}>
      <path d="M4 12a8 8 0 1 0 2.3-5.7" fill="none" stroke="#FFD98E" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M4 3.5v4.5h4.5" fill="none" stroke="#FFD98E" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M10.5 9.5v5l4.5-2.5z" fill="#FFD98E" />
    </svg>
  );
}

/** Next drop date. */
export function CalendarGlyph({ size = 16, className = '' }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" className={`shrink-0 ${className}`}>
      <rect x="3.5" y="5" width="17" height="15" rx="3" fill="none" stroke="#F5C044" strokeWidth="1.6" />
      <path d="M3.5 9.5h17M8 3v4M16 3v4" stroke="#F5C044" strokeWidth="1.6" strokeLinecap="round" />
      <rect x="12.5" y="12.5" width="4.5" height="4" rx="1" fill="#F5C044" />
    </svg>
  );
}

/* ── Portrait tile ──────────────────────────────────────────────────────────
   Creator tiles are PORTRAITS, never letter avatars. When there's no photo we
   draw a lit silhouette instead — the same figure the mockups use — so an
   empty shelf still reads like people rather than like missing data. */

export function PortraitSilhouette({
  avatarUrl,
  name,
  className = '',
  rounded = false,
}: {
  avatarUrl?: string | null;
  name?: string;
  className?: string;
  rounded?: boolean;
}) {
  if (avatarUrl) {
    return (
      <img
        src={avatarUrl}
        alt={name ? `${name}'s portrait` : ''}
        className={`absolute inset-0 w-full h-full object-cover ${rounded ? 'rounded-full' : ''} ${className}`}
      />
    );
  }
  return (
    <div
      aria-hidden="true"
      className={`absolute inset-0 overflow-hidden ${rounded ? 'rounded-full' : ''} ${className}`}
      style={{ background: 'linear-gradient(160deg, #241a3a 0%, #120e22 60%, #0b0814 100%)' }}
    >
      {/* key light */}
      <div
        className="absolute inset-0"
        style={{ background: 'radial-gradient(60% 45% at 68% 18%, rgba(255,217,142,0.22), transparent 70%)' }}
      />
      {/* head */}
      <div
        className="absolute left-1/2 -translate-x-1/2 rounded-full"
        style={{ top: '16%', width: '30%', aspectRatio: '1', background: '#0c0915', boxShadow: '-2px -1px 0 0 rgba(255,235,200,0.26)' }}
      />
      {/* shoulders */}
      <div
        className="absolute left-1/2 -translate-x-1/2"
        style={{ top: '50%', width: '84%', height: '70%', borderRadius: '50% 50% 0 0 / 62% 62% 0 0', background: '#0c0915', boxShadow: '-3px -2px 0 0 rgba(255,235,200,0.2)' }}
      />
    </div>
  );
}

/** The small round portrait used in pills and rows. */
export function PortraitDot({
  avatarUrl,
  name,
  size = 24,
  className = '',
  style,
}: {
  avatarUrl?: string | null;
  name?: string;
  size?: number;
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <span
      className={`relative inline-block shrink-0 overflow-hidden rounded-full ${className}`}
      style={{ width: size, height: size, ...style }}
    >
      <PortraitSilhouette avatarUrl={avatarUrl} name={name} rounded />
    </span>
  );
}
