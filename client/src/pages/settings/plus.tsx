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
import Head from 'next/head';
import { useRouter } from 'next/router';
import { ExternalLink } from 'lucide-react';
import { Layout } from '@/components/layout/Layout';
import { GlassBottomSheet } from '@/components/ui/GlassBottomSheet';
import { CURRENCY, currencyAmount } from '@/lib/currency';
import PlusBadge from '@/components/plus/PlusBadge';
import { PlusCard, PlusInspector } from '@/components/plus/PlusCard';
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
  const [look, setLook] = useState(false);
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
        setNotice('Plus is back on. Nothing changes for next month.');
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
      setNotice(found ? "Restored. You have Plus." : 'No Plus purchase found on this Apple ID.');
    } catch (err: any) {
      setError(err?.message || "Couldn't reach the App Store. Try again in a moment.");
    }
    setRestoring(false);
  }, [restoring, refresh]);

  return (
    <Layout title="Your Plus">
      <Head><title>Your Plus - Be With Me</title></Head>

      <div className="mx-auto max-w-[630px] px-4">
          {loading ? (
            <div className="mt-4 h-[96px] rounded-[20px] bg-ink-900" aria-hidden />
          ) : !plus ? (
            /* ─── Not a member (or it already ended) ─── */
            <div className="mt-4">
              <p className="text-chat text-secondary">
                {data.status === 'CANCELED'
                  ? `Your Plus has ended. The ${CURRENCY.many} it gave you are still in your balance.`
                  : "You're not a Plus member."}
              </p>
              <PlusCard className="mt-4" />
              <button
                onClick={() => openPlusPaywall('manual')}
                className="w-full min-h-[44px] mt-3 text-body font-semibold text-secondary"
              >
                See what Plus includes
              </button>
            </div>
          ) : (
            <>
              {/* ─── Status ─── */}
              <div className="mt-2 rounded-[20px] bg-ink-900 px-4 py-3.5">
                <div className="flex items-center gap-2 text-[15px]">
                  <b className="font-bold text-white">
                    {data.status === 'PAST_DUE' ? 'Payment didn\'t go through' : data.cancelAtPeriodEnd ? 'Ending' : 'Active'}
                  </b>
                  <span className="ml-auto text-[13px] text-tertiary">
                    {data.cancelAtPeriodEnd
                      ? data.currentPeriodEnd ? `Ends ${longDate(data.currentPeriodEnd)}` : ''
                      : data.currentPeriodEnd ? `Renews ${longDate(data.currentPeriodEnd)}` : ''}
                  </span>
                </div>
                <div className="flex justify-between mt-2.5 pt-2.5 border-t border-white/[0.07] text-[13px] text-secondary">
                  <span>${((data.priceCents || 799) / 100).toFixed(2)} a month</span>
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
                <p role="status" className="mt-3 text-body text-secondary">{notice}</p>
              )}
              {error && (
                <p role="alert" className="mt-3 text-body text-live">{error}</p>
              )}

              {data.cancelAtPeriodEnd && (
                <button
                  type="button"
                  onClick={resume}
                  disabled={working}
                  aria-busy={working || undefined}
                  className="q-btn q-btn-gold q-btn-lg mt-4 w-full"
                >
                  {working ? 'Rejoining' : 'Rejoin Plus'}
                </button>
              )}

              {/* ─── This month ─── */}
              <section className="mt-8">
                <h2 className="t-h2">This month</h2>
                <ul className="mt-1 list-none">
                  <Row icon={<PlusBadge size="lg" />} title="Gold badge" detail="Beside your name in every room" onClick={() => setLook(true)} />
                  <Row
                    icon={<HaloGlyph size={24} />}
                    title="Halo"
                    detail={
                      data.haloSentThisMonth > 0
                        ? `Sent ${data.haloSentThisMonth === 1 ? 'once' : `${data.haloSentThisMonth} times`}, ${currencyAmount(data.haloSentThisMonth * 750)} (${approxFanUsd(data.haloSentThisMonth * 750)})`
                        : `Ready to send, ${currencyAmount(750)}`
                    }
                  />
                  <Row
                    icon={<PinGlyph size={22} />}
                    title="Pinned message"
                    detail={data.pinsLeftToday > 0 ? 'One left today' : 'Used today. You get another tomorrow'}
                  />
                  <Row
                    icon={<ComboGlyph size={22} />}
                    title="Double Impact"
                    detail="Your gifts count twice in a creator's hour"
                  />
                  <Row
                    icon={<ReplayGlyph size={22} />}
                    title="Replays"
                    detail={`${data.replaysWatchedThisMonth} watched. The last 14 days, from people you follow`}
                  />
                </ul>
              </section>

              {/* ─── Given each month: only facts /api/plus/me actually knows */}
              <section className="mt-8">
                <h2 className="t-h2">{CURRENCY.many.charAt(0).toUpperCase() + CURRENCY.many.slice(1)} from Plus</h2>
                <ul className="mt-1 list-none">
                  <li className="flex min-h-[56px] items-center gap-3 text-chat">
                    <span className="flex-1">This month <span className="text-secondary">{dropLeft.toLocaleString()} left</span></span>
                    <b className="font-semibold tabular-nums">+{(data.dropThreads || 500).toLocaleString()}</b>
                  </li>
                  {data.since && (
                    <li className="flex min-h-[56px] items-center gap-3 border-t border-hairline text-chat">
                      <span className="flex-1">{monthYear(data.since)} <span className="text-secondary">Joined</span></span>
                      <b className="font-semibold tabular-nums">+{(data.dropThreads || 500).toLocaleString()}</b>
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
                      className="q-btn q-btn-quiet w-full !min-h-[48px]"
                    >
                      Manage in App Store settings
                      <ExternalLink className="w-4 h-4" />
                    </a>
                    <button
                      onClick={restore}
                      disabled={restoring}
                      className="flex min-h-[44px] w-full items-center justify-center text-body font-semibold text-secondary"
                    >
                      {restoring ? 'Restoring' : 'Restore purchases'}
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
                        className="q-btn q-btn-quiet w-full !min-h-[48px]"
                      >
                        {working ? 'Opening' : 'Change payment method'}
                      </button>
                    )}
                    {!data.cancelAtPeriodEnd && (
                      <button
                        onClick={() => setConfirming(true)}
                        className="min-h-[44px] w-full text-body font-semibold text-secondary"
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

      {look && <PlusInspector data={data} onClose={() => setLook(false)} />}

      {/* ─── Cancel confirm: equal weight, neither button is the "right" one ─── */}
      <GlassBottomSheet open={confirming} onClose={() => setConfirming(false)} title="Cancel Plus?" maxHeight="88dvh" locked={working}>
        <p className="text-chat text-secondary">
          You keep everything until {endsOn || 'the end of this period'}. After that there are no monthly {CURRENCY.many}, no gold badge and no Halo.
          The {currencyAmount(dropLeft)} left from this month stay in your balance.
        </p>
        <p className="mt-2 text-chat text-secondary">No charge after {endsOn || 'this period'}. You can rejoin any time.</p>
        {error && <p role="alert" className="mt-3 text-body text-live">{error}</p>}
        <div className="mt-5 flex gap-2.5">
          <button type="button" onClick={() => setConfirming(false)} className="q-btn q-btn-quiet flex-1 !min-h-[48px]">Keep Plus</button>
          <button type="button" onClick={cancel} disabled={working} aria-busy={working || undefined} className="q-btn q-btn-quiet flex-1 !min-h-[48px]">
            {working ? 'Canceling' : 'Cancel Plus'}
          </button>
        </div>
      </GlassBottomSheet>
    </Layout>
  );
}

function Row({ icon, title, detail, onClick }: { icon: ReactNode; title: string; detail: string; onClick?: () => void }) {
  const line = 'flex w-full items-center gap-3 py-2.5 text-left';
  const body = (
    <>
      <span className="flex w-8 shrink-0 justify-center">{icon}</span>
      <span className="min-w-0">
        <b className="t-name block">{title}</b>
        <span className="block text-body text-secondary">{detail}</span>
      </span>
    </>
  );
  return (
    <li className="flex min-h-[64px] border-t border-hairline first:border-t-0">
      {onClick
        ? <button type="button" onClick={onClick} aria-haspopup="dialog" className={`${line} active:opacity-60`}>{body}</button>
        : <div className={line}>{body}</div>}
    </li>
  );
}
