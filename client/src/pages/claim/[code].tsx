/**
 * /claim/[code] — the unwrap.
 *
 * One card. The membership is claimed the moment the preview says this gift is
 * yours, before any tap. The card lifts once; reduced motion just fades.
 *
 * Contract: GET /api/plus/grants/:code → preview · POST /api/plus/claim/:code →
 * { plus, until }. Every shape is read defensively — the server lane may add
 * fields, and a line we don't have (the chat flair) is omitted rather than
 * invented.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { BackButton } from '@/components/ui/BackButton';
import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { motion, useReducedMotion } from 'framer-motion';
import { Face } from '@/components/ui/Face';
import { goSignIn } from '@/lib/signIn';
import { currencyAmount } from '@/lib/currency';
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
  // The claim call failed: say so, never that the membership is on.
  const [failed, setFailed] = useState(false);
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
            title: 'This gift is for someone else.',
            body: 'Ask the person who sent it to check who it was for.',
          });
          return;
        }
        if (errCode === 'EXPIRED' || errCode === 'GRANT_EXPIRED' || res.status === 410) {
          setPhase('blocked');
          setBlockedCopy({
            title: preview.expiresAt
              ? `This gift expired on ${longDate(preview.expiresAt)}.`
              : 'This gift expired.',
            body: 'The person who sent it got their money back.',
          });
          return;
        }
        setFailed(true);
      } catch {
        setFailed(true);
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
            body: 'Log in, then open this link again.',
          });
          return;
        }
        if (!res.ok) {
          const body = await res.json().catch(() => null as Record<string, any> | null);
          const errCode = String(body?.code || body?.error?.code || '');
          setPhase('blocked');
          setBlockedCopy(
            errCode === 'GRANT_EXPIRED' || res.status === 410
              ? { title: 'This gift expired.', body: 'The person who sent it got their money back.' }
              : { title: "Can't find that gift.", body: 'Check the link, or ask the person who sent it.' },
          );
          return;
        }
        const preview = normalizeGrant(await res.json().catch(() => null));
        if (!preview) {
          setPhase('blocked');
          setBlockedCopy({ title: "Can't find that gift.", body: 'Check the link, or ask the person who sent it.' });
          return;
        }
        setGrant(preview);
        setUntil(preview.until ?? null);

        if (preview.status === 'EXPIRED' || preview.status === 'REFUNDED') {
          setPhase('blocked');
          setBlockedCopy({
            title: preview.expiresAt
              ? `This gift expired on ${longDate(preview.expiresAt)}.`
              : 'This gift expired.',
            body: 'The person who sent it got their money back.',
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
              title: 'This gift is for someone else.',
              body: 'Ask the person who sent it to check who it was for.',
            });
            return;
          }
          setPhase('blocked');
          setBlockedCopy({ title: 'You opened this already.', body: 'Your membership is on.' });
          return;
        }
        if (preview.forYou === false || (preview.recipientUserId && me?.id && preview.recipientUserId !== me.id)) {
          setPhase('blocked');
          setBlockedCopy({
            title: 'This gift is for someone else.',
            body: 'Ask the person who sent it to check who it was for.',
          });
          return;
        }

        setPhase('sealed');
        claim(preview);
      })
      .catch(() => {
        if (!alive) return;
        setPhase('blocked');
        setBlockedCopy({ title: "Can't connect.", body: 'Open the link again when you are back online.' });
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

  const open = phase === 'open';

  const months = grant?.months || 1;
  return (
    <>
      <Head><title>{`${granter ? `A gift from ${granterFirst}` : 'A gift'} - Be With Me`}</title></Head>
      <BackButton />

      <div className="min-h-[100dvh] bg-ground text-primary">
        <div
          className="mx-auto flex min-h-[100dvh] max-w-[460px] flex-col px-4"
          style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 72px)', paddingBottom: 'calc(var(--tabbar-h) + 28px)' }}
        >
          {phase === 'loading' ? (
            <div role="status" aria-label="Opening your gift" className="h-64 rounded-[20px] bg-ink-900" />
          ) : phase === 'blocked' ? (
            /* ─── Nothing to open: one fact, one way forward ─── */
            <>
              <h1 className="t-h1">{blockedCopy?.title}</h1>
              <p className="mt-2 text-chat text-secondary">{blockedCopy?.body}</p>
              {needsLogin ? (
                <button type="button" onClick={() => goSignIn()} className="q-btn q-btn-gold q-btn-lg mt-6 w-full">Log in to open it</button>
              ) : (
                <Link href="/profile" className="q-btn q-btn-quiet mt-6 self-start">Go to your profile</Link>
              )}
            </>
          ) : (
            <>
              <p className="flex items-center gap-2.5 text-chat text-secondary">
                <Face name={granter || 'Someone'} src={grant?.granterAvatarUrl ?? null} size={36} />
                <span>From <b className="font-semibold text-primary">{granter || 'someone'}</b></span>
              </p>

              <motion.div
                initial={reduce ? { opacity: 0 } : { opacity: 0, y: 16 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: reduce ? 0.12 : 0.28, ease: [0.2, 0.8, 0.2, 1] }}
                className="mt-5 rounded-[20px] bg-ink-900 p-5"
              >
                <p className="text-body font-semibold text-gold-400">{product}, {months} month{months === 1 ? '' : 's'}</p>
                <h1 className="t-h1 mt-1.5">{myFirst ? `It's yours, ${myFirst}` : "It's yours"}</h1>
                {!needsLogin && !failed && (
                  <p className="mt-2 text-chat text-secondary">
                    {grant?.extended ? 'Added to what you had' : 'Starts now'}
                    {longDate(until) ? `. Yours until ${longDate(until)}.` : '.'}
                  </p>
                )}
                {grant?.message && <p className="mt-4 whitespace-pre-wrap break-words border-t border-hairline pt-4 text-[17px] leading-[23px]">{grant.message}</p>}
              </motion.div>

              {needsLogin ? (
                <div className="mt-6">
                  <button type="button" onClick={() => goSignIn()} className="q-btn q-btn-gold q-btn-lg w-full">Log in to open it</button>
                  <p className="mt-3 text-body text-secondary">Then open this link again.</p>
                </div>
              ) : failed ? (
                <div role="alert" className="mt-6">
                  <p className="text-chat text-live">Your gift didn&apos;t open. It&apos;s still here.</p>
                  <button
                    type="button"
                    onClick={() => { if (!grant) return; setFailed(false); claimedRef.current = false; claim(grant); }}
                    className="q-btn q-btn-gold q-btn-lg mt-4 w-full"
                  >
                    Try again
                  </button>
                </div>
              ) : (
                <motion.div initial={{ opacity: 0 }} animate={{ opacity: open ? 1 : 0 }} transition={{ duration: 0.2 }} className="mt-6">
                  <p role="status" className="text-chat text-secondary">
                    <b className="font-semibold text-primary">{grant?.kind === 'PLUS' ? 'Plus is on.' : 'Your membership is on.'}</b>{' '}
                    {grant?.kind === 'PLUS'
                      ? `You have ${currencyAmount(500)} more, a gold badge, and the Halo gift to send.`
                      : `You can go into ${grant?.creatorName ? `${grant.creatorName}'s` : 'the'} members-only rooms.`}
                  </p>
                  <Link href="/profile" className="q-btn q-btn-gold q-btn-lg mt-5 w-full">See it on your profile</Link>
                  {granter && (
                    <button type="button" onClick={thank} disabled={thanking} aria-busy={thanking || undefined} className="q-btn q-btn-quiet mt-2.5 w-full !min-h-[48px]">
                      {thanking ? 'Opening' : `Thank ${granterFirst}`}
                    </button>
                  )}
                </motion.div>
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}
