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
import { ChevronRight, AlertTriangle } from 'lucide-react';
import { CURRENCY, currencyAmount } from '@/lib/currency';
import { shouldUseAppleIAP } from '@/utils/platform';
import { PrizeInspector } from '@/components/touch';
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
      </div>
    );
  }

  if (!plus) {
    // Nothing to sell: no sale flag, or iOS before the ASC product exists.
    if (!plusPurchasable) return null;
    return <PlusJoinCard data={data} className={className} />;
  }

  return <PlusMemberCard data={data} upcoming={upcoming} className={className} />;
}

/* ── Non-member ─────────────────────────────────────────────────────────── */

/** On iPhone the App Store sets the price, and the sheet shows it. */
function priceText(data: PlusMe): string {
  return shouldUseAppleIAP() ? '' : `$${((data.priceCents || 799) / 100).toFixed(2)} a month`;
}

function PlusJoinCard({ data, className = '' }: { data: PlusMe; className?: string }) {
  const price = priceText(data);
  return (
    <div className={`plus-metal-card px-4 pt-3.5 pb-4 ${className}`}>
      <div className="relative flex items-end justify-between gap-3">
        <PlusWordmark size={32} eyebrow={false} />
      </div>
      <p className="relative text-[13px] text-secondary leading-relaxed mt-1.5">
        {currencyAmount(data.dropThreads || 500)} a month, a gift only members can send, and a gold badge in every room.
      </p>
      <button
        onClick={() => openPlusPaywall('profile')}
        className="q-btn q-btn-quiet mt-3.5 w-full !min-h-[48px]"
      >
        {price ? `Join Plus, ${price}` : 'See Plus'}
      </button>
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
  const price = priceText(data);
  const pastDue = data.status === 'PAST_DUE';
  const canceling = data.cancelAtPeriodEnd;
  const endsOn = dayMonth(data.currentPeriodEnd);
  const [look, setLook] = useState(false);

  return (
    <div
      className={`plus-metal-card px-4 pt-3.5 pb-3 ${className}`}
    >
      {/* Wordmark + since line */}
      <div className="relative flex items-end justify-between gap-3">
        <button type="button" onClick={() => setLook(true)} aria-haspopup="dialog" aria-label="Look at your Plus badge" className="-m-2 block p-2 text-left active:opacity-60">
          <PlusWordmark size={38} eyebrow={false} />
        </button>
        <span className="text-[13px] font-semibold text-tertiary pb-1.5 text-right">
          {data.since ? `Since ${monthYear(data.since)}` : ''}
        </span>
      </div>

      {pastDue && (
        <div className="relative mt-3 flex items-start gap-2 rounded-2xl border border-hairline px-3 py-2.5">
          <AlertTriangle className="w-4 h-4 text-gold-400 mt-px shrink-0" />
          <p className="text-[13px] text-primary leading-relaxed flex-1">
            Your payment didn&apos;t go through. Update your card to keep Plus.
          </p>
          <Link href="/settings/plus" className="text-[13px] font-bold -my-3 flex min-h-[44px] shrink-0 items-center text-gold-400">
            Update card
          </Link>
        </div>
      )}

      {/* A gift that's nearly up — the one place we ask a gifted member to stay.
          Gold, not amber: this is the Plus CTA, not a warning. */}
      {giftRunningOut(data) && (
        <div className="relative mt-3 rounded-2xl border border-hairline px-3.5 py-3">
          <p className="text-[13px] font-bold text-white">Your gift ends soon</p>
          <p className="mt-0.5 text-[13px] leading-relaxed text-secondary">
            Your gifted Plus ends {daysUntil(data.currentPeriodEnd)}.{price ? ` It's ${price} after that, if you want to keep it.` : ''}
          </p>
          <button
            onClick={() => openPlusPaywall('manual')}
            className="q-btn q-btn-quiet mt-2.5 w-full"
          >
            Keep Plus
          </button>
        </div>
      )}

      {/* Drop meter */}
      <div className="relative mt-3.5">
        <div className="flex justify-between items-baseline text-[13px] text-tertiary mb-[7px]">
          <span>This month&apos;s {CURRENCY.many}</span>
          <span className="text-white font-extrabold text-[17px] tabular-nums tracking-[-0.01em]">
            {left.toLocaleString()}
            <i className="not-italic text-[13px] text-tertiary font-medium ml-1">left of {total}</i>
          </span>
        </div>
        <div
          className="h-1.5 rounded-full bg-white/[0.08] overflow-hidden"
          role="progressbar"
          aria-valuenow={left}
          aria-valuemin={0}
          aria-valuemax={total}
          aria-label={`${left} of ${total} ${CURRENCY.many} left this month`}
        >
          <i
            className="block h-full rounded-full"
            style={{
              width: `${pct}%`,
              background: '#F5C044',
            }}
          />
        </div>
      </div>

      {/* Next drop / ending */}
      <div className="relative flex items-center gap-2 mt-2.5 text-[13px] text-secondary">
        <CalendarGlyph size={16} />
        {canceling && endsOn ? (
          <>
            <span>
              Plus ends <b className="text-white font-bold">{endsOn}</b>
            </span>
            <Link href="/settings/plus" className="ml-auto text-[13px] -my-3 flex min-h-[44px] items-center font-bold text-gold-400">
              Rejoin
            </Link>
          </>
        ) : data.nextDropAt ? (
          <>
            <span>
              Next <b className="text-white font-bold">{dayMonth(data.nextDropAt)}</b>, {currencyAmount(total)}
            </span>
            <em className="ml-auto not-italic text-[13px] text-tertiary tabular-nums">{daysUntil(data.nextDropAt)}</em>
          </>
        ) : (
          <span>Your next {CURRENCY.many} arrive when Plus renews.</span>
        )}
      </div>

      {/* Double Impact, next */}
      {upcoming.length > 0 && (
        <div className="relative mt-3">
          <span className="block text-[13px] font-semibold text-tertiary">
            Double Impact · next up
          </span>
          <div className="flex gap-1.5 mt-[7px]">
            {upcoming.map((w) => (
              <Link
                key={w.creatorId}
                href={w.username ? `/profile/${w.username}` : '/'}
                className="flex-1 min-w-0 flex items-center gap-1.5 h-11 pl-1.5 pr-2.5 rounded-full border border-hairline text-[13px]"
              >
                <PortraitDot avatarUrl={w.avatarUrl} name={w.displayName || w.username || ''} size={24} />
                <b className="font-bold text-white truncate">{w.displayName || w.username}</b>
                <span className="text-tertiary truncate">{w.label}</span>
                <em
                  className="ml-auto not-italic font-extrabold text-[13px] flex-none text-gold-400"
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
      <div className="relative -mx-4 mt-2.5 flex gap-1.5 overflow-x-auto px-4 scrollbar-hide">
        <Chip on={data.haloSentThisMonth > 0} icon={<HaloGlyph size={14} glow={false} />}>
          {data.haloSentThisMonth > 0 ? `Halo sent ${data.haloSentThisMonth === 1 ? 'once' : `${data.haloSentThisMonth} times`}` : 'Halo ready to send'}
        </Chip>
        <Chip on={data.pinsLeftToday > 0} icon={<PinGlyph size={12} />}>
          {data.pinsLeftToday > 0 ? `${data.pinsLeftToday} pin left today` : 'Pin used today'}
        </Chip>
        {/* The only chip that goes somewhere — the shelf it counts. */}
        <Link href="/replays" className="-my-2 shrink-0 py-2" aria-label={`${data.replaysWatchedThisMonth} replays watched this month. Open replays`}>
          <Chip on={data.replaysWatchedThisMonth > 0} icon={<ReplayGlyph size={12} />}>
            {data.replaysWatchedThisMonth} {data.replaysWatchedThisMonth === 1 ? 'replay' : 'replays'} watched
          </Chip>
        </Link>
      </div>

      {/* Stats */}
      <div className="relative grid grid-cols-3 mt-3 pt-2.5 border-t border-hairline">
        <Stat value={data.stats.sentThisMonth.toLocaleString()} label="sent this month" />
        <Stat value={String(data.stats.creatorsBacked)} label="creators backed" />
        <Stat value={String(data.stats.level)} label="gift level" />
      </div>

      <Link
        href="/settings/plus"
        className="relative flex justify-between items-center mt-2 min-h-[44px] text-[13px] font-semibold text-primary"
      >
        <span>Manage membership</span>
        <ChevronRight className="w-4 h-4" />
      </Link>

      {/* Quiet, and last: the best upsell Plus has is a member handing it on. */}
      <Link
        href="/gift/plus"
        className="relative flex items-center mt-0.5 min-h-[44px] text-[13px] font-semibold text-secondary"
      >
        Gift Plus to a friend
      </Link>

      {look && <PlusInspector data={data} onClose={() => setLook(false)} />}
    </div>
  );
}

/** Your own Plus badge, to pick up and turn. */
export function PlusInspector({ data, onClose }: { data: PlusMe; onClose: () => void }) {
  const total = data.dropThreads || 500;
  const ending = data.cancelAtPeriodEnd && !!data.currentPeriodEnd;
  return (
    <PrizeInspector
      open
      onClose={onClose}
      item={{ kind: 'badge', badge: 'plus' }}
      facts={[
        ...(data.since ? [{ label: 'Member since', value: monthYear(data.since) }] : []),
        { label: 'Left this month', value: currencyAmount(Math.max(0, Math.min(data.dropRemaining, total))) },
        ...(ending ? [{ label: 'Ends', value: dayMonth(data.currentPeriodEnd) }]
          : data.nextDropAt ? [{ label: `Next ${currencyAmount(total)}`, value: dayMonth(data.nextDropAt) }] : []),
      ]}
    />
  );
}

function Chip({ on, icon, children }: { on?: boolean; icon: ReactNode; children: ReactNode }) {
  return (
    <span
      className={`inline-flex items-center gap-1 h-[28px] px-2.5 shrink-0 whitespace-nowrap rounded-full border text-[13px] font-semibold ${
        on ? 'border-hairline text-primary' : 'border-hairline text-secondary'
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
      <small className="block text-[13px] text-secondary mt-px">{label}</small>
    </div>
  );
}

export default PlusCard;
