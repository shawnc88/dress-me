/**
 * PlusCard — the membership hub, on your own profile under the Threads
 * balance (the money row's natural neighbour).
 *
 * Member variant reads as a metal membership card, and every line on it is a
 * reason to go spend: what's LEFT of this month's 500, when the next 500
 * lands, which Double Impact hours are coming up from creators you follow.
 * Retention lives here — a member who sees "180 left" and "Nova Thu 9pm ×2"
 * goes and uses it.
 *
 * Non-member variant is one line and one button, the lowest-pressure upsell in
 * the product. It hides itself when Plus isn't on sale, and on iOS until the
 * App Store product exists (no purchase path = no Guideline 3.1.1 problem).
 *
 * Deliberately absent: the "Your people this month" portrait row from the
 * mockup. It needs a "top creators you gifted this month" list and no endpoint
 * returns one (`GET /api/threads/history` gives the last 20 gifts with no
 * recipient identity), so rather than invent an endpoint or fake the data, the
 * stats row's "creators backed" carries that weight for now.
 */
import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { motion } from 'framer-motion';
import { ChevronRight, AlertTriangle } from 'lucide-react';
import { usePlus, openPlusPaywall, type PlusMe } from '@/lib/plus';
import { PlusWordmark, HaloGlyph, PinGlyph, ReplayGlyph, CalendarGlyph, PortraitDot } from '@/components/plus/PlusGlyphs';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

interface UpcomingWindow {
  creatorId: string;
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  startsAt: string;
  endsAt: string;
  label: string;
  active?: boolean;
}

function monthYear(iso: string | null): string {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}

function dayMonth(iso: string | null): string {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** A gifted Plus period inside its last 5 days — the day-25 moment. */
function giftRunningOut(data: PlusMe): boolean {
  if (data.source !== 'GIFT' || !data.currentPeriodEnd) return false;
  const ms = new Date(data.currentPeriodEnd).getTime() - Date.now();
  if (!Number.isFinite(ms)) return false;
  return ms > 0 && ms <= 5 * 86_400_000;
}

function daysUntil(iso: string | null): string {
  if (!iso) return '';
  const ms = new Date(iso).getTime() - Date.now();
  if (!Number.isFinite(ms)) return '';
  const days = Math.max(0, Math.round(ms / 86_400_000));
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  return `in ${days} days`;
}

export function PlusCard({ className = '' }: { className?: string }) {
  const { plus, loading, data, plusPurchasable } = usePlus();
  const [upcoming, setUpcoming] = useState<UpcomingWindow[]>([]);

  // Only members have Double Impact hours to look forward to, so this fetch
  // never fires for the non-member card.
  useEffect(() => {
    if (!plus) return;
    let alive = true;
    const token = localStorage.getItem('token');
    if (!token) return;
    fetch(`${API_URL}/api/plus/double-impact/upcoming`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : []))
      .then((rows) => { if (alive && Array.isArray(rows)) setUpcoming(rows.slice(0, 2)); })
      .catch(() => {});
    return () => { alive = false; };
  }, [plus]);

  // Skeleton at the member card's final height so the page doesn't jump under
  // the balance row while /api/plus/me resolves.
  if (loading) {
    return (
      <div className={`plus-metal-card h-[244px] ${className}`} aria-hidden>
        <div className="relative h-full w-full animate-pulse opacity-40" />
      </div>
    );
  }

  if (!plus) {
    // Nothing to sell: no sale flag, or iOS before the ASC product exists.
    if (!plusPurchasable) return null;
    return <PlusJoinCard className={className} />;
  }

  return <PlusMemberCard data={data} upcoming={upcoming} className={className} />;
}

/* ── Non-member ─────────────────────────────────────────────────────────── */

function PlusJoinCard({ className = '' }: { className?: string }) {
  return (
    <div className={`plus-metal-card px-4 pt-3.5 pb-4 ${className}`}>
      <div className="relative flex items-end justify-between gap-3">
        <PlusWordmark size={32} eyebrow={false} />
      </div>
      <p className="relative text-[13px] text-secondary leading-relaxed mt-1.5">
        500 Threads a month, the gift nobody else has, and a room that knows who you are.
      </p>
      <motion.button
        whileTap={{ scale: 0.97 }}
        onClick={() => openPlusPaywall('profile')}
        className="glimmer overflow-hidden btn-couture relative w-full min-h-[44px] mt-3.5 text-sm no-select"
      >
        Join Plus · $7.99/mo
      </motion.button>
    </div>
  );
}

/* ── Member ─────────────────────────────────────────────────────────────── */

function PlusMemberCard({
  data,
  upcoming,
  className = '',
}: {
  data: PlusMe;
  upcoming: UpcomingWindow[];
  className?: string;
}) {
  const total = data.dropThreads || 500;
  const left = Math.max(0, Math.min(data.dropRemaining, total));
  const pct = Math.round((left / total) * 100);
  const pastDue = data.status === 'PAST_DUE';
  const canceling = data.cancelAtPeriodEnd;
  const endsOn = dayMonth(data.currentPeriodEnd);

  return (
    <div
      className={`plus-metal-card px-4 pt-3.5 pb-3 ${className}`}
      /* Past-due wears the premium amber, never red — red is live-only, and a
         card that needs a new card isn't an emergency. */
      style={pastDue ? { boxShadow: '0 0 0 1px rgba(255,176,32,0.45)' } : undefined}
    >
      {/* Wordmark + since line */}
      <div className="relative flex items-end justify-between gap-3">
        <PlusWordmark size={38} eyebrow={false} />
        <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-tertiary pb-1.5 text-right">
          {data.since ? `Since ${monthYear(data.since)} · ` : ''}$7.99/mo
        </span>
      </div>

      {pastDue && (
        <div className="relative mt-3 flex items-start gap-2 rounded-2xl bg-accent-amber/[0.08] border border-accent-amber/25 px-3 py-2.5">
          <AlertTriangle className="w-4 h-4 text-accent-amber mt-px shrink-0" />
          <p className="text-[12px] text-white/85 leading-relaxed flex-1">
            Payment didn&apos;t go through — update your card to keep Plus.
          </p>
          <Link href="/settings/plus" className="text-[11px] font-bold text-accent-amber underline shrink-0 min-h-[20px]">
            Update card
          </Link>
        </div>
      )}

      {/* A gift that's nearly up — the one place we ask a gifted member to stay.
          Gold, not amber: this is the Plus CTA, not a warning. */}
      {giftRunningOut(data) && (
        <div className="relative mt-3 rounded-2xl border border-gold-400/35 bg-gold-400/[0.07] px-3.5 py-3">
          <p className="text-[13px] font-bold text-white">Keep your Halo</p>
          <p className="mt-0.5 text-[12px] leading-relaxed text-secondary">
            Your gifted Plus runs out {daysUntil(data.currentPeriodEnd)}. Carry on for $7.99/mo and nothing
            changes — same badge, same 500 a month.
          </p>
          <button
            onClick={() => openPlusPaywall('manual')}
            className="glimmer overflow-hidden btn-couture no-select w-full min-h-[44px] mt-2.5 text-[13px]"
          >
            Keep Plus · $7.99/mo
          </button>
        </div>
      )}

      {/* Drop meter */}
      <div className="relative mt-3.5">
        <div className="flex justify-between items-baseline text-[12px] text-tertiary mb-[7px]">
          <span>This month&apos;s drop</span>
          <span className="text-white font-extrabold text-[17px] tabular-nums tracking-[-0.01em]">
            {left.toLocaleString()}
            <i className="not-italic text-[12px] text-tertiary font-medium ml-1">of {total} left</i>
          </span>
        </div>
        <div
          className="h-1.5 rounded-full bg-white/[0.08] overflow-hidden"
          role="progressbar"
          aria-valuenow={left}
          aria-valuemin={0}
          aria-valuemax={total}
          aria-label={`${left} of ${total} Threads left from this month's drop`}
        >
          <i
            className="block h-full rounded-full"
            style={{
              width: `${pct}%`,
              background: 'linear-gradient(135deg, #FFD98E 0%, #F5C044 55%, #EE9E28 100%)',
              boxShadow: '0 0 10px rgba(245,192,68,0.6)',
            }}
          />
        </div>
      </div>

      {/* Next drop / ending */}
      <div className="relative flex items-center gap-2 mt-2.5 text-[12px] text-secondary">
        <CalendarGlyph size={16} />
        {canceling && endsOn ? (
          <>
            <span>
              Plus ends <b className="text-white font-bold">{endsOn}</b>
            </span>
            <Link href="/settings/plus" className="ml-auto text-[11px] font-bold text-gold-300 min-h-[20px]">
              Rejoin
            </Link>
          </>
        ) : data.nextDropAt ? (
          <>
            <span>
              Next drop <b className="text-white font-bold">{dayMonth(data.nextDropAt)}</b> · {total} Threads
            </span>
            <em className="ml-auto not-italic text-[11px] text-tertiary tabular-nums">{daysUntil(data.nextDropAt)}</em>
          </>
        ) : (
          <span>Your next drop lands with your next renewal.</span>
        )}
      </div>

      {/* Double Impact · next up */}
      {upcoming.length > 0 && (
        <div className="relative mt-3">
          <span className="block text-[11px] font-semibold uppercase tracking-[0.18em] text-tertiary">
            Double Impact · next up
          </span>
          <div className="flex gap-1.5 mt-[7px]">
            {upcoming.map((w) => (
              <Link
                key={w.creatorId}
                href={w.username ? `/profile/${w.username}` : '/'}
                className="flex-1 min-w-0 flex items-center gap-1.5 h-9 pl-1 pr-2 rounded-full bg-white/[0.04] border border-white/[0.08] text-[11px]"
              >
                <PortraitDot avatarUrl={w.avatarUrl} name={w.displayName || w.username || ''} size={24} />
                <b className="font-bold text-white truncate">{w.displayName || w.username}</b>
                <span className="text-tertiary truncate">{w.label}</span>
                <em
                  className="ml-auto not-italic font-extrabold text-[11px] px-1.5 h-4 leading-4 rounded plus-tile"
                  aria-label="counts double"
                >
                  ×2
                </em>
              </Link>
            ))}
          </div>
        </div>
      )}

      {/* Usage chips — what Plus has actually done for you this month */}
      <div className="relative flex gap-1.5 mt-2.5 overflow-x-auto scrollbar-hide">
        <Chip on={data.haloSentThisMonth > 0} icon={<HaloGlyph size={14} glow={false} />}>
          {data.haloSentThisMonth > 0 ? `Halo ×${data.haloSentThisMonth} sent` : 'Halo ready'}
        </Chip>
        <Chip on={data.pinsLeftToday > 0} icon={<PinGlyph size={12} />}>
          {data.pinsLeftToday > 0 ? `${data.pinsLeftToday} pin left today` : 'Pinned today'}
        </Chip>
        {/* The only chip that goes somewhere — the shelf it counts. */}
        <Link href="/replays" className="shrink-0" aria-label={`${data.replaysWatchedThisMonth} replays watched this month — open the shelf`}>
          <Chip on={data.replaysWatchedThisMonth > 0} icon={<ReplayGlyph size={12} />}>
            {data.replaysWatchedThisMonth} replays
          </Chip>
        </Link>
      </div>

      {/* Stats */}
      <div className="relative grid grid-cols-3 mt-3 pt-2.5 border-t border-white/[0.08]">
        <Stat value={data.stats.sentThisMonth.toLocaleString()} label="sent this month" />
        <Stat value={String(data.stats.creatorsBacked)} label="creators backed" />
        <Stat value={`Lv${data.stats.level}`} label="wealth level" />
      </div>

      <Link
        href="/settings/plus"
        className="relative flex justify-between items-center mt-2 min-h-[32px] text-[13px] font-semibold text-gold-300"
      >
        <span>Manage membership</span>
        <ChevronRight className="w-4 h-4" />
      </Link>

      {/* Quiet, and last: the best upsell Plus has is a member handing it on. */}
      <Link
        href="/gift/plus"
        className="relative flex items-center mt-0.5 min-h-[32px] text-[12px] font-medium text-tertiary"
      >
        Gift Plus to a friend
      </Link>
    </div>
  );
}

function Chip({ on, icon, children }: { on?: boolean; icon: ReactNode; children: ReactNode }) {
  return (
    <span
      className={`inline-flex items-center gap-1 h-[26px] px-2 shrink-0 whitespace-nowrap rounded-full bg-white/[0.05] border text-[11px] font-semibold ${
        on ? 'border-gold-400/35 text-gold-300' : 'border-white/[0.08] text-secondary'
      }`}
    >
      {icon}
      {children}
    </span>
  );
}

function Stat({ value, label }: { value: string; label: string }) {
  return (
    <div className="text-left">
      <b className="block text-[18px] font-extrabold tracking-[-0.02em] tabular-nums text-white">{value}</b>
      <small className="block text-[11px] text-tertiary mt-px">{label}</small>
    </div>
  );
}

export default PlusCard;
