import dynamic from 'next/dynamic';
import Head from 'next/head';
import { useRouter } from 'next/router';
import { useCallback, useEffect, useId, useState } from 'react';
import { EarningsBreakdown } from '@/components/creator/EarningsBreakdown';
import { IdCheckNote, IdCheckSheet, needsSupport, payoutDraft, useIdCheck, type IdCheck } from '@/components/creator/PayoutIdCheck';
import { Layout } from '@/components/layout/Layout';
import { useGiftTable } from '@/components/studio/useGiftTable';
import { EmptyLine } from '@/components/ui/EmptyLine';
import { GlassBottomSheet } from '@/components/ui/GlassBottomSheet';
import { StatRow, type Stat } from '@/components/ui/LiveStreamMetrics';
import { Row } from '@/components/ui/Row';
import { currencyAmount } from '@/lib/currency';
import { moneyOf } from '@/lib/creatorMoney';
import { personHue } from '@/lib/hue';
import { CREATOR_PAYOUT_RATE, GIFT_HOLD_DAYS, dollars } from '@/lib/money';
import { apiFetch } from '@/utils/api';
import { getStoredUser } from '@/utils/authUser';

const CountUp = dynamic(() => import('@/components/studio/CountUp'), { ssr: false });

interface ShowMoney { streamId: string; title: string; giftCount: number; netCents: number; startedAt: string | null }
interface Payouts {
  requests: {
    id: string; amountCents: number; method: string; status: 'PENDING' | 'PAID' | 'REJECTED';
    reference: string | null; note: string | null; createdAt: string; paidAt: string | null;
  }[];
  savedMethod: string | null;
  savedHandle: string | null;
  balance: number;
  payoutRate: number;
  /** Gifts wait out a hold before they can be withdrawn. Optional: an older
   *  server may not send these. */
  heldThreads?: number;
  nextClearAt?: string | null;
  holdDays?: number;
  /** Every payout ever marked paid; `requests` is only the recent ones. */
  paidOutCents?: number;
  /** Only while creators are asked for ID before they are paid. */
  idCheck?: IdCheck;
}

// Shawn sets this in Vercel the day he commits to a run date. Until then the
// page says how payouts actually work and promises no date.
const FIRST_PAYOUT_DATE = process.env.NEXT_PUBLIC_FIRST_PAYOUT_DATE;
const MINIMUM = 10;

const METHODS = [
  { id: 'wise', label: 'Wise', hint: 'Wise account email' },
  { id: 'payoneer', label: 'Payoneer', hint: 'Payoneer account email' },
  { id: 'bank', label: 'Bank', hint: 'IBAN or account number, and bank name' },
] as const;

const day = (iso: string) => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date(iso));
const usd = (cents: number) => dollars(cents / 100);

export default function EarningsPage() {
  const router = useRouter();
  const id = useId();
  const [earned, setEarned] = useState<{ total: number; shows: ShowMoney[] } | 'failed'>();
  const [payouts, setPayouts] = useState<Payouts | 'failed'>();
  const [creatorId, setCreatorId] = useState('');
  const [open, setOpen] = useState<ShowMoney | null>(null);
  const [method, setMethod] = useState<string>('wise');
  const [handle, setHandle] = useState('');
  const [requesting, setRequesting] = useState(false);
  const [payoutError, setPayoutError] = useState('');
  const [payoutOk, setPayoutOk] = useState(false);
  const [asking, setAsking] = useState(false);
  const table = useGiftTable(true, false);
  const [counting, setCounting] = useState<'never' | 'open' | 'shut'>('never');

  const loadPayouts = useCallback(() => apiFetch<Payouts>('/api/threads/payouts')
    .then((d) => {
      setPayouts(d);
      if (d.savedMethod) setMethod(d.savedMethod);
      if (d.savedHandle) setHandle(d.savedHandle);
      const draft = d.idCheck && payoutDraft.read(); // back from Stripe
      if (draft) { setMethod(draft.method); setHandle(draft.handle); }
    })
    .catch(() => setPayouts('failed')), []);

  // Back in the app: the page reads again together with its gift table. What is typed in the form stays.
  useEffect(() => {
    const back = () => {
      if (!document.hidden && localStorage.getItem('token')) apiFetch<Payouts>('/api/threads/payouts').then(setPayouts).catch(() => {});
    };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, []);

  const load = useCallback(() => {
    if (!localStorage.getItem('token')) { router.push('/auth/login'); return; }
    setEarned(undefined); setPayouts(undefined);
    apiFetch('/api/engagement/earnings-summary')
      .then((d) => setEarned({ total: Number(d.summary?.totalNetUsd) || 0, shows: d.streams || [] }))
      .catch(() => setEarned('failed'));
    apiFetch('/api/creators/me').then((d) => setCreatorId(d.creator.id)).catch(() => {});
    loadPayouts();
  }, [router, loadPayouts]);
  useEffect(() => { load(); }, [load]);

  const p = payouts && payouts !== 'failed' ? payouts : null;
  const setIdCheck = (idCheck?: IdCheck) => setPayouts((now) => (now && now !== 'failed' ? { ...now, idCheck } : now));
  useIdCheck(p?.idCheck, setIdCheck);
  // The gift table's money when there is any, so this page and Count my money can never differ.
  const now = table.data && table.data !== 'failed' ? table.data.money : p;
  // The server caps a payout at balance − held, so "Available" shows the same
  // number the button will actually honour.
  const money = moneyOf({ balance: now?.balance ?? 0, heldThreads: now?.heldThreads, payoutRate: now?.payoutRate || CREATOR_PAYOUT_RATE });
  const holdDays = p?.holdDays ?? GIFT_HOLD_DAYS;
  const available = money.available / money.rate;
  const pending = p?.requests.find((r) => r.status === 'PENDING');
  const paidCents = p?.paidOutCents ?? (p?.requests ?? []).filter((r) => r.status === 'PAID').reduce((n, r) => n + r.amountCents, 0);
  const enough = available >= MINIMUM;
  const hint = METHODS.find((m) => m.id === method)?.hint || '';

  function requestPayout() {
    if (requesting) return;
    // JS-side validation only, never `required` attrs (WKWebView bubble rule).
    setPayoutError('');
    if (handle.trim().length < 3) { setPayoutError(`Fill in your ${hint} first.`); return; }
    setRequesting(true);
    apiFetch('/api/threads/request-payout', { method: 'POST', body: JSON.stringify({ method, handle: handle.trim() }) })
      .then(() => { setPayoutOk(true); payoutDraft.clear(); table.load(); return loadPayouts(); })
      .catch((e) => {
        if (e?.code === 'ID_CHECK_NEEDED') return askForId();
        setPayoutError(e?.statusCode && e.statusCode < 500 ? e.message : "Your request didn't go through. Try again.");
      })
      .finally(() => setRequesting(false));
  }

  /** The server wants an ID check first. Nothing was taken from the balance. */
  async function askForId() {
    payoutDraft.save({ method, handle: handle.trim() });
    const now = await apiFetch<Payouts>('/api/threads/payouts').catch(() => null);
    if (now) setPayouts(now);
    const state = now?.idCheck?.state;
    if (!state || state === 'needed' || state === 'open' || state === 'failed') setAsking(true);
  }

  const stats: Stat[] = [
    ...(earned && earned !== 'failed' ? [{ label: 'Earned', value: dollars(earned.total) }] : []),
    ...(paidCents > 0 ? [{ label: 'Paid out', value: usd(paidCents) }] : []),
  ];
  const paidShows = earned && earned !== 'failed' ? earned.shows.filter((s) => s.netCents > 0) : [];

  if (payouts === 'failed' && earned === 'failed') {
    return (
      <Layout title="Earnings">
        <Head><title>Earnings - Be With Me</title></Head>
        <div className="mx-auto max-w-[630px] px-4">
          <EmptyLine title="Can't load your earnings" detail="Check your connection and try again. Your money is safe." action={{ label: 'Try again', onClick: load, gold: true }} />
        </div>
      </Layout>
    );
  }

  return (
    <Layout title="Earnings">
      <Head><title>Earnings - Be With Me</title></Head>
      <div className="mx-auto max-w-[630px] px-4">
        <section aria-label="Available" data-hue="green" className="on-field -mx-4 rounded-b-[28px] px-4 pb-5 pt-5">
          {payouts === 'failed' ? (
            <EmptyLine title="Can't load your balance" action={{ label: 'Try again', onClick: () => { setPayouts(undefined); loadPayouts(); } }} />
          ) : !p ? (
            <div role="status" aria-label="Loading" className="h-[104px]" />
          ) : (
            <>
              <p className="t-show break-words text-[clamp(64px,21vw,92px)] tabular-nums">{dollars(money.availableUsd)}</p>
              <p className="mt-4 t-h2">Available</p>
              {!enough && (
                <>
                  <div role="progressbar" aria-label="Progress to the $10 minimum" aria-valuemin={0} aria-valuemax={MINIMUM} aria-valuenow={Number(available.toFixed(2))}
                    className="mt-4 h-2 overflow-hidden rounded-full bg-[#07060E]">
                    <div className="h-full rounded-full bg-[rgb(var(--fg))]" style={{ width: `${(available / MINIMUM) * 100}%` }} />
                  </div>
                  <p className="mt-2.5 text-body text-secondary">${(MINIMUM - available).toFixed(2)} more and you can be paid. The minimum is $10.</p>
                </>
              )}
              {money.held > 0 && (
                <p className="mt-2 text-body"><b className="font-semibold">On hold {dollars(money.heldUsd)}.</b>{now?.nextClearAt ? ` The next gifts clear ${day(now.nextClearAt)}.` : ''}</p>
              )}
              <button type="button" onClick={() => setCounting('open')} className="q-btn q-btn-quiet q-btn-lg mt-4 w-full">Count my money</button>
            </>
          )}
        </section>

        {pending ? (
          <p role="status" className="mt-5 rounded-2xl bg-ink-900 p-4 text-body">{usd(pending.amountCents)} is on its way. You asked for it on {day(pending.createdAt)}, and we send payouts by hand.</p>
        ) : p && enough && (
          <section aria-label="Get paid" className="mt-7">
            <h2 className="t-h2">Get paid</h2>
            <p className="mt-1 text-body text-secondary">
              {FIRST_PAYOUT_DATE ? `The next payouts go out ${FIRST_PAYOUT_DATE}. ` : ''}We send payouts by hand, through Wise, Payoneer or your bank.
            </p>
            {needsSupport(p.idCheck) ? <IdCheckNote check={p.idCheck!} back={false} /> : (<>
            <div role="group" aria-label="How" className="mt-4 flex gap-2">
              {METHODS.map((m) => (
                <button key={m.id} type="button" aria-pressed={method === m.id} onClick={() => { setMethod(m.id); setPayoutError(''); }}
                  className={`min-h-[44px] flex-1 rounded-full text-body font-medium active:opacity-60 ${method === m.id ? 'bg-[rgb(var(--fg))] text-ground' : 'bg-ink-900'}`}>
                  {m.label}
                </button>
              ))}
            </div>
            <label htmlFor={`${id}-h`} className="t-name block pb-2 pt-5">{hint}</label>
            <input id={`${id}-h`} value={handle} onChange={(e) => { setHandle(e.target.value); setPayoutError(''); }}
              inputMode={method === 'bank' ? 'text' : 'email'} autoCapitalize="none" autoComplete="off"
              aria-invalid={payoutError ? true : undefined} aria-describedby={payoutError ? `${id}-e` : undefined} className="input-field" />
            {payoutError && <p id={`${id}-e`} role="alert" className="pt-2 text-body text-live">{payoutError}</p>}
            {payoutOk && !payoutError && <p role="status" className="pt-2 text-body text-secondary">We have your request. It shows below once it&apos;s paid.</p>}
            {p.idCheck && <IdCheckNote check={p.idCheck} back={!!payoutDraft.read()} />}
            {p.idCheck?.state !== 'processing' && (
              <button type="button" onClick={requestPayout} aria-busy={requesting || undefined} className="q-btn q-btn-gold q-btn-lg mt-4 w-full">
                {requesting ? 'Sending your request' : `Pay me ${dollars(available)}`}
              </button>
            )}
            </>)}
          </section>
        )}

        <StatRow stats={stats} className="pt-8" />
        {earned === 'failed' && <p role="alert" className="pt-7 text-body text-secondary">Can&apos;t load what you earned right now.</p>}

        {(p?.requests.length ?? 0) > 0 && (
          <section aria-label="Payouts" className="pt-8">
            <h2 className="t-h2 pb-1">Payouts</h2>
            {p!.requests.map((r) => (
              <Row key={r.id} title={r.status === 'PAID' ? 'Paid out' : r.status === 'PENDING' ? 'On its way' : 'Not sent'}
                detail={r.status === 'PAID' ? `${r.paidAt ? `${day(r.paidAt)}, ` : ''}${METHODS.find((m) => m.id === r.method)?.label ?? r.method}${r.reference ? `, reference ${r.reference}` : ''}`
                  : r.status === 'PENDING' ? `Asked for on ${day(r.createdAt)}` : r.note || 'It went back to your balance.'}
                value={usd(r.amountCents)} />
            ))}
          </section>
        )}

        {earned && earned !== 'failed' && (
          <section aria-label="Shows" className="pt-8">
            <h2 className="t-h2 pb-1">Shows</h2>
            {!paidShows.length ? (
              <p className="py-3 text-body text-secondary">When someone sends a gift during a show, that show appears here.</p>
            ) : paidShows.map((s) => (
              <Row key={s.streamId} title={s.title || 'Untitled'}
                detail={`${s.startedAt ? `${day(s.startedAt)}, ` : ''}${s.giftCount === 1 ? '1 gift' : `${s.giftCount} gifts`}`}
                value={usd(s.netCents)} onClick={creatorId ? () => setOpen(s) : undefined} />
            ))}
          </section>
        )}

        <p className="pt-7 text-body text-secondary">{currencyAmount(210)} are $1.00 to you, with no fee. New gifts are on hold first and become available {holdDays} days after they&apos;re sent.</p>
      </div>

      {counting !== 'never' && <CountUp open={counting === 'open'} onClose={() => setCounting('shut')} hue={personHue(getStoredUser()?.username)} table={table.data} onRetry={table.retry} onEarnings />}
      <IdCheckSheet open={asking} onClose={() => setAsking(false)} onChange={setIdCheck} />
      <GlassBottomSheet open={!!open} onClose={() => setOpen(null)} title={open?.title || 'This show'} maxHeight="80vh">
        {open && <EarningsBreakdown streamId={open.streamId} creatorId={creatorId} hue={personHue(getStoredUser()?.username)} />}
      </GlassBottomSheet>
    </Layout>
  );
}
