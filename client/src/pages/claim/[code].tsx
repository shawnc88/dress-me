/**
 * /claim/[code] — the unwrap.
 *
 * This page is a ceremony, not a receipt. The seal is the signature: a wax disc
 * sitting on the card's top edge that glows, cracks along its hairline, and
 * lets the card lift. Then Plus is simply on — the claim is fired the moment
 * the preview says this gift is yours, before any tap, because the animation is
 * for feeling and not for consent (spec Part 3 §2.4).
 *
 * Reduced motion: no seal sequence at all. The same copy cross-fades in over
 * the same beat, so nobody waits longer for less.
 *
 * Contract: GET /api/plus/grants/:code → preview · POST /api/plus/claim/:code →
 * { plus, until }. Every shape is read defensively — the server lane may add
 * fields, and a line we don't have (the chat flair) is omitted rather than
 * invented.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BackButton } from '@/components/ui/BackButton';
import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { motion, useReducedMotion } from 'framer-motion';
import { Heart, Loader2, MessageCircle } from 'lucide-react';
import { Portrait } from '@/components/gift/primitives';
import { HaloGlyph } from '@/components/plus/PlusGlyphs';
import { invalidatePlus } from '@/lib/plus';
import { track } from '@/lib/analytics';
import { haptic } from '@/utils/native';
import { useAuthStore } from '@/store/authStore';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

/** Sealed → cracked. The card lifts on the same beat the seal gives way. */
const CRACK_AT_MS = 600;

type Phase = 'loading' | 'sealed' | 'open' | 'blocked';

interface Grant {
  status: string;
  months: number;
  kind: string;
  tierName?: string | null;
  creatorName?: string | null;
  granterName?: string | null;
  granterAvatarUrl?: string | null;
  granterUserId?: string | null;
  hideGranter?: boolean;
  message?: string | null;
  expiresAt?: string | null;
  until?: string | null;
  recipientUserId?: string | null;
  recipientName?: string | null;
  /** The server's own verdict on whether this gift is the viewer's. */
  forYou?: boolean;
  /** True when the months stacked onto Plus the viewer already had. */
  extended?: boolean;
}

function pickName(...values: unknown[]): string | null {
  for (const v of values) {
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return null;
}

/** Fold whatever the preview endpoint returns into one shape. */
function normalizeGrant(body: unknown): Grant | null {
  const b = body as Record<string, any> | null;
  const g = (b?.grant ?? b?.plusGrant ?? b) as Record<string, any> | null;
  if (!g || typeof g !== 'object') return null;

  const granter = g.granter ?? g.purchaser ?? g.from ?? null;
  const recipient = g.recipient ?? g.to ?? null;
  const creator = g.creator ?? null;

  const hideGranter = !!(g.hideGranter ?? g.hideName ?? false);

  return {
    status: String(g.status || 'PENDING').toUpperCase(),
    months: Number(g.months) || 1,
    kind: String(g.kind || 'PLUS').toUpperCase(),
    tierName: pickName(g.tierName, g.tier?.name),
    creatorName: pickName(creator?.displayName, creator?.username, g.creatorName),
    granterName: hideGranter
      ? null
      : pickName(granter?.displayName, granter?.username, g.granterName, g.purchaserName),
    granterAvatarUrl: hideGranter ? null : (granter?.avatarUrl ?? g.granterAvatarUrl ?? null),
    granterUserId: granter?.id ?? granter?.userId ?? g.granterId ?? g.purchaserId ?? null,
    hideGranter,
    message: pickName(g.message, g.note),
    expiresAt: g.expiresAt ?? null,
    until: g.until ?? g.endsAt ?? g.currentPeriodEnd ?? null,
    recipientUserId: recipient?.id ?? recipient?.userId ?? g.recipientUserId ?? g.recipientId ?? null,
    forYou: typeof g.forYou === 'boolean' ? g.forYou : undefined,
    recipientName: pickName(recipient?.displayName, recipient?.username, g.recipientName),
  };
}

function longDate(iso?: string | null): string {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  return new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function addMonths(months: number): string {
  const d = new Date();
  d.setMonth(d.getMonth() + (months || 1));
  return d.toISOString();
}

export default function ClaimGiftPage() {
  const router = useRouter();
  const reduce = useReducedMotion();
  const code = typeof router.query.code === 'string' ? router.query.code : '';
  const me = useAuthStore((s) => s.user);

  const [phase, setPhase] = useState<Phase>('loading');
  const [grant, setGrant] = useState<Grant | null>(null);
  const [until, setUntil] = useState<string | null>(null);
  const [blockedCopy, setBlockedCopy] = useState<{ title: string; body: string } | null>(null);
  const [needsLogin, setNeedsLogin] = useState(false);
  const [thanking, setThanking] = useState(false);
  const claimedRef = useRef(false);
  // The preview is read exactly once per code. Re-reading it after the claim
  // lands would answer CLAIMED and overwrite the ceremony with "already
  // unwrapped" — the one wrong thing this page could say.
  const previewedRef = useRef('');

  const granter = grant?.granterName || null;
  const granterFirst = granter ? granter.split(/\s+/)[0] : 'Someone';
  const myFirst = (grant?.recipientName || me?.displayName || me?.username || '').trim().split(/\s+/)[0];
  const product =
    grant?.kind === 'PLUS'
      ? 'Be With Me Plus'
      : grant?.tierName
        ? `${grant.tierName.toLowerCase().split('_').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')}${grant.creatorName ? ` · ${grant.creatorName}` : ''}`
        : 'A membership';

  /* ── the claim, fired without a tap ────────────────────────────────────── */

  const claim = useCallback(
    async (preview: Grant) => {
      if (claimedRef.current) return;
      claimedRef.current = true;
      const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
      if (!token) { setNeedsLogin(true); return; }
      try {
        const res = await fetch(`${API_URL}/api/plus/claim/${encodeURIComponent(code)}`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });
        const body = await res.json().catch(() => null as Record<string, any> | null);
        if (res.ok) {
          setUntil(body?.until ?? body?.currentPeriodEnd ?? preview.until ?? addMonths(preview.months));
          if (body?.extended) setGrant((g) => (g ? { ...g, extended: true } : g));
          invalidatePlus();
          track('membership_gift_claimed', { kind: preview.kind, months: preview.months });
          haptic('success');
          return;
        }
        const errCode = String(body?.code || body?.error?.code || '');
        if (res.status === 401) { setNeedsLogin(true); claimedRef.current = false; return; }
        if (errCode === 'ALREADY_CLAIMED') {
          // Someone (probably this person, on another device) already opened it.
          setUntil(body?.until ?? preview.until ?? null);
          return;
        }
        if (errCode === 'NOT_RECIPIENT' || errCode === 'NOT_YOUR_GIFT' || res.status === 403) {
          setPhase('blocked');
          setBlockedCopy({
            title: 'This gift is addressed to someone else.',
            body: 'Ask whoever sent it to point it at your account.',
          });
          return;
        }
        if (errCode === 'EXPIRED' || errCode === 'GRANT_EXPIRED' || res.status === 410) {
          setPhase('blocked');
          setBlockedCopy({
            title: preview.expiresAt
              ? `This gift expired on ${longDate(preview.expiresAt)} — the sender was refunded.`
              : 'This gift expired — the sender was refunded.',
            body: 'Nothing was lost. They can send another any time.',
          });
          return;
        }
        // The months may still have landed server-side; say nothing that
        // contradicts /api/plus/me, which the hub reads next.
        setUntil(preview.until ?? null);
      } catch {
        setUntil(preview.until ?? null);
      }
    },
    [code],
  );

  /* ── preview ───────────────────────────────────────────────────────────── */

  useEffect(() => {
    if (!router.isReady || !code) return;
    if (previewedRef.current === code) return;
    previewedRef.current = code;
    let alive = true;
    const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;

    fetch(`${API_URL}/api/plus/grants/${encodeURIComponent(code)}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    })
      .then(async (res) => {
        if (!alive) return;
        if (res.status === 401) {
          // The preview itself needs a session — say so instead of implying
          // the gift is gone.
          setNeedsLogin(true);
          setPhase('blocked');
          setBlockedCopy({
            title: 'A gift is waiting for you.',
            body: 'Log in and this link opens it — nothing expires in the meantime.',
          });
          return;
        }
        if (!res.ok) {
          const body = await res.json().catch(() => null as Record<string, any> | null);
          const errCode = String(body?.code || body?.error?.code || '');
          setPhase('blocked');
          setBlockedCopy(
            errCode === 'GRANT_EXPIRED' || res.status === 410
              ? { title: 'This gift expired — the sender was refunded.', body: 'Nothing was lost.' }
              : { title: "We couldn't find that gift.", body: 'Check the link, or ask the sender to resend it.' },
          );
          return;
        }
        const preview = normalizeGrant(await res.json().catch(() => null));
        if (!preview) {
          setPhase('blocked');
          setBlockedCopy({ title: "We couldn't find that gift.", body: 'Check the link, or ask the sender to resend it.' });
          return;
        }
        setGrant(preview);
        setUntil(preview.until ?? null);

        if (preview.status === 'EXPIRED' || preview.status === 'REFUNDED') {
          setPhase('blocked');
          setBlockedCopy({
            title: preview.expiresAt
              ? `This gift expired on ${longDate(preview.expiresAt)} — the sender was refunded.`
              : 'This gift expired — the sender was refunded.',
            body: 'Nothing was lost. They can send another any time.',
          });
          return;
        }
        if (preview.status === 'CLAIMED') {
          claimedRef.current = true;
          // Already yours: skip the seal, don't pretend it's new.
          const mine =
            preview.forYou ?? (!preview.recipientUserId || !me?.id || preview.recipientUserId === me.id);
          if (!mine) {
            setPhase('blocked');
            setBlockedCopy({
              title: 'This gift is addressed to someone else.',
              body: 'Ask whoever sent it to point it at your account.',
            });
            return;
          }
          setPhase('blocked');
          setBlockedCopy({ title: 'Already unwrapped.', body: 'Your membership is on — have a look at what it opens.' });
          return;
        }
        if (preview.forYou === false || (preview.recipientUserId && me?.id && preview.recipientUserId !== me.id)) {
          setPhase('blocked');
          setBlockedCopy({
            title: 'This gift is addressed to someone else.',
            body: 'Ask whoever sent it to point it at your account.',
          });
          return;
        }

        setPhase('sealed');
        claim(preview);
      })
      .catch(() => {
        if (!alive) return;
        setPhase('blocked');
        setBlockedCopy({ title: 'No connection.', body: 'Open the link again when you’re back online — the gift keeps.' });
      });

    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router.isReady, code, me?.id]);

  /* ── the seal ──────────────────────────────────────────────────────────── */

  useEffect(() => {
    if (phase !== 'sealed') return;
    const t = setTimeout(() => setPhase('open'), reduce ? 260 : CRACK_AT_MS);
    return () => clearTimeout(t);
  }, [phase, reduce]);

  useEffect(() => {
    if (phase === 'open' && !reduce) haptic('medium');
  }, [phase, reduce]);

  const thank = useCallback(async () => {
    if (thanking) return;
    const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
    if (!token || !grant?.granterUserId) { router.push('/messages'); return; }
    setThanking(true);
    try {
      const res = await fetch(`${API_URL}/api/messages/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ recipientId: grant.granterUserId }),
      });
      const d = await res.json().catch(() => null);
      // An empty composer, always — never words they didn't write.
      if (d?.conversationId) router.push(`/messages/${d.conversationId}`);
      else router.push('/messages');
    } catch {
      router.push('/messages');
    }
    setThanking(false);
  }, [thanking, grant?.granterUserId, router]);

  const sparks = useMemo(
    () => [
      { left: '14%', top: '19%', s: 5 }, { left: '26%', top: '15%', s: 3 },
      { left: '84%', top: '21%', s: 5 }, { left: '76%', top: '16%', s: 3 },
      { left: '11%', top: '60%', s: 3 }, { left: '91%', top: '55%', s: 5 },
      { left: '53%', top: '74%', s: 3 }, { left: '32%', top: '70%', s: 3 },
    ],
    [],
  );

  const open = phase === 'open';

  return (
    <>
      <Head><title>{granter ? `A gift from ${granterFirst}` : 'A gift'} · Be With Me</title></Head>
      <BackButton />

      <div
        className="relative min-h-screen overflow-hidden bg-base surface-cinema"
        style={{
          background:
            'radial-gradient(60% 40% at 50% 34%,rgba(245,192,68,0.30) 0%,rgba(245,192,68,0.06) 50%,transparent 75%),' +
            'radial-gradient(90% 70% at 88% 100%,rgba(124,92,255,0.22),transparent 60%),' +
            'radial-gradient(90% 70% at 10% 100%,rgba(255,106,61,0.16),transparent 60%),' +
            'linear-gradient(180deg,#1A1430 0%,#0D0B18 50%,#07060E 100%)',
        }}
      >
        {/* Gold sparks — ambience only, and only once the card is open */}
        {open && !reduce && sparks.map((s, i) => (
          <motion.span
            key={i}
            initial={{ opacity: 0, scale: 0.4 }}
            animate={{ opacity: [0, 1, 0.65], scale: 1 }}
            transition={{ duration: 0.5, delay: 0.1 + i * 0.045 }}
            className="pointer-events-none absolute rounded-full"
            style={{
              left: s.left,
              top: s.top,
              width: s.s,
              height: s.s,
              background: '#FFE9BE',
              boxShadow: '0 0 10px 2px rgba(245,192,68,0.75)',
            }}
            aria-hidden
          />
        ))}

        <div
          className="relative mx-auto flex min-h-screen max-w-[520px] flex-col px-6"
          style={{
            paddingTop: 'calc(env(safe-area-inset-top, 0px) + 56px)',
            paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 28px)',
          }}
        >
          {phase === 'loading' ? (
            <div className="flex flex-1 items-center justify-center">
              <Loader2 className="h-5 w-5 animate-spin text-gold-300" aria-label="Opening your gift" />
            </div>
          ) : phase === 'blocked' ? (
            /* ─── Nothing to unwrap — one fact, one way forward ─── */
            <div className="flex flex-1 flex-col items-center justify-center text-center">
              <span className="text-gold-300 opacity-70"><HaloGlyph size={34} /></span>
              <h1 className="mt-4 font-display text-[26px] italic leading-tight text-white">
                {blockedCopy?.title}
              </h1>
              <p className="mx-auto mt-2 max-w-[34ch] text-[14px] leading-relaxed text-tertiary">
                {blockedCopy?.body}
              </p>
              {needsLogin ? (
                <button
                  onClick={() => router.push('/auth/login')}
                  className="glimmer btn-couture no-select mt-6 flex min-h-[52px] w-full items-center justify-center overflow-hidden text-[15px]"
                >
                  Log in to unwrap it
                </button>
              ) : (
                <Link
                  href="/profile"
                  className="btn-couture-ghost no-select mt-6 flex min-h-[48px] w-full items-center justify-center text-[14px]"
                >
                  Go to your profile
                </Link>
              )}
            </div>
          ) : (
            <>
              {/* From */}
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: 0.4 }}
                className="flex flex-col items-center gap-2"
              >
                <span className="text-[11px] font-semibold uppercase tracking-[0.22em] text-tertiary">
                  A gift from
                </span>
                <b className="flex items-center gap-2 text-[14px] font-bold text-white">
                  <Portrait src={grant?.granterAvatarUrl ?? null} size={28} accent="#F5C044" />
                  {granter || 'Someone'}
                </b>
              </motion.div>

              {/* ─── The card ─── */}
              <motion.div
                initial={reduce ? { opacity: 0 } : { opacity: 0, y: 26, scale: 0.97 }}
                animate={open ? { opacity: 1, y: 0, scale: 1 } : { opacity: 1, y: 10, scale: 0.985 }}
                transition={reduce ? { duration: 0.3 } : { type: 'spring', damping: 24, stiffness: 180 }}
                className="relative mt-11 rounded-[26px] px-6 pb-6 pt-12 text-center"
                style={{
                  background: 'linear-gradient(180deg,rgba(30,25,53,0.96),rgba(13,11,24,0.98))',
                  boxShadow:
                    'inset 0 0 0 1px rgba(245,192,68,0.55), 0 0 0 1px rgba(255,255,255,0.04),' +
                    '0 40px 90px -20px rgba(0,0,0,0.8), 0 0 70px rgba(245,192,68,0.18)',
                }}
              >
                <span
                  className="pointer-events-none absolute inset-2 rounded-[20px]"
                  style={{ boxShadow: 'inset 0 0 0 1px rgba(245,192,68,0.18)' }}
                  aria-hidden
                />

                {/* The seal — glows, then cracks along its hairline */}
                <motion.span
                  className="absolute -top-[30px] left-1/2 flex h-[62px] w-[62px] -translate-x-1/2 items-center justify-center rounded-full"
                  style={{
                    background: 'radial-gradient(120% 120% at 30% 25%,#FFE9BE,#F5C044 45%,#C8821C)',
                    boxShadow:
                      '0 10px 26px -6px rgba(245,176,68,0.7), 0 0 0 3px #07060E, 0 0 0 4px rgba(245,192,68,0.5)',
                    color: '#2A1804',
                  }}
                  animate={
                    reduce
                      ? undefined
                      : open
                        ? { scale: 1, rotate: 0 }
                        : { scale: [1, 1.06, 1], boxShadow: '0 10px 26px -6px rgba(245,176,68,0.9), 0 0 0 3px #07060E, 0 0 0 4px rgba(245,192,68,0.8)' }
                  }
                  transition={{ duration: 0.4, repeat: open ? 0 : Infinity }}
                  aria-hidden
                >
                  <Heart className="h-7 w-7" />
                  {/* The crack: a dark hairline that widens once it gives way */}
                  <motion.i
                    className="absolute left-2 right-2 top-1/2 block origin-center"
                    style={{
                      height: 2,
                      transform: 'rotate(-14deg)',
                      background:
                        'linear-gradient(90deg,transparent,rgba(42,24,4,0.55) 20%,rgba(42,24,4,0.75) 50%,rgba(42,24,4,0.55) 80%,transparent)',
                    }}
                    animate={reduce ? undefined : open ? { scaleY: 2.4, opacity: 1 } : { scaleY: 1, opacity: 0.6 }}
                    transition={{ duration: 0.3 }}
                  />
                </motion.span>

                <motion.div animate={{ opacity: open ? 1 : 0.35 }} transition={{ duration: reduce ? 0.3 : 0.45 }}>
                  <span className="text-[11px] font-semibold uppercase tracking-[0.24em] text-gold-400">
                    {product} · {grant?.months || 1} month{(grant?.months || 1) === 1 ? '' : 's'}
                  </span>
                  <h1 className="mt-2.5 font-display text-[34px] italic leading-none tracking-[-0.01em] text-white">
                    {myFirst ? `It's yours, ${myFirst}` : "It's yours"}
                  </h1>
                  <p className="mt-2 text-[15px] font-bold text-white">
                    {grant?.extended ? 'Added on top' : 'Starts now'}
                    {longDate(until) ? (
                      <>
                        {' · '}runs to <span className="text-gold-300">{longDate(until)}</span>
                      </>
                    ) : null}
                  </p>
                  {grant?.message && (
                    <q className="mt-4 block text-[15px] leading-[1.5] text-secondary">{grant.message}</q>
                  )}
                  {granter && (
                    <p className="mt-2 font-display text-[15px] italic text-tertiary">— {granterFirst}</p>
                  )}
                </motion.div>
              </motion.div>

              {/* What's actually on now */}
              <motion.p
                initial={{ opacity: 0 }}
                animate={{ opacity: open ? 1 : 0 }}
                transition={{ duration: 0.4, delay: reduce ? 0 : 0.15 }}
                role="status"
                className="mt-7 text-center text-[13px] font-semibold text-secondary"
              >
                <i
                  className="mr-1.5 inline-block h-[7px] w-[7px] rounded-full bg-gold-400 align-middle"
                  style={{ boxShadow: '0 0 10px #F5C044' }}
                  aria-hidden
                />
                <b className="font-extrabold text-white">
                  {grant?.kind === 'PLUS' ? 'Plus is on.' : 'Your seat is on.'}
                </b>{' '}
                {grant?.kind === 'PLUS'
                  ? 'Halo unlocked · 500 Threads landed · gold badge.'
                  : `You're in${grant?.creatorName ? ` ${grant.creatorName}'s` : ''} members-only rooms.`}
              </motion.p>

              {needsLogin ? (
                <div className="mt-4">
                  <button
                    onClick={() => router.push('/auth/login')}
                    className="glimmer btn-couture no-select flex w-full min-h-[52px] items-center justify-center overflow-hidden text-[15px]"
                  >
                    Log in to unwrap it
                  </button>
                  <p className="mt-2 text-center text-[11px] text-tertiary">
                    The gift keeps — this link opens it once you&apos;re in.
                  </p>
                </div>
              ) : (
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: open ? 1 : 0 }}
                  transition={{ duration: 0.4, delay: reduce ? 0 : 0.2 }}
                  className="mt-4 flex flex-col gap-2"
                >
                  <Link
                    href="/profile"
                    className="glimmer btn-couture no-select flex min-h-[52px] items-center justify-center gap-2 overflow-hidden text-[15px]"
                  >
                    <HaloGlyph size={18} glow={false} />
                    See what&apos;s new
                  </Link>
                  {granter && (
                    <button
                      onClick={thank}
                      disabled={thanking}
                      className="btn-couture-ghost no-select flex min-h-[48px] items-center justify-center gap-2 text-[14px] disabled:opacity-60"
                    >
                      {thanking ? <Loader2 className="h-4 w-4 animate-spin" /> : <MessageCircle className="h-4 w-4" />}
                      Thank {granterFirst}
                    </button>
                  )}
                </motion.div>
              )}

              <div className="flex-1" />
            </>
          )}
        </div>
      </div>
    </>
  );
}
