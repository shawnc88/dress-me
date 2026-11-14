/**
 * /gift/plus — Gift a membership.
 *
 * The screen is a card you're writing, not a checkout. The composer's live
 * preview IS the thing that lands in the recipient's DMs, so the eyebrow, the
 * display-face title, the message and the from-line are the same object on both
 * sides of the gift; everything else on the page (segments, portraits, duration)
 * is quiet chrome around it.
 *
 * Two tabs: Be With Me Plus (the platform membership) and Sponsor a seat (one
 * creator's tier, priced from that creator's own tiers).
 *
 * Deep-linkable: /gift/plus?to=<username>&creator=<creatorProfileId>&for=<creatorUsername>&tab=seat
 *
 * iOS (Guideline 3.1.1 / 3.1.3): the only purchasable forms are consumables, so
 * the duration row collapses to a single month and the StoreKit sheet is the
 * payment. There is never a web link, never a greyed-out 3/12 card pointing at
 * a browser, and never a price we can't actually charge — if the product or the
 * receipt verification isn't live yet the CTA says "Coming soon" and does
 * nothing (lib/giftIap.ts explains why that's a flag and not a probe).
 *
 * Fail closed: `GET /api/plus/gift/recipients` is the capability probe. A 404
 * means this server doesn't sell gifted memberships yet, and the page says so
 * in one quiet line instead of shelving an error over a dead form.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { motion, useReducedMotion } from 'framer-motion';
import { Check, ChevronLeft, Copy, Gift as GiftIcon, Loader2, Search, Share2, X } from 'lucide-react';
import { Portrait } from '@/components/gift/primitives';
import { HaloGlyph } from '@/components/plus/PlusGlyphs';
import { track } from '@/lib/analytics';
import {
  giftIapState,
  isGiftIapPlatform,
  purchasePlusGiftConsumable,
  type GiftIapState,
  type PlusGiftGrant,
} from '@/lib/giftIap';
import { haptic } from '@/utils/native';
import { useAuthStore } from '@/store/authStore';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

type Tab = 'plus' | 'seat';
type Months = 1 | 3 | 12;

const MONTHS: Months[] = [1, 3, 12];
/** Plus is a fixed ladder (spec §2.4 / Decision 4), mirrored server-side. */
const PLUS_CENTS: Record<Months, number> = { 1: 799, 3: 2199, 12: 7999 };
const MESSAGE_LIMIT = 140;

const MONTH_WORD: Record<Months, string> = { 1: 'One month', 3: 'Three months', 12: 'Twelve months' };

interface Recipient {
  userId: string;
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  /** 'dm' | 'following' | 'follower' | 'search' — orders the portrait row. */
  source?: string | null;
}

interface Tier {
  id: string;
  name: string;
  priceCents: number;
}

/** GET /api/memberships/gift/quote — the seat ladder, priced by the server. */
interface SeatQuote {
  tierName: string;
  tierLabel: string;
  monthlyPriceCents: number;
  options: Array<{ months: number; priceCents: number; discountPercent: number }>;
}

function usd(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function longDate(iso?: string | null): string {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  return new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function firstName(name?: string | null): string {
  return (name || '').trim().split(/\s+/)[0] || '';
}

/** SUPPORTER → Supporter · INNER_CIRCLE → Inner Circle */
function tierLabel(name: string): string {
  return name
    .toLowerCase()
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

const SOURCE_RANK: Record<string, number> = { dm: 0, message: 0, following: 1, follow: 1, follower: 2 };

function rankRecipients(rows: Recipient[]): Recipient[] {
  return [...rows].sort(
    (a, b) => (SOURCE_RANK[String(a.source || '')] ?? 3) - (SOURCE_RANK[String(b.source || '')] ?? 3),
  );
}

function normalizeRecipients(body: unknown): Recipient[] {
  const rows = Array.isArray(body)
    ? body
    : Array.isArray((body as { recipients?: unknown })?.recipients)
      ? (body as { recipients: unknown[] }).recipients
      : Array.isArray((body as { users?: unknown })?.users)
        ? (body as { users: unknown[] }).users
        : [];
  return rankRecipients(
    (rows as Record<string, unknown>[])
      .filter((r) => r && (r.userId || r.id))
      .map((r) => ({
        userId: String(r.userId ?? r.id),
        username: (r.username as string) ?? null,
        displayName: (r.displayName as string) ?? null,
        avatarUrl: (r.avatarUrl as string) ?? null,
        source: (r.source as string) ?? null,
      })),
  );
}

export default function GiftMembershipPage() {
  const router = useRouter();
  const reduce = useReducedMotion();
  const me = useAuthStore((s) => s.user);

  const [tab, setTab] = useState<Tab>('plus');
  const [months, setMonths] = useState<Months>(3);
  const [capability, setCapability] = useState<'checking' | 'live' | 'off'>('checking');

  const [recipient, setRecipient] = useState<Recipient | null>(null);
  const [suggested, setSuggested] = useState<Recipient[]>([]);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Recipient[] | null>(null);
  const [searching, setSearching] = useState(false);

  const [message, setMessage] = useState('');
  const [hideName, setHideName] = useState(false);

  const [creatorId, setCreatorId] = useState<string | null>(null);
  const [creatorName, setCreatorName] = useState('');
  const [tiers, setTiers] = useState<Tier[]>([]);
  const [tierName, setTierName] = useState<string | null>(null);

  const [quote, setQuote] = useState<SeatQuote | null>(null);

  const [iap, setIap] = useState<GiftIapState>({ kind: 'web' });
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState<string | null>(null);
  /** iOS only: the code the buyer now has to hand over. */
  const [grant, setGrant] = useState<PlusGiftGrant | null>(null);
  const [copied, setCopied] = useState(false);

  const onIos = isGiftIapPlatform();
  const deepLinkRef = useRef(false);

  /* ── capability probe ──────────────────────────────────────────────────── */

  useEffect(() => {
    const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
    if (!token) { router.replace('/auth/login'); return; }
    let alive = true;
    fetch(`${API_URL}/api/plus/gift/recipients?q=`, { headers: { Authorization: `Bearer ${token}` } })
      .then(async (res) => {
        if (!alive) return;
        if (res.status === 401) { router.replace('/auth/login'); return; }
        if (res.status === 404 || res.status === 501) { setCapability('off'); return; }
        setCapability('live');
        if (res.ok) setSuggested(normalizeRecipients(await res.json().catch(() => null)).slice(0, 12));
      })
      .catch(() => { if (alive) setCapability('live'); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ── the iOS product gate ──────────────────────────────────────────────── */

  useEffect(() => {
    let alive = true;
    giftIapState()
      .then((s) => { if (alive) setIap(s); })
      .catch(() => { if (alive) setIap(onIos ? { kind: 'soon' } : { kind: 'web' }); });
    return () => { alive = false; };
  }, [onIos]);

  // One month of Plus is the only thing Apple can sell here: a seat needs a
  // creator and a recipient, and a consumable carries neither (501 web-only).
  useEffect(() => {
    if (!onIos) return;
    if (months !== 1) setMonths(1);
    if (tab !== 'plus') setTab('plus');
  }, [onIos, months, tab]);

  /* ── deep link ─────────────────────────────────────────────────────────── */

  useEffect(() => {
    if (!router.isReady || deepLinkRef.current) return;
    deepLinkRef.current = true;
    const q = router.query;
    const wantTab = String(q.tab || '') === 'seat' ? 'seat' : 'plus';
    setTab(wantTab);
    const creator = q.creator ? String(q.creator) : '';
    if (creator) setCreatorId(creator);
    const forUser = q.for ? String(q.for) : '';
    const to = q.to ? String(q.to) : '';

    // The creator's name for the card, from the one public profile endpoint.
    if (forUser) {
      fetch(`${API_URL}/api/users/profile/${encodeURIComponent(forUser)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (!d?.user) return;
          setCreatorName(d.user.displayName || d.user.username || '');
          if (!creator && d.user.creatorProfile?.id) setCreatorId(d.user.creatorProfile.id);
        })
        .catch(() => {});
    }

    if (to) {
      const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
      fetch(`${API_URL}/api/users/profile/${encodeURIComponent(to)}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (!d?.user?.id) return;
          setRecipient({
            userId: d.user.id,
            username: d.user.username ?? null,
            displayName: d.user.displayName ?? null,
            avatarUrl: d.user.avatarUrl ?? null,
            source: 'link',
          });
        })
        .catch(() => {});
    }
  }, [router.isReady, router.query]);

  /* ── the creator's own tiers ───────────────────────────────────────────── */

  useEffect(() => {
    if (tab !== 'seat' || !creatorId) return;
    let alive = true;
    fetch(`${API_URL}/api/creator-tiers/${encodeURIComponent(creatorId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!alive || !Array.isArray(d?.tiers)) return;
        const rows: Tier[] = d.tiers
          .filter((t: Record<string, unknown>) => t?.id && typeof t.priceCents === 'number')
          .map((t: Record<string, unknown>) => ({
            id: String(t.id),
            name: String(t.name),
            priceCents: Number(t.priceCents),
          }));
        setTiers(rows);
        setTierName((current) =>
          current && rows.some((r) => r.name === current) ? current : rows[0]?.name ?? null,
        );
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [tab, creatorId]);

  /* ── the seat ladder, priced by the server ─────────────────────────────── */

  // The 1 / 3 / 12 prices and their discounts come from
  // GET /api/memberships/gift/quote so the composer can never quote a number
  // the checkout won't charge.
  useEffect(() => {
    if (tab !== 'seat' || !creatorId || !tierName) { setQuote(null); return; }
    let alive = true;
    const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
    fetch(
      `${API_URL}/api/memberships/gift/quote?creatorId=${encodeURIComponent(creatorId)}&tierName=${encodeURIComponent(tierName)}`,
      { headers: token ? { Authorization: `Bearer ${token}` } : undefined },
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!alive) return;
        setQuote(d && Array.isArray(d.options) ? (d as SeatQuote) : null);
      })
      .catch(() => { if (alive) setQuote(null); });
    return () => { alive = false; };
  }, [tab, creatorId, tierName]);

  /* ── recipient search ──────────────────────────────────────────────────── */

  useEffect(() => {
    const term = query.trim();
    if (capability !== 'live') return;
    if (!term) { setResults(null); setSearching(false); return; }
    const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
    if (!token) return;
    setSearching(true);
    const t = setTimeout(() => {
      fetch(`${API_URL}/api/plus/gift/recipients?q=${encodeURIComponent(term)}`, {
        headers: { Authorization: `Bearer ${token}` },
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => setResults(normalizeRecipients(d).slice(0, 12)))
        .catch(() => setResults([]))
        .finally(() => setSearching(false));
    }, 260);
    return () => clearTimeout(t);
  }, [query, capability]);

  /* ── money ─────────────────────────────────────────────────────────────── */

  const seatTier = useMemo(() => tiers.find((t) => t.name === tierName) || null, [tiers, tierName]);

  const priceCents = useMemo(() => {
    if (tab === 'plus') return PLUS_CENTS[months];
    return quote?.options.find((o) => o.months === months)?.priceCents ?? 0;
  }, [tab, months, quote]);

  const priceFor = useCallback(
    (m: Months) => {
      if (tab === 'plus') return PLUS_CENTS[m];
      return quote?.options.find((o) => o.months === m)?.priceCents ?? 0;
    },
    [tab, quote],
  );

  /** Whole percent saved against paying month by month — the server's number
   *  for a seat, derived from the fixed ladder for Plus. */
  const savingFor = useCallback(
    (m: Months) => {
      if (m === 1) return 0;
      if (tab === 'seat') {
        return quote?.options.find((o) => o.months === m)?.discountPercent ?? 0;
      }
      const unit = PLUS_CENTS[1];
      return unit ? Math.round((1 - PLUS_CENTS[m] / (unit * m)) * 100) : 0;
    },
    [tab, quote],
  );

  const productLabel =
    tab === 'plus' ? 'Plus' : quote?.tierLabel || (seatTier ? tierLabel(seatTier.name) : 'a seat');
  const toName = firstName(recipient?.displayName || recipient?.username) || 'them';
  const fromName = hideName ? 'Someone' : me?.displayName || me?.username || 'You';

  /* ── send ──────────────────────────────────────────────────────────────── */

  const canSend = useMemo(() => {
    if (working || capability !== 'live' || grant) return false;
    if (onIos) return tab === 'plus' && iap.kind === 'ready';
    if (tab === 'seat' && (!creatorId || !seatTier || !recipient || !quote)) return false;
    return priceCents > 0;
  }, [working, capability, grant, tab, creatorId, seatTier, recipient, quote, onIos, iap.kind, priceCents]);

  const send = useCallback(async () => {
    if (!canSend) return;
    setError('');
    setWorking(true);

    // ─── iOS: one consumable, then the code to hand over ───
    // Apple can't address a recipient, so the grant comes back unaddressed and
    // the buyer shares the code themselves. Never a web link (3.1.1 / 3.1.3).
    if (onIos) {
      try {
        const result = await purchasePlusGiftConsumable();
        if (result.status === 'success' && result.grant) {
          haptic('success');
          track('membership_gift_sent', { kind: 'plus', months: 1, provider: 'APPLE_IAP' });
          setGrant(result.grant);
        } else if (result.status === 'pending') {
          setDone('Apple is still processing that — your code appears as soon as they approve it.');
        }
      } catch (err) {
        setError((err as Error)?.message || 'That didn’t go through — nothing was charged.');
      }
      setWorking(false);
      return;
    }

    // ─── Web / Android: Stripe Checkout ───
    try {
      const token = localStorage.getItem('token');
      const path = tab === 'plus' ? '/api/plus/gift' : '/api/memberships/gift';
      const body =
        tab === 'plus'
          ? {
              ...(recipient ? { recipientUserId: recipient.userId } : {}),
              months,
              ...(message.trim() ? { message: message.trim().slice(0, MESSAGE_LIMIT) } : {}),
              hideGranter: hideName,
            }
          : {
              recipientUserId: recipient?.userId,
              creatorId,
              tierName: seatTier?.name,
              months,
              ...(message.trim() ? { message: message.trim().slice(0, MESSAGE_LIMIT) } : {}),
              hideGranter: hideName,
            };

      const res = await fetch(`${API_URL}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });

      if (res.status === 404 || res.status === 501) { setCapability('off'); setWorking(false); return; }

      const payload = await res.json().catch(() => null as Record<string, unknown> | null);
      if (res.ok && typeof payload?.url === 'string') {
        track('membership_gift_sent', { kind: tab, months, provider: 'STRIPE' });
        window.location.href = payload.url as string;
        return;
      }

      const code = String(
        (payload as { code?: string })?.code ||
          (payload as { error?: { code?: string } })?.error?.code ||
          '',
      );
      const msg = String(
        (payload as { error?: { message?: string } })?.error?.message ||
          (payload as { message?: string })?.message ||
          '',
      );
      if (code === 'SELF_GIFT') setError("You can't gift a membership to yourself.");
      else if (code === 'CREATOR_NOT_READY') setError("This creator isn't set up for memberships yet.");
      else if (code === 'PLUS_SALES_DISABLED') setError('Gifting is paused right now — nothing was charged.');
      else if (res.status === 503) setError('Checkout is unavailable right now — nothing was charged.');
      else setError(msg || 'That didn’t go through — nothing was charged.');
    } catch {
      setError('No connection — nothing was sent.');
    }
    setWorking(false);
  }, [canSend, onIos, tab, recipient, creatorId, seatTier, months, message, hideName]);

  /* ── the code, handed over ─────────────────────────────────────────────── */

  const claimUrl = useCallback(
    (code: string) =>
      typeof window !== 'undefined' ? `${window.location.origin}/claim/${code}` : `/claim/${code}`,
    [],
  );

  const shareCode = useCallback(async () => {
    if (!grant) return;
    const url = claimUrl(grant.claimCode);
    const text = `A month of Be With Me Plus is yours — open it with ${grant.claimCode}`;
    try {
      const nav = navigator as Navigator & { share?: (data: ShareData) => Promise<void> };
      if (nav.share) {
        await nav.share({ title: 'A month of Plus', text, url });
        track('membership_gift_shared', { method: 'share_sheet' });
        return;
      }
    } catch {
      // A cancelled share sheet is not an error — fall through to the clipboard.
    }
    try {
      await navigator.clipboard.writeText(`${text}\n${url}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 2200);
      track('membership_gift_shared', { method: 'clipboard' });
    } catch {
      setError('Copying didn’t work — the code is on screen, write it down.');
    }
  }, [grant, claimUrl]);

  const copyCode = useCallback(async () => {
    if (!grant) return;
    try {
      await navigator.clipboard.writeText(grant.claimCode);
      haptic('light');
      setCopied(true);
      setTimeout(() => setCopied(false), 2200);
    } catch {
      setError('Copying didn’t work — the code is on screen, write it down.');
    }
  }, [grant]);

  /* ── render ────────────────────────────────────────────────────────────── */

  const shownRecipients = results ?? suggested;
  // iOS never reaches this row — it gets the single fixed month instead.
  const durations: Months[] = MONTHS;

  return (
    <>
      <Head><title>Gift a membership · Be With Me</title></Head>

      <div className="min-h-screen bg-base surface-cinema pb-24">
        {/* Header — the page is a form, so the chrome stays out of the way */}
        <div
          className="relative px-4"
          style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 10px)' }}
        >
          <div className="mx-auto flex max-w-[630px] items-center gap-2">
            <button
              onClick={() => (window.history.length > 1 ? router.back() : router.push('/profile'))}
              aria-label="Back"
              className="flex h-11 w-11 min-h-[44px] items-center justify-center rounded-full bg-white/[0.06] text-white"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
            <h1 className="text-[17px] font-extrabold tracking-[-0.01em] text-white">Gift a membership</h1>
          </div>
        </div>

        <div className="mx-auto max-w-[630px] px-4">
          {capability === 'checking' ? (
            <div className="mt-6 h-[420px] animate-pulse rounded-[24px] bg-white/[0.03]" aria-hidden />
          ) : capability === 'off' ? (
            /* Fail closed: one quiet line, no dead form underneath it. */
            <div className="mt-8 rounded-[24px] border border-hairline bg-white/[0.03] px-5 py-7 text-center">
              <span className="mx-auto block w-fit text-gold-300"><HaloGlyph size={30} /></span>
              <p className="mt-3 text-[15px] font-bold text-white">Gifting a membership isn&apos;t open yet.</p>
              <p className="mx-auto mt-1.5 max-w-[34ch] text-[13px] leading-relaxed text-tertiary">
                You can still join Plus yourself, and send Threads to anyone on their profile.
              </p>
              <Link
                href="/settings/plus"
                className="mt-4 inline-flex min-h-[44px] items-center text-[13px] font-bold text-gold-300"
              >
                Your Plus
              </Link>
            </div>
          ) : (
            <>
              {/* ─── Segments ─── Sponsoring a seat needs a creator and a
                  recipient, which an Apple consumable can't carry, so on iOS
                  the tab doesn't exist rather than failing at the till. */}
              {!onIos && (
                <div
                  role="tablist"
                  aria-label="What to gift"
                  className="mt-3 flex h-10 gap-0.5 rounded-full bg-white/[0.05] p-[3px] shadow-[inset_0_0_0_1px_var(--border-hairline)]"
                >
                  {(['plus', 'seat'] as Tab[]).map((t) => (
                    <button
                      key={t}
                      role="tab"
                      aria-selected={tab === t}
                      onClick={() => { setTab(t); haptic('light'); }}
                      className={`flex flex-1 items-center justify-center gap-1.5 rounded-full text-[13px] font-bold transition-colors ${
                        tab === t ? 'text-[#2A1804]' : 'text-tertiary'
                      }`}
                      style={
                        tab === t
                          ? { background: 'linear-gradient(120deg,#FFD98E,#F5C044 48%,#EE9E28)' }
                          : undefined
                      }
                    >
                      {t === 'plus' && <HaloGlyph size={14} glow={false} />}
                      {t === 'plus' ? 'Be With Me Plus' : 'Sponsor a seat'}
                    </button>
                  ))}
                </div>
              )}

              {/* ─── TO ─── On iOS the grant comes back unaddressed (Apple
                  tells the server nothing about a recipient), so there is no
                  recipient to pick — the code does the addressing. */}
              {!onIos && (
                <>
                <Label>To</Label>
                <div className="flex min-h-[46px] items-center gap-2 rounded-2xl border border-white/10 bg-white/[0.04] px-3">
                  <Search className="h-4 w-4 shrink-0 text-tertiary" aria-hidden />
                  <label htmlFor="gift-to" className="sr-only">Search by name or username</label>
                  <input
                    id="gift-to"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Name or @username"
                    autoComplete="off"
                    className="min-w-0 flex-1 bg-transparent py-3 text-[14px] text-white placeholder-white/30 focus:outline-none"
                  />
                  {searching && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-tertiary" aria-hidden />}
                  {recipient && (
                    <button
                      onClick={() => { setRecipient(null); haptic('light'); }}
                      className="flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-gold-400/50 bg-gold-400/[0.12] pl-1 pr-2.5 text-[13px] font-bold text-gold-200"
                      aria-label={`Remove ${recipient.displayName || recipient.username || 'recipient'}`}
                    >
                      <Portrait src={recipient.avatarUrl} size={24} accent="#F5C044" />
                      {firstName(recipient.displayName || recipient.username) || 'Them'}
                      <X className="h-3 w-3" aria-hidden />
                    </button>
                  )}
                </div>

                {shownRecipients.length > 0 && (
                  <div className="mt-2 flex gap-2.5 overflow-x-auto pb-1 scrollbar-hide">
                    {shownRecipients.map((r) => {
                      const on = recipient?.userId === r.userId;
                      return (
                        <button
                          key={r.userId}
                          onClick={() => { setRecipient(r); setQuery(''); setResults(null); haptic('light'); }}
                          aria-pressed={on}
                          className="flex w-[58px] shrink-0 flex-col items-center gap-1 text-[11px] font-semibold"
                        >
                          <Portrait
                            src={r.avatarUrl}
                            size={44}
                            accent="#F5C044"
                            alt=""
                            className={on ? 'shadow-[0_0_0_2px_#07060E,0_0_0_4px_#F5C044]' : ''}
                          />
                          <span className={`w-full truncate text-center ${on ? 'text-white' : 'text-tertiary'}`}>
                            {firstName(r.displayName || r.username) || 'Friend'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {query.trim() && results !== null && results.length === 0 && !searching && (
                  <p className="mt-2 text-[12px] text-tertiary">
                    Nobody by that name. Try their @username.
                  </p>
                )}

                {tab === 'plus' && !recipient && (
                  <p className="mt-2 text-[12px] leading-relaxed text-tertiary">
                    No one picked? Send it as a claim link and hand it over yourself.
                  </p>
                )}
                </>
              )}

              {/* ─── Which seat ─── */}
              {tab === 'seat' && (
                !creatorId ? (
                  <div className="mt-3 rounded-2xl border border-hairline bg-white/[0.03] px-4 py-4">
                    <p className="text-[13px] font-bold text-white">Pick a creator first</p>
                    <p className="mt-1 text-[12px] leading-relaxed text-tertiary">
                      Open their profile and tap <b className="font-semibold text-secondary">Sponsor a seat</b> — the
                      seat is priced from their own tiers.
                    </p>
                    <Link href="/search" className="mt-2 inline-flex min-h-[44px] items-center text-[13px] font-bold text-gold-300">
                      Find a creator
                    </Link>
                  </div>
                ) : tiers.length > 0 ? (
                  <>
                    <Label>Which seat{creatorName ? ` · ${creatorName}` : ''}</Label>
                    <div className="flex gap-2">
                      {tiers.map((t) => {
                          const on = tierName === t.name;
                          return (
                            <button
                              key={t.id}
                              onClick={() => { setTierName(t.name); haptic('light'); }}
                              aria-pressed={on}
                              className={`flex min-h-[44px] flex-1 flex-col items-center justify-center rounded-2xl border px-2 py-2 transition-colors ${
                                on ? 'border-gold-400/70 bg-gold-400/[0.12]' : 'border-hairline bg-white/[0.04]'
                              }`}
                            >
                              <b className={`text-[13px] font-bold ${on ? 'text-white' : 'text-secondary'}`}>
                                {tierLabel(t.name)}
                              </b>
                              <span className="text-[12px] font-semibold tabular-nums text-gold-300">
                                {usd(t.priceCents)}/mo
                              </span>
                            </button>
                          );
                        })}
                    </div>
                  </>
                ) : null
              )}

              {/* ─── HOW LONG ─── */}
              {onIos ? (
                <>
                  <Label>How long</Label>
                  <div
                    className="flex min-h-[60px] items-center justify-between rounded-2xl bg-gold-400/[0.14] px-4"
                    style={{ boxShadow: 'inset 0 0 0 1.5px rgba(245,192,68,0.75)' }}
                  >
                    <b className="text-[15px] font-extrabold text-white">1 month of Plus</b>
                    <span className="text-[15px] font-bold tabular-nums text-gold-300">
                      {iap.kind === 'ready' ? iap.displayPrice : usd(PLUS_CENTS[1])}
                    </span>
                  </div>
                  <p className="mt-2 text-[11px] leading-relaxed text-tertiary">
                    One month at a time in the app. The gift is free to unwrap, and refunds go to you.
                  </p>
                </>
              ) : (tab === 'plus' || (seatTier && quote)) && (
                <>
                  <Label>How long</Label>
                  <div className="flex gap-2">
                    {durations.map((m) => {
                      const on = months === m;
                      const cents = priceFor(m);
                      const saved = savingFor(m);
                      return (
                        <button
                          key={m}
                          onClick={() => { setMonths(m); haptic('light'); }}
                          aria-pressed={on}
                          aria-label={`${m} month${m === 1 ? '' : 's'}, ${usd(cents)}`}
                          className={`relative min-h-[72px] flex-1 rounded-2xl px-2 pb-2 pt-3.5 text-center transition-colors ${
                            on ? 'bg-gold-400/[0.14]' : 'bg-white/[0.045]'
                          }`}
                          style={
                            on
                              ? {
                                  boxShadow:
                                    'inset 0 0 0 1.5px rgba(245,192,68,0.75), 0 0 26px rgba(245,192,68,0.22)',
                                }
                              : { boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.06)' }
                          }
                        >
                          {m === 3 && (
                            <span className="absolute -top-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-brand-500 px-2 text-[11px] font-extrabold leading-[18px] text-white">
                              Most gifted
                            </span>
                          )}
                          {m === 12 && (
                            <span className="absolute -top-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-ink-900 px-2 text-[11px] font-extrabold leading-[18px] text-accent-green shadow-[inset_0_0_0_1px_rgba(61,224,122,0.45)]">
                              Save {saved || 17}%
                            </span>
                          )}
                          <b className="block text-[15px] font-extrabold leading-none text-white">
                            {m} month{m === 1 ? '' : 's'}
                          </b>
                          <span className="mt-1.5 block text-[14px] font-bold tabular-nums text-gold-300">
                            {usd(cents)}
                          </span>
                          <small className="mt-0.5 block text-[11px] text-tertiary">
                            {m === 1
                              ? ' '
                              : `${saved ? `Save ${saved}% · ` : ''}${usd(Math.round(cents / m))} / mo`}
                          </small>
                        </button>
                      );
                    })}
                  </div>
                  {onIos && (
                    <p className="mt-2 text-[11px] leading-relaxed text-tertiary">
                      One month at a time on iPhone. The gift is free to unwrap, and refunds go to you.
                    </p>
                  )}
                </>
              )}

              {/* ─── THE CARD ─── the signature: this is what actually lands.
                  Hidden on iOS, where the grant has no recipient to land on.
                  The 140-character note rides a Plus grant only — a sponsored
                  seat has no message field on the server, so rather than
                  swallow what someone typed, the seat card is preview-only. */}
              {!onIos && (
                <>
              <Label preview>The card</Label>
              <div
                className="relative overflow-hidden rounded-[20px] border border-transparent px-4 pb-3 pt-3.5"
                style={{
                  background:
                    'linear-gradient(#0D0B18,#0D0B18) padding-box,' +
                    'linear-gradient(120deg,rgba(245,192,68,0.75),rgba(255,255,255,0.08) 40%,rgba(124,92,255,0.55)) border-box',
                }}
              >
                <div
                  className="pointer-events-none absolute inset-0"
                  style={{ background: 'radial-gradient(80% 60% at 100% 0%,rgba(245,192,68,0.14),transparent 60%)' }}
                  aria-hidden
                />
                <div className="relative">
                  <span className="text-[11px] font-semibold uppercase tracking-[0.22em] text-gold-400">
                    For {toName}
                  </span>
                  <h2 className="mt-1.5 font-display text-[24px] italic leading-none tracking-[-0.01em] text-white">
                    {MONTH_WORD[months]} of {productLabel}
                  </h2>
                  {tab === 'plus' ? (
                    <>
                      <label htmlFor="gift-message" className="sr-only">A message on the card</label>
                      <textarea
                        id="gift-message"
                        value={message}
                        onChange={(e) => setMessage(e.target.value.slice(0, MESSAGE_LIMIT))}
                        rows={3}
                        placeholder="Write something they'll read twice…"
                        className="mt-2 w-full resize-none bg-transparent pr-12 text-[14px] leading-[1.45] text-secondary placeholder-white/25 focus:outline-none"
                      />
                    </>
                  ) : (
                    <p className="mt-2 text-[14px] leading-[1.45] text-secondary">
                      A seat in {creatorName || 'their'} members-only rooms, on you.
                    </p>
                  )}
                  <div className="mt-1 flex items-center gap-2 text-[12px] font-semibold text-tertiary">
                    <Portrait src={hideName ? null : me?.avatarUrl ?? null} size={24} accent="#F5C044" />
                    from <b className="font-bold text-white">{fromName}</b>
                  </div>
                  {tab === 'plus' && (
                    <span className="absolute bottom-0 right-0 text-[11px] font-semibold tabular-nums text-tertiary">
                      {message.length}/{MESSAGE_LIMIT}
                    </span>
                  )}
                </div>
              </div>

              <div className="flex min-h-[44px] items-center justify-between">
                <span className="text-[13px] font-semibold text-secondary">Hide my name on the card</span>
                <button
                  role="switch"
                  aria-checked={hideName}
                  aria-label="Hide my name on the card"
                  onClick={() => { setHideName((v) => !v); haptic('light'); }}
                  className="relative h-[26px] w-[42px] shrink-0 rounded-full transition-colors"
                  style={{ background: hideName ? '#F5C044' : 'rgba(255,255,255,0.12)' }}
                >
                  <span
                    className="absolute top-[3px] h-5 w-5 rounded-full transition-all"
                    style={{ left: hideName ? 19 : 3, background: hideName ? '#2A1804' : '#fff' }}
                  />
                </button>
              </div>
                </>
              )}

              {error && (
                <p role="status" className="mt-1 rounded-xl bg-white/[0.06] px-3 py-2 text-center text-[12px] font-semibold text-primary">
                  {error}
                </p>
              )}
              {done && (
                <div className="mt-1 rounded-2xl border border-accent-green/30 bg-accent-green/[0.08] px-3.5 py-3 text-center">
                  <p className="text-[13px] font-bold text-white">{done}</p>
                  <Link href="/messages" className="mt-1 inline-flex min-h-[44px] items-center text-[12px] font-bold text-gold-300">
                    Open messages
                  </Link>
                </div>
              )}

              {/* ─── iOS: the code to hand over ─── */}
              {grant && (
                <div
                  className="mt-3 overflow-hidden rounded-[20px] border border-transparent px-4 py-4 text-center"
                  style={{
                    background:
                      'linear-gradient(#0D0B18,#0D0B18) padding-box,' +
                      'linear-gradient(120deg,rgba(245,192,68,0.75),rgba(255,255,255,0.08) 40%,rgba(124,92,255,0.55)) border-box',
                  }}
                >
                  <span className="text-[11px] font-semibold uppercase tracking-[0.22em] text-gold-400">
                    One month of Plus
                  </span>
                  <p className="mt-1.5 font-display text-[22px] italic leading-none text-white">
                    Hand this over
                  </p>
                  <b className="mt-3 block select-all font-mono text-[26px] font-extrabold tracking-[0.18em] text-gold-300">
                    {grant.claimCode}
                  </b>
                  <p className="mx-auto mt-2 max-w-[34ch] text-[12px] leading-relaxed text-tertiary">
                    Whoever opens it first gets the month
                    {grant.expiresAt ? `, and it keeps until ${longDate(grant.expiresAt)}` : ''}.
                  </p>
                  <div className="mt-3 flex gap-2">
                    <button
                      onClick={shareCode}
                      className="glimmer btn-couture no-select flex flex-1 min-h-[48px] items-center justify-center gap-2 overflow-hidden text-[14px]"
                    >
                      <Share2 className="h-4 w-4" aria-hidden />
                      Share the code
                    </button>
                    <button
                      onClick={copyCode}
                      aria-label="Copy the claim code"
                      className="btn-couture-ghost no-select flex min-h-[48px] w-[52px] items-center justify-center"
                    >
                      {copied ? <Check className="h-4 w-4 text-accent-green" /> : <Copy className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
              )}

              {/* ─── CTA ─── hidden once an iOS purchase produced a code */}
              {!grant && (
              <motion.button
                whileTap={reduce || !canSend ? undefined : { scale: 0.97 }}
                onClick={send}
                disabled={!canSend}
                className="glimmer btn-couture no-select mt-3 flex w-full min-h-[52px] items-center justify-center gap-2 overflow-hidden text-[15px] disabled:opacity-50"
              >
                {working ? (
                  <Loader2 className="h-5 w-5 animate-spin" />
                ) : onIos && iap.kind !== 'ready' ? (
                  'Coming soon'
                ) : (
                  <>
                    <GiftIcon className="h-[18px] w-[18px]" aria-hidden />
                    Send {months} month{months === 1 ? '' : 's'} of {productLabel}
                    <span className="font-bold opacity-75">
                      · {onIos && iap.kind === 'ready' ? iap.displayPrice : usd(priceCents)}
                    </span>
                  </>
                )}
              </motion.button>
              )}

              {!grant && (
              <p className="mt-2 text-center text-[11px] leading-[1.45] text-tertiary">
                {onIos && iap.kind !== 'ready'
                  ? 'Gifting a month of Plus is coming to iPhone soon.'
                  : onIos
                    ? 'You get a code to hand over. Unclaimed after 90 days → refunded to you.'
                    : recipient
                      ? `Lands in ${toName}'s DMs with a push. Unclaimed after 90 days → refunded to you.`
                      : 'You get a claim link to hand over. Unclaimed after 90 days → refunded to you.'}
              </p>
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}

function Label({ children, preview }: { children: React.ReactNode; preview?: boolean }) {
  return (
    <div className="mb-[7px] mt-3 flex items-baseline justify-between">
      <span className="text-[11px] font-semibold uppercase tracking-[0.22em] text-tertiary">{children}</span>
      {preview && <span className="text-[11px] font-bold text-gold-400">Preview</span>}
    </div>
  );
}
