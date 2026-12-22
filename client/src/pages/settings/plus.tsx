/**
 * /settings/plus — Your Plus: what you have, what it did this month, and the
 * honest way out.
 *
 * Two rules shape this page.
 *   1. Cancel is not a danger. It's a plain 44px text button in tertiary ink,
 *      never red (red is live-only in this app), the confirm's two buttons
 *      carry EQUAL weight, and the single win-back line is a fact — the
 *      Threads already dropped stay in your balance either way — not guilt.
 *   2. Nothing on the page is marketing. Every row says what actually
 *      happened: "Sent once · 750 Threads", "1 pin left today", "6 watched".
 *
 * iOS: Apple owns the subscription, so cancel and payment both become one row
 * that deep-links to App Store settings, plus Restore purchases. The server
 * also refuses a cancel on an Apple sub (409 MANAGE_IN_APP_STORE); this page
 * handles that answer rather than assuming the provider field is right.
 */
import { useCallback, useState, type ReactNode } from 'react';
import { goBack } from '@/lib/back';
import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { motion, AnimatePresence } from 'framer-motion';
import { ChevronLeft, Loader2, AlertTriangle, RotateCcw, ExternalLink } from 'lucide-react';
import PlusBadge from '@/components/plus/PlusBadge';
import { PlusCard } from '@/components/plus/PlusCard';
import { HaloGlyph, PinGlyph, ReplayGlyph, ComboGlyph } from '@/components/plus/PlusGlyphs';
import { usePlus, invalidatePlus, openPlusPaywall } from '@/lib/plus';
import { shouldUseAppleIAP } from '@/utils/platform';
import { haptic } from '@/utils/native';
import { approxFanUsd } from '@/lib/money';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const APP_STORE_SUBSCRIPTIONS = 'itms-apps://apps.apple.com/account/subscriptions';

function longDate(iso: string | null): string {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function shortDate(iso: string | null): string {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function monthYear(iso: string | null): string {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}

export default function PlusSettings() {
  const router = useRouter();
  const { plus, loading, data, refresh } = usePlus();
  const useAppleIAP = shouldUseAppleIAP();
  const appleSub = data.provider === 'APPLE_IAP' || useAppleIAP;

  const [confirming, setConfirming] = useState(false);
  const [working, setWorking] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // Flipped off by a 404 from /api/plus/billing-portal — never shown again.
  const [portalAvailable, setPortalAvailable] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const endsOn = shortDate(data.currentPeriodEnd);
  const dropLeft = Math.max(0, Math.min(data.dropRemaining, data.dropThreads || 500));

  const post = useCallback(async (path: string) => {
    const token = localStorage.getItem('token');
    if (!token) { router.push('/auth/login'); return null; }
    const res = await fetch(`${API_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    });
    const payload = await res.json().catch(() => ({} as any));
    return { ok: res.ok, status: res.status, payload };
  }, [router]);

  const cancel = useCallback(async () => {
    if (working) return;
    setWorking(true);
    setError(null);
    const result = await post('/api/plus/cancel');
    if (result) {
      if (result.ok) {
        haptic('light');
        invalidatePlus();
        await refresh();
        setConfirming(false);
        setNotice(
          result.payload?.currentPeriodEnd
            ? `Plus ends ${shortDate(result.payload.currentPeriodEnd)}. Nothing else changes until then.`
            : 'Plus is set to end at the end of this period.',
        );
      } else if (result.payload?.error?.code === 'MANAGE_IN_APP_STORE' || result.status === 409) {
        setError('Apple handles this subscription. Cancel it in App Store settings.');
      } else {
        setError(result.payload?.error?.message || "That didn't go through. Try again in a moment.");
      }
    }
    setWorking(false);
  }, [working, post, refresh]);

  const resume = useCallback(async () => {
    if (working) return;
    setWorking(true);
    setError(null);
    const result = await post('/api/plus/resume');
    if (result) {
      if (result.ok) {
        haptic('success');
        invalidatePlus();
        await refresh();
        setNotice('Plus is back on. Your next drop lands as scheduled.');
      } else if (result.payload?.error?.code === 'MANAGE_IN_APP_STORE' || result.status === 409) {
        setError('Apple handles this subscription. Resubscribe in App Store settings.');
      } else {
        setError(result.payload?.error?.message || "That didn't go through. Try again in a moment.");
      }
    }
    setWorking(false);
  }, [working, post, refresh]);

  /**
   * Stripe's own billing portal — the only honest place to change a card.
   * Hidden on Apple (Apple owns that subscription) and hidden for good if the
   * endpoint isn't deployed: a row that can't do its job doesn't belong here.
   */
  const changeCard = useCallback(async () => {
    if (working) return;
    setWorking(true);
    setError(null);
    const result = await post('/api/plus/billing-portal');
    if (result) {
      if (result.ok && typeof result.payload?.url === 'string') {
        window.location.href = result.payload.url;
        return;
      }
      const code = result.payload?.code || result.payload?.error?.code;
      // 404/501 = not deployed · MANAGE_IN_APP_STORE = Apple owns it ·
      // NO_BILLING_PORTAL = a gifted month has no billing relationship.
      // All three mean the row should never have been here: hide it.
      if (
        result.status === 404 ||
        result.status === 501 ||
        code === 'MANAGE_IN_APP_STORE' ||
        code === 'NO_BILLING_PORTAL'
      ) {
        setPortalAvailable(false);
      } else {
        setError(result.payload?.error?.message || "Couldn't open billing just now. Try again in a moment.");
      }
    }
    setWorking(false);
  }, [working, post]);

  const restore = useCallback(async () => {
    if (restoring) return;
    setRestoring(true);
    setError(null);
    setNotice(null);
    try {
      const iap = await import('@/services/iap');
      const found = await iap.restorePlus();
      invalidatePlus();
      await refresh();
      setNotice(found ? "Restored — you're Plus." : 'No Plus purchase found on this Apple ID.');
    } catch (err: any) {
      setError(err?.message || "Couldn't reach the App Store. Try again in a moment.");
    }
    setRestoring(false);
  }, [restoring, refresh]);

  return (
    <>
      <Head><title>Your Plus · Be With Me</title></Head>

      <div className="min-h-screen bg-base surface-cinema pb-28">
        {/* Hero wash — the same light that's on the hub card */}
        <div
          className="relative h-[120px] grain"
          style={{
            background:
              'radial-gradient(90% 70% at 12% 0%, rgba(245,192,68,0.2) 0%, transparent 55%),' +
              'radial-gradient(90% 70% at 88% 6%, rgba(255,106,61,0.14) 0%, transparent 55%),' +
              'linear-gradient(180deg, #14102a 0%, #0D0B18 100%)',
          }}
        >
          <div
            className="absolute top-0 left-0 right-0 h-px opacity-60"
            style={{ background: 'linear-gradient(100deg,#FFD98E,#F5A83C 24%,#FF6A3D 50%,#E14FA0 76%,#7C5CFF)' }}
            aria-hidden
          />
          <div className="absolute left-0 right-0 bottom-0 h-20 bg-gradient-to-t from-base to-transparent" aria-hidden />

          <div
            className="relative px-4"
            style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 8px)' }}
          >
            <Link href="/profile" onClick={(e) => { e.preventDefault(); goBack('/profile'); }} className="tap inline-flex items-center gap-1 text-[13px] text-tertiary">
              <ChevronLeft className="w-4 h-4" />
              Profile
            </Link>
          </div>
        </div>

        <div className="px-4 -mt-8 relative max-w-[630px] mx-auto">
          <h1 className="font-plus text-plus-gold text-[50px] -ml-0.5">Your Plus</h1>

          {loading ? (
            <div className="mt-4 h-[96px] rounded-[20px] bg-white/[0.03] border border-white/[0.07] animate-pulse" aria-hidden />
          ) : !plus ? (
            /* ─── Not a member (or it already ended) ─── */
            <div className="mt-4">
              <p className="text-sm text-secondary leading-relaxed">
                {data.status === 'CANCELED'
                  ? 'Your Plus has ended. Any Threads it dropped are still in your balance.'
                  : "You're not a Plus member."}
              </p>
              <PlusCard className="mt-4" />
              <button
                onClick={() => openPlusPaywall('manual')}
                className="w-full min-h-[44px] mt-3 text-[13px] font-semibold text-gold-300"
              >
                See what Plus includes
              </button>
            </div>
          ) : (
            <>
              {/* ─── Status ─── */}
              <div className="mt-3.5 rounded-[20px] px-4 py-3.5 bg-gradient-to-b from-white/[0.06] to-white/[0.02] border border-white/10">
                <div className="flex items-center gap-2 text-[15px]">
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={
                      data.status === 'PAST_DUE'
                        ? { background: 'var(--accent-premium)', boxShadow: '0 0 10px var(--accent-premium)' }
                        : data.cancelAtPeriodEnd
                          ? { background: 'var(--accent-premium)', boxShadow: '0 0 10px var(--accent-premium)' }
                          : { background: 'var(--accent-money)', boxShadow: '0 0 10px var(--accent-money)' }
                    }
                    aria-hidden
                  />
                  <b className="font-bold text-white">
                    {data.status === 'PAST_DUE' ? 'Payment didn’t go through' : data.cancelAtPeriodEnd ? 'Ending' : 'Active'}
                  </b>
                  <span className="ml-auto text-[13px] text-tertiary">
                    {data.cancelAtPeriodEnd
                      ? data.currentPeriodEnd ? `Ends ${longDate(data.currentPeriodEnd)}` : ''
                      : data.currentPeriodEnd ? `Renews ${longDate(data.currentPeriodEnd)}` : ''}
                  </span>
                </div>
                <div className="flex justify-between mt-2.5 pt-2.5 border-t border-white/[0.07] text-[13px] text-secondary">
                  <span>${((data.priceCents || 799) / 100).toFixed(2)} / month</span>
                  <span className="text-tertiary">
                    {data.provider === 'APPLE_IAP'
                      ? 'Billed through the App Store'
                      : data.source === 'GIFT'
                        ? 'A gift from someone'
                        : 'Billed to your card'}
                  </span>
                </div>
              </div>

              {notice && (
                <p className="mt-2.5 text-[12px] text-secondary leading-relaxed">{notice}</p>
              )}
              {error && (
                <div className="mt-2.5 flex items-start gap-2 rounded-2xl bg-live/10 border border-live/20 px-3 py-2.5">
                  <AlertTriangle className="w-4 h-4 text-live mt-px shrink-0" />
                  <p className="text-[12px] text-live flex-1">{error}</p>
                  <button onClick={() => setError(null)} className="text-[11px] text-live/60 underline min-h-[20px]">
                    Dismiss
                  </button>
                </div>
              )}

              {data.cancelAtPeriodEnd && (
                <motion.button
                  whileTap={{ scale: 0.97 }}
                  onClick={resume}
                  disabled={working}
                  className="glimmer overflow-hidden btn-couture w-full min-h-[48px] mt-3 text-[15px] flex items-center justify-center gap-2 no-select disabled:opacity-60"
                >
                  {working ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                  Rejoin Plus
                </motion.button>
              )}

              {/* ─── This month ─── */}
              <section className="mt-5">
                <span className="block text-[11px] font-semibold uppercase tracking-[0.18em] text-tertiary">
                  This month
                </span>
                <ul className="mt-2.5 rounded-[20px] overflow-hidden bg-white/[0.03] border border-white/[0.07] list-none">
                  <Row icon={<PlusBadge size="lg" />} title="Gold badge" detail="On in every room you enter" />
                  <Row
                    icon={<HaloGlyph size={24} />}
                    title="Halo"
                    detail={
                      data.haloSentThisMonth > 0
                        ? `Sent ${data.haloSentThisMonth === 1 ? 'once' : `${data.haloSentThisMonth} times`} · ${(data.haloSentThisMonth * 750).toLocaleString()} Threads (${approxFanUsd(data.haloSentThisMonth * 750)})`
                        : 'Ready to send · 750 Threads'
                    }
                  />
                  <Row
                    icon={<PinGlyph size={22} />}
                    title="Pinned message"
                    detail={data.pinsLeftToday > 0 ? 'One pin available today · resets at midnight' : 'Used today · resets at midnight'}
                  />
                  <Row
                    icon={<ComboGlyph size={22} />}
                    title="Double Impact"
                    detail="Your gifts count ×2 during a creator's hour"
                  />
                  <Row
                    icon={<ReplayGlyph size={22} />}
                    title="Replays"
                    detail={`${data.replaysWatchedThisMonth} watched · last 14 days from creators you follow`}
                  />
                </ul>
              </section>

              {/* ─── Drops ─── only facts /api/plus/me actually knows */}
              <section className="mt-5">
                <span className="block text-[11px] font-semibold uppercase tracking-[0.18em] text-tertiary">
                  Drops
                </span>
                <ul className="mt-2.5 rounded-[20px] overflow-hidden bg-white/[0.03] border border-white/[0.07] list-none">
                  <li className="flex items-center gap-2.5 px-3.5 h-[46px] text-[13px] text-secondary">
                    <span>This month</span>
                    <em className="not-italic text-[11px] uppercase tracking-[0.08em] text-tertiary">
                      {dropLeft.toLocaleString()} left
                    </em>
                    <b className="ml-auto text-gold-300 font-extrabold tabular-nums text-[15px]">
                      +{(data.dropThreads || 500).toLocaleString()}
                    </b>
                  </li>
                  {data.since && (
                    <li className="flex items-center gap-2.5 px-3.5 h-[46px] border-t border-white/[0.06] text-[13px] text-secondary">
                      <span>{monthYear(data.since)}</span>
                      <em className="not-italic text-[11px] uppercase tracking-[0.08em] text-tertiary">Joined</em>
                      <b className="ml-auto text-gold-300 font-extrabold tabular-nums text-[15px]">
                        +{(data.dropThreads || 500).toLocaleString()}
                      </b>
                    </li>
                  )}
                </ul>
              </section>

              {/* ─── Actions ─── */}
              <div className="mt-5 flex flex-col gap-2.5">
                {appleSub ? (
                  <>
                    <a
                      href={APP_STORE_SUBSCRIPTIONS}
                      className="btn-couture-ghost w-full min-h-[48px] flex items-center justify-center gap-2 text-[15px] no-select"
                    >
                      Manage in App Store settings
                      <ExternalLink className="w-4 h-4" />
                    </a>
                    <button
                      onClick={restore}
                      disabled={restoring}
                      className="w-full min-h-[44px] flex items-center justify-center gap-1.5 text-[13px] text-tertiary disabled:opacity-50"
                    >
                      {restoring ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />}
                      Restore purchases
                    </button>
                  </>
                ) : (
                  <>
                    {/* Stripe only: a gifted month (provider GRANT / source
                        GIFT) has no card of its own to change. */}
                    {portalAvailable && data.provider !== 'APPLE_IAP' && data.provider !== 'GRANT' && data.source !== 'GIFT' && (
                      <button
                        onClick={changeCard}
                        disabled={working}
                        className="btn-couture-ghost w-full min-h-[48px] flex items-center justify-center gap-2 text-[15px] no-select disabled:opacity-60"
                      >
                        {working ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                        Change payment method
                      </button>
                    )}
                    {!data.cancelAtPeriodEnd && (
                      <button
                        onClick={() => setConfirming(true)}
                        className="w-full min-h-[44px] text-[14px] font-medium text-tertiary"
                      >
                        Cancel Plus
                      </button>
                    )}
                  </>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* ─── Cancel confirm ─── */}
      <AnimatePresence>
        {confirming && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setConfirming(false)}
              className="fixed inset-0 z-[88] bg-black/70 backdrop-blur-md"
              aria-hidden
            />
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-label="Cancel Plus"
              initial={{ y: '100%' }}
              animate={{ y: 0 }}
              exit={{ y: '100%' }}
              transition={{ type: 'spring', damping: 30, stiffness: 300 }}
              className="fixed bottom-0 left-0 right-0 z-[89] rounded-t-[28px] celebration-canvas grain border-t border-white/10 shadow-couture surface-cinema"
            >
              <div className="flex justify-center pt-3 pb-1">
                <div className="w-10 h-1 rounded-full bg-white/20" />
              </div>
              <div
                className="px-5 md:max-w-xl md:mx-auto"
                style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 30px)' }}
              >
                <h2 className="text-[22px] font-extrabold tracking-[-0.015em] text-white mt-4">Cancel Plus?</h2>
                <p className="text-[15px] leading-relaxed text-secondary mt-2">
                  You keep everything until <b className="text-white font-semibold">{endsOn || 'the end of this period'}</b>.
                  After that: no monthly drop, no gold badge, no Halo. The{' '}
                  <b className="text-white font-semibold">{dropLeft.toLocaleString()} Threads</b> left from this
                  month&apos;s drop stay in your balance either way.
                </p>
                {/* Equal weight. Neither button is the "right" one. */}
                <div className="flex gap-2.5 mt-4">
                  <button
                    onClick={() => setConfirming(false)}
                    className="btn-couture-ghost flex-1 min-h-[48px] text-sm no-select"
                  >
                    Keep Plus
                  </button>
                  <button
                    onClick={cancel}
                    disabled={working}
                    className="btn-couture-ghost flex-1 min-h-[48px] text-sm no-select flex items-center justify-center gap-1.5 disabled:opacity-60"
                  >
                    {working ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                    {endsOn ? `Cancel at ${endsOn}` : 'Cancel Plus'}
                  </button>
                </div>
                <p className="text-[11px] text-tertiary text-center mt-3">
                  No charge after {endsOn || 'this period'}. You can rejoin any time.
                </p>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </>
  );
}

function Row({ icon, title, detail }: { icon: ReactNode; title: string; detail: string }) {
  return (
    <li className="flex items-center gap-3 px-3.5 py-2.5 min-h-[48px] border-t border-white/[0.06] first:border-t-0">
      <span className="w-7 flex justify-center shrink-0">{icon}</span>
      <div className="min-w-0">
        <b className="block text-sm font-bold leading-[1.15] text-white">{title}</b>
        <span className="block text-[12px] text-tertiary mt-px">{detail}</span>
      </div>
    </li>
  );
}
