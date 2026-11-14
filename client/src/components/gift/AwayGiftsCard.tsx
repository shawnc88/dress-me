/**
 * AwayGiftsCard — the first thing a creator sees in the morning: the money
 * that landed on her profile, reels and DMs while the room was dark.
 *
 * GET /api/threads/away → totals + the gift rows + the 14-day hold date.
 * POST /api/threads/away/seen on dismiss (the server also uses it as the
 * `since` watermark for the next batch).
 *
 * Money green is the ONLY green on this card, and the dollars here are what
 * the creator receives (210 Threads = $1, no fee at gift time).
 */
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Clock, X } from 'lucide-react';
import { creatorUsd } from '@/lib/money';
import { GiftGlyph, Portrait, Threads } from './primitives';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

interface AwayItem {
  id: string;
  sender: { id: string; username: string; displayName: string; avatarUrl: string | null };
  giftType: string;
  threads: number;
  quantity?: number;
  cents?: number;
  surface?: string;
  context?: string;
  createdAt: string;
}
interface AwayData {
  since?: string;
  totalThreads: number;
  totalCents?: number;
  giftCount: number;
  fanCount: number;
  heldThreads?: number;
  nextClearAt?: string | null;
  items: AwayItem[];
}

function usd(cents?: number, threads?: number): string {
  if (typeof cents === 'number' && Number.isFinite(cents)) return `$${(cents / 100).toFixed(2)}`;
  return creatorUsd(threads || 0);
}

function shortDate(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function sinceLabel(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.toLocaleDateString(undefined, { weekday: 'short' })} ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
}

export default function AwayGiftsCard() {
  const [data, setData] = useState<AwayData | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    const token = localStorage.getItem('token');
    if (!token) return;
    let cancelled = false;
    fetch(`${API_URL}/api/threads/away`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: AwayData | null) => { if (!cancelled && d && typeof d.giftCount === 'number') setData(d); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const dismiss = useCallback(() => {
    setDismissed(true);
    const token = localStorage.getItem('token');
    if (!token) return;
    fetch(`${API_URL}/api/threads/away/seen`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    }).catch(() => {});
  }, []);

  if (!data || dismissed || !data.giftCount) return null;

  const rows = expanded ? data.items : data.items.slice(0, 3);
  const moreFans = Math.max(0, (data.fanCount || 0) - new Set(rows.map((r) => r.sender?.id)).size);

  return (
    <section
      aria-label="Gifts received while you were off stage"
      className="relative overflow-hidden rounded-4xl border border-accent-green/25 bg-accent-green/[0.05] px-4 pt-4 pb-4 shadow-glow-green"
    >
      <div className="pointer-events-none absolute inset-x-6 top-0 h-px bg-gradient-to-r from-transparent via-accent-green/60 to-transparent" aria-hidden />

      <div className="flex items-start justify-between gap-3">
        <p className="text-[11px] font-semibold uppercase tracking-[0.28em] text-accent-green/80">
          While you were off stage
        </p>
        <div className="flex items-center gap-1.5">
          {data.nextClearAt && (
            <span className="flex items-center gap-1 rounded-full border border-white/[0.10] bg-white/[0.05] px-2 py-1 text-[11px] font-semibold text-tertiary">
              <Clock className="h-3 w-3" /> clears {shortDate(data.nextClearAt)}
            </span>
          )}
          <button onClick={dismiss} aria-label="Dismiss" className="flex h-11 w-11 items-center justify-center -mr-2 -mt-2 rounded-full text-tertiary hover:text-white">
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="mt-1.5 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <p className="font-display text-[34px] font-extrabold leading-none tracking-tight text-accent-green">
          +{usd(data.totalCents, data.totalThreads)}
        </p>
        <p className="text-[13px] font-semibold text-secondary">
          {data.giftCount} {data.giftCount === 1 ? 'gift' : 'gifts'} &middot; {data.fanCount} {data.fanCount === 1 ? 'fan' : 'fans'}
        </p>
      </div>

      <p className="mt-1.5 text-[11px] text-tertiary">
        <span className="font-bold text-gold-400"><Threads value={data.totalThreads || 0} glyph={10} /></span>
        {data.since ? ` threads since ${sinceLabel(data.since)}` : ' threads'} &middot; profile, reels, DMs
      </p>

      <ul className="mt-3 space-y-1.5">
        {rows.map((it) => (
          <li key={it.id} className="flex items-center gap-2.5 rounded-2xl border border-white/[0.06] bg-white/[0.03] px-3 py-2.5">
            <Portrait src={it.sender?.avatarUrl} size={32} accent="#F5C044" alt="" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-semibold text-white">{it.sender?.displayName || `@${it.sender?.username || 'a fan'}`}</p>
              <p className="flex items-center gap-1.5 text-[11px] text-tertiary">
                <GiftGlyph id={it.giftType} className="h-3 w-3" />
                <span className="capitalize">{it.giftType}</span>
                {!!it.quantity && it.quantity > 1 && <span>&times;{it.quantity}</span>}
                <span className="rounded bg-white/[0.07] px-1.5 py-[1px] text-[11px] font-semibold uppercase tracking-[0.1em] text-secondary">
                  {it.context || (it.surface || '').toUpperCase() || 'OFF STAGE'}
                </span>
              </p>
            </div>
            <div className="shrink-0 text-right">
              <p className="text-[13px] font-extrabold tabular-nums text-accent-green">+{usd(it.cents, it.threads)}</p>
              <p className="text-[11px] font-semibold text-gold-400"><Threads value={it.threads} glyph={9} /></p>
            </div>
          </li>
        ))}
      </ul>

      <div className="mt-2.5 flex items-center justify-between text-[11px]">
        {!expanded && data.items.length > rows.length ? (
          <button onClick={() => setExpanded(true)} className="min-h-[44px] font-semibold text-tertiary hover:text-white">
            {moreFans > 0 ? `+ ${moreFans} more ${moreFans === 1 ? 'fan' : 'fans'}` : 'More'} &middot;{' '}
            <span className="font-bold text-white">see all {data.giftCount}</span>
          </button>
        ) : (
          <span />
        )}
        <Link href="/dashboard/earnings" className="min-h-[44px] flex items-center font-semibold text-accent-green">
          Earnings &rarr;
        </Link>
      </div>
    </section>
  );
}
