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
 * receipt verification isn't live yet the page says it isn't for sale and shows no
 * button (lib/giftIap.ts explains why that's a flag and not a probe).
 *
 * Fail closed: `GET /api/plus/gift/recipients` is the capability probe. A 404
 * means this server doesn't sell gifted memberships yet, and the page says so
 * in one quiet line instead of shelving an error over a dead form.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { authHeaders } from '@/utils/api';
import { Layout } from '@/components/layout/Layout';
import { EmptyLine } from '@/components/ui/EmptyLine';
import { Face } from '@/components/ui/Face';
import { SwitchRow } from '@/components/settings/SwitchRow';
import { Check, Copy, Search, X } from 'lucide-react';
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
  if (name === 'VIP') return name;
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
      fetch(`${API_URL}/api/users/profile/${encodeURIComponent(forUser)}`, { headers: authHeaders() })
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
          setDone('Apple is still checking the purchase. Your code shows up here when they approve it.');
        }
      } catch (err) {
        setError((err as Error)?.message || "That didn't go through. You weren't charged.");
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
      else if (code === 'PLUS_SALES_DISABLED') setError("Gifting is paused right now. You weren't charged.");
      else if (res.status === 503) setError("Checkout isn't working right now. You weren't charged.");
      else setError(msg || "That didn't go through. You weren't charged.");
    } catch {
      setError("Can't connect. Nothing was sent.");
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
    const text = `A month of Be With Me Plus is yours. Open it with ${grant.claimCode}`;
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
      setError("Copying didn't work. Write the code down.");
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
      setError("Copying didn't work. Write the code down.");
    }
  }, [grant]);

  /* ── render ────────────────────────────────────────────────────────────── */

  const shownRecipients = results ?? suggested;
  // iOS never reaches this row — it gets the single fixed month instead.
  const durations: Months[] = MONTHS;
  const iosOff = onIos && iap.kind !== 'ready';
  // A creator membership has nothing to show or send until one is picked.
  const picked = tab === 'plus' || !!(seatTier && quote);

  return (
    <Layout title="Gift a membership">
      <Head><title>Gift a membership - Be With Me</title></Head>

      <div className="mx-auto max-w-[630px] px-4 pt-1">
        {capability === 'checking' ? (
          <div role="status" aria-label="Loading" className="space-y-4 pt-2">
            <div className="h-11 rounded-full bg-ink-900" />
            <div className="h-12 rounded-[14px] bg-ink-900" />
            <div className="h-24 rounded-[14px] bg-ink-900" />
          </div>
        ) : capability === 'off' ? (
          /* Fail closed: one quiet line, no dead form underneath it. */
          <EmptyLine title="Memberships can't be gifted right now." detail="You can still send a gift from anyone's profile." action={{ label: 'Your Plus', href: '/settings/plus' }} />
        ) : (
          <>
            {/* Sponsoring a seat needs a creator and a recipient, which an Apple
                consumable can't carry, so on iOS the tab doesn't exist rather
                than failing at the till. */}
            {!onIos && (
              <div role="tablist" aria-label="What to gift" className="flex gap-1 rounded-full bg-ink-900 p-1">
                {(['plus', 'seat'] as Tab[]).map((t) => (
                  <button
                    key={t}
                    type="button"
                    role="tab"
                    aria-selected={tab === t}
                    onClick={() => { setTab(t); haptic('light'); }}
                    className={`min-h-[44px] flex-1 rounded-full text-body font-semibold ${tab === t ? 'bg-ink-700 text-primary' : 'text-secondary'}`}
                  >
                    {t === 'plus' ? 'Plus' : 'A creator membership'}
                  </button>
                ))}
              </div>
            )}

            {/* ─── To ─── On iOS the grant comes back unaddressed (Apple tells the
                server nothing about a recipient), so there is no one to pick. */}
            {!onIos && (
              <section className="mt-6">
                <label htmlFor="gift-to" className="t-h2 mb-2 block">Who is it for?</label>
                {recipient ? (
                  <div className="flex min-h-[64px] items-center gap-3">
                    <Face hueKey={recipient.username} name={recipient.displayName || recipient.username || '?'} src={recipient.avatarUrl} size={44} />
                    <span className="min-w-0 flex-1">
                      <span className="t-name block truncate">{recipient.displayName || recipient.username}</span>
                      {recipient.username && <span className="block truncate text-body text-secondary">@{recipient.username}</span>}
                    </span>
                    <button type="button" onClick={() => { setRecipient(null); haptic('light'); }} className="top-action" aria-label={`Remove ${recipient.displayName || recipient.username || 'them'}`}>
                      <X className="h-5 w-5" strokeWidth={1.9} />
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="relative">
                      <Search aria-hidden className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-tertiary" strokeWidth={1.9} />
                      <input
                        id="gift-to"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder="Name or username"
                        autoComplete="off"
                        autoCapitalize="none"
                        autoCorrect="off"
                        aria-busy={searching || undefined}
                        className="input-field !pl-[46px]"
                      />
                    </div>
                    {shownRecipients.length > 0 && (
                      <div className="scrollbar-hide -mx-4 mt-3 flex gap-2 overflow-x-auto px-4">
                        {shownRecipients.map((r) => (
                          <button
                            key={r.userId}
                            type="button"
                            onClick={() => { setRecipient(r); setQuery(''); setResults(null); haptic('light'); }}
                            className="flex w-[68px] shrink-0 flex-col items-center gap-1.5 transition-opacity duration-[90ms] active:opacity-60"
                          >
                            <Face hueKey={r.username} name={r.displayName || r.username || '?'} src={r.avatarUrl} size={52} />
                            <span className="w-full truncate text-center text-label text-primary">{firstName(r.displayName || r.username) || 'Friend'}</span>
                          </button>
                        ))}
                      </div>
                    )}
                    {query.trim() && results !== null && results.length === 0 && !searching && (
                      <p role="status" className="mt-3 text-body text-secondary">Nobody by that name. Try their username.</p>
                    )}
                    {tab === 'plus' && <p className="mt-3 text-body text-secondary">Or leave it empty and get a link to give them yourself.</p>}
                  </>
                )}
              </section>
            )}

            {/* ─── Which membership ─── */}
            {tab === 'seat' && (
              !creatorId ? (
                <EmptyLine className="mt-2" title="Pick a creator first" detail='Open their profile and tap "Sponsor a seat for someone else".' action={{ label: 'Find a creator', href: '/search' }} />
              ) : tiers.length > 0 ? (
                <section className="mt-7">
                  <h2 className="t-h2 mb-1">Which membership?</h2>
                  {creatorName && <p className="mb-1 text-body text-secondary">{creatorName}</p>}
                  <div role="radiogroup" aria-label="Which membership">
                    {tiers.map((t) => (
                      <Choice key={t.id} on={tierName === t.name} title={tierLabel(t.name)} value={`${usd(t.priceCents)} a month`} onPick={() => { setTierName(t.name); haptic('light'); }} />
                    ))}
                  </div>
                </section>
              ) : null
            )}

            {/* ─── How long ─── */}
            {onIos ? (
              <section className="mt-3">
                <h2 className="t-h2">One month of Plus</h2>
                {iap.kind === 'ready' && <p className="mt-1 text-chat tabular-nums text-primary">{iap.displayPrice}</p>}
                <p className="mt-1 text-body text-secondary">
                  {iosOff ? "It can't be bought in the app right now." : 'You get a code to give them. It costs them nothing to open.'}
                </p>
              </section>
            ) : picked && (
              <section className="mt-7">
                <h2 className="t-h2 mb-1">How long?</h2>
                <div role="radiogroup" aria-label="How long">
                  {durations.map((m) => {
                    const cents = priceFor(m);
                    const saved = savingFor(m);
                    return (
                      <Choice
                        key={m}
                        on={months === m}
                        title={`${m} month${m === 1 ? '' : 's'}`}
                        detail={m === 1 ? undefined : `${usd(Math.round(cents / m))} a month${saved ? `, ${saved}% less` : ''}`}
                        value={usd(cents)}
                        onPick={() => { setMonths(m); haptic('light'); }}
                      />
                    );
                  })}
                </div>
              </section>
            )}

            {/* ─── The card ─── what actually lands. Hidden on iOS, where the
                grant has no one to land on. The note rides a Plus gift only: a
                sponsored seat has no message field on the server. */}
            {!onIos && picked && (
              <section className="mt-7">
                <h2 className="t-h2 mb-3">The card they get</h2>
                <div className="rounded-[20px] bg-ink-900 p-4">
                  <p className="text-body text-secondary">For {toName}</p>
                  <p className="t-h1 mt-1">{MONTH_WORD[months]} of {productLabel}</p>
                  {tab === 'plus' ? (
                    <>
                      <label htmlFor="gift-message" className="mb-2 mt-4 block text-label text-secondary">Add a note</label>
                      <textarea
                        id="gift-message"
                        value={message}
                        onChange={(e) => setMessage(e.target.value.slice(0, MESSAGE_LIMIT))}
                        rows={2}
                        className="input-field resize-none !bg-ink-950"
                      />
                      <p className="mt-1 text-right text-[13px] tabular-nums text-secondary">{message.length}/{MESSAGE_LIMIT}</p>
                    </>
                  ) : (
                    <p className="mt-2 text-chat text-secondary">Entry to {creatorName ? `${creatorName}'s` : 'their'} members-only rooms.</p>
                  )}
                  <p className="mt-2 flex items-center gap-2 text-body text-secondary">
                    <Face name={fromName} src={hideName ? null : me?.avatarUrl ?? null} size={28} /> From {fromName}
                  </p>
                </div>
                <div className="mt-2"><SwitchRow title="Hide my name" on={hideName} onChange={(v) => { setHideName(v); haptic('light'); }} /></div>
              </section>
            )}

            {done && (
              <div role="status" className="mt-4">
                <p className="text-chat text-primary">{done}</p>
                <Link href="/messages" className="inline-flex min-h-[44px] items-center text-body font-semibold text-secondary">Open messages</Link>
              </div>
            )}

            {/* ─── iOS: the code to give ─── */}
            {grant && (
              <section className="mt-6 rounded-[20px] bg-ink-900 p-4" aria-label="Your code">
                <h2 className="t-h2">Give them this code</h2>
                <b className="mt-3 block select-all break-all font-mono text-[26px] font-bold leading-8 text-primary">{grant.claimCode}</b>
                <p className="mt-2 text-body text-secondary">
                  Whoever opens it first gets the month{grant.expiresAt ? `. It works until ${longDate(grant.expiresAt)}` : ''}.
                </p>
                <div className="mt-4 flex gap-2">
                  <button type="button" onClick={shareCode} className="q-btn q-btn-gold flex-1 !min-h-[48px]">Share the code</button>
                  <button type="button" onClick={copyCode} aria-label={copied ? 'Copied' : 'Copy the code'} className="q-btn q-btn-quiet !min-h-[48px] w-[52px] !p-0">
                    {copied ? <Check className="h-5 w-5" /> : <Copy className="h-5 w-5" strokeWidth={1.9} />}
                  </button>
                </div>
              </section>
            )}

            {error && <p role="alert" className="mt-4 text-body text-live">{error}</p>}

            {/* ─── Send ─── gone once an iPhone purchase produced a code */}
            {!grant && !iosOff && picked && (
              <>
                <button type="button" onClick={send} disabled={!canSend} aria-busy={working || undefined} className="q-btn q-btn-gold q-btn-lg mt-5 w-full">
                  {working ? 'Opening' : `Send, ${onIos && iap.kind === 'ready' ? iap.displayPrice : usd(priceCents)}`}
                </button>
                <p className="mt-3 text-[13px] leading-[18px] text-secondary">
                  {onIos ? 'You get a code to give them.' : recipient ? `${firstName(recipient.displayName || recipient.username) || 'They'} gets it in messages.` : tab === 'plus' ? 'You get a link to give them.' : 'Pick who it is for first.'}{' '}
                  If nobody opens it in 90 days, you get your money back.
                </p>
              </>
            )}
          </>
        )}
      </div>
    </Layout>
  );
}

function Choice({ on, title, detail, value, onPick }: { on: boolean; title: string; detail?: string; value: string; onPick: () => void }) {
  return (
    <button type="button" role="radio" aria-checked={on} onClick={onPick} className="flex min-h-[64px] w-full items-center gap-3 border-t border-hairline py-2.5 text-left first:border-t-0">
      <span aria-hidden className={`flex h-6 w-6 flex-none items-center justify-center rounded-full ${on ? 'bg-gold-400 text-on-gold' : 'shadow-[inset_0_0_0_1.5px_var(--text-tertiary)]'}`}>
        {on && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="t-name block">{title}</span>
        {detail && <span className="block text-body text-secondary">{detail}</span>}
      </span>
      <span className="flex-none text-chat tabular-nums text-primary">{value}</span>
    </button>
  );
}
