/**
 * The fan club raising one big gift together: how far it is, how long is left,
 * who is in, and a chip of your own. The two promises at the foot are the
 * reason a small chip is safe, so they are always shown in full.
 *
 * POST /api/pools/:id/chip; sockets pool:progress | pool:fired | pool:refunded.
 * Every failure is a sentence. A 404 means this server has no pools, and the
 * sheet closes itself.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { GiftArt } from '@/components/gift/GiftArt';
import { pageRoot } from '@/components/gift/primitives';
import { Face } from '@/components/ui/Face';
import { GlassBottomSheet } from '@/components/ui/GlassBottomSheet';
import { CURRENCY, currencyAmount } from '@/lib/currency';
import { getGift } from '@/lib/liveEffects/catalog';
import { approxFanUsd } from '@/lib/money';
import { firstName } from '@/lib/shows';
import {
  chipIn,
  closePool,
  formatPoolClock,
  openPool,
  openerName,
  poolTargetFor,
  poolTimeLeft,
  refreshPool,
  usePool,
  usePoolConfig,
  type Pool,
} from '@/lib/pools';
import { useSendGuard, type OnSend } from '@/lib/touch/useSendGuard';
import { useAuthStore } from '@/store/authStore';
import { haptic } from '@/utils/native';
import { track } from '@/lib/analytics';

const about = (threads: number) => approxFanUsd(threads).replace('≈', 'about ');

const CHIPS = [25, 50, 100] as const;

export interface ClubPoolSheetProps {
  open: boolean;
  onClose: () => void;
  streamId: string;
  creatorName?: string;
  /** Viewer is a fan-club member — the only people who can chip in. */
  member: boolean;
  /** Viewer has earned the club but hasn't joined — one tap away. */
  eligible: boolean;
  onJoinClub?: () => void;
  joiningClub?: boolean;
  balance: number | null;
  /** Hand a shortfall back to the panel's top-up row. */
  onShort?: (needed: number) => void;
  onBalance?: (balance: number) => void;
  /** Read the balance again, after a chip we could not confirm. */
  onRefreshBalance?: () => Promise<unknown>;
}

export default function ClubPoolSheet({
  open,
  onClose,
  streamId,
  creatorName,
  member,
  eligible,
  onJoinClub,
  joiningClub,
  balance,
  onShort,
  onBalance,
  onRefreshBalance,
}: ClubPoolSheetProps) {
  const { pool, available } = usePool(streamId);
  // The minimum chip and the window length are the server's to decide.
  const { minChip: MIN_CHIP } = usePoolConfig();
  const myId = useAuthStore((s) => s.user?.id) || '';

  const [amount, setAmount] = useState<number>(50);
  const [custom, setCustom] = useState(false);
  const [customText, setCustomText] = useState('');
  // Per pool: a chip we could not confirm is remembered with its id, also after a reload.
  const { guard, view } = useSendGuard(`pool:${pool?.id ?? ''}`);
  const [closing, setClosing] = useState(false);
  const sending = !!view.pending || closing;
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [left, setLeft] = useState(() => poolTimeLeft(pool));

  const announcedRef = useRef(0);
  const [announcement, setAnnouncement] = useState('');

  const gift = getGift(pool?.giftType || 'crown');
  const target = pool?.target || gift.cost || 0;
  const raised = Math.min(pool?.raised || 0, target);
  const remaining = Math.max(0, target - raised);

  const amountFinishes = remaining > 0 && remaining <= (balance ?? Infinity) ? remaining : null;
  const effective = Math.max(MIN_CHIP, Math.min(amount, remaining || amount));
  const short = balance !== null ? Math.max(0, effective - balance) : 0;
  const isOpener =
    !!myId && !!pool?.opener && typeof pool.opener === 'object' &&
    (pool.opener.userId === myId || pool.opener.id === myId);

  /* ── lifecycle ─────────────────────────────────────────────────────────── */

  useEffect(() => {
    if (!open) return;
    setError('');
    setNotice('');
    setCustom(false);
    setCustomText('');
  }, [open]);

  const close = onClose;

  // The pool ended (fired, refunded, or pools aren't on this server) — the
  // room's banner/toast carries the news, so the sheet gets out of the way.
  useEffect(() => {
    if (!open) return;
    if (available === false || (!pool && available !== null)) close();
  }, [open, pool, available, close]);

  // Real countdown on a real expiry.
  useEffect(() => {
    if (!open || !pool) return;
    setLeft(poolTimeLeft(pool));
    const t = setInterval(() => setLeft(poolTimeLeft(pool)), 250);
    return () => clearInterval(t);
  }, [open, pool]);

  // Screen readers get the numbers every 10s, not on every socket tick.
  useEffect(() => {
    if (!open || !pool) return;
    const now = Date.now();
    if (now - announcedRef.current < 10_000) return;
    announcedRef.current = now;
    setAnnouncement(
      `${raised.toLocaleString()} of ${currencyAmount(target)}, ${Math.round(left / 1000)} seconds left`,
    );
  }, [open, pool, raised, target, left]);

  // Keep the proposed chip inside what's actually left to raise.
  useEffect(() => {
    if (custom || remaining <= 0) return;
    if (amount > remaining) setAmount(Math.max(MIN_CHIP, remaining));
  }, [custom, remaining, amount, MIN_CHIP]);

  /* ── chip in ───────────────────────────────────────────────────────────── */

  /** Only the guard calls this. `failed` means the server refused; anything unclear is `unknown`. */
  const performChip: OnSend = async ({ attemptId, total: threads }) => {
    if (!pool) return 'failed';
    setError('');
    setNotice('');
    const mine = (p?: Pool | null) => p?.contributors.find((c) => c.userId === myId)?.threads ?? 0;
    const had = mine(pool);
    const result = await chipIn(streamId, pool.id, threads, attemptId);
    const done = () => { setCustom(false); setCustomText(''); };

    if (result.ok) {
      // The server returns the balance it actually debited — never guess it.
      if (typeof result.balance === 'number') onBalance?.(result.balance);
      else void onRefreshBalance?.();
      done();
      if (result.duplicate) {
        setNotice(`Your ${threads.toLocaleString()} had already gone through, and you paid once.`);
        return 'sent';
      }
      haptic(result.fired || threads >= 100 ? 'heavy' : 'medium');
      track('pool_chip', { streamId, poolId: pool.id, giftType: pool.giftType, threads });
      return 'sent';
    }
    if (result.code === 'UNCONFIRMED') {
      // The room's own list may already show it.
      const [now] = await Promise.all([refreshPool(streamId), onRefreshBalance?.()]);
      if (now?.id !== pool.id || mine(now) < had + threads) return 'unknown';
      done();
      haptic('medium');
      return 'sent';
    }

    if (result.status === 402 || result.code === 'INSUFFICIENT_THREADS') {
      const have = typeof result.balance === 'number' ? result.balance : (balance ?? 0);
      const need = typeof result.needed === 'number' ? result.needed : threads;
      if (typeof result.balance === 'number') onBalance?.(result.balance);
      onShort?.(Math.max(1, need - have));
      close();
    } else if (result.code === 'CLUB_REQUIRED') setError('Join the club first, then chip in.');
    else if (result.code === 'SELF_GIFT') setError("You can't chip in for yourself.");
    else if (result.status === 409) setError('That club gift just ended. Nothing was charged.');
    else setError(result.message || "That didn't go through. Nothing was charged.");
    return 'failed';
  };

  const chip = () => {
    if (!pool || sending) return;
    if (!member) { onJoinClub?.(); return; }
    // Is this the chip we could not confirm? Then send that very one again: it is charged once. The room may
    // have raised so much since that the amount here was cut down; the server cuts the repeat the same way.
    const again = guard.unanswered((q) => q.total === effective || (effective === remaining && q.total > effective));
    if (!again) {
      if (effective < MIN_CHIP) { setError(`The smallest chip is ${currencyAmount(MIN_CHIP)}.`); return; }
      if (short > 0) { onShort?.(short); close(); return; }
    }
    guard.run(again ?? { giftId: 'chip', label: `chip of ${effective.toLocaleString()}`, quantity: 1, total: effective }, performChip);
  };

  const cancelPool = useCallback(async () => {
    if (!pool) return;
    setClosing(true);
    const result = await closePool(streamId, pool.id);
    setClosing(false);
    if (result.ok) { haptic('light'); close(); return; }
    setError(result.message || "That didn't go through.");
  }, [pool, streamId, close]);

  if (!open || !pool) return null;

  const openedBy = openerName(pool);
  const clubLabel = pool.clubName || (creatorName ? `${firstName(creatorName)}'s club` : 'The club');
  const chips = [
    ...CHIPS.map((c) => ({ value: c as number, note: about(c) })),
    ...(amountFinishes !== null && amountFinishes > MIN_CHIP && !(CHIPS as readonly number[]).includes(amountFinishes)
      ? [{ value: amountFinishes, note: 'finishes it' }] : []),
  ];
  const seconds = Math.round(left / 1000);

  return createPortal(
    <div className="relative z-[70]">
      <GlassBottomSheet open onClose={close} title={`${gift.label} from the club`} maxHeight="92vh" locked={sending}>
        {openedBy && <p className="text-body text-secondary">Started by {openedBy}</p>}

        <div className="flex items-center gap-4 pt-2">
          <GiftArt id={pool.giftType} size={88} />
          <div className="min-w-0 flex-1">
            <p className="t-h1 tabular-nums">{raised.toLocaleString()}</p>
            <p className="text-body tabular-nums text-secondary">of {currencyAmount(target)}</p>
          </div>
          <p className="t-name flex-none tabular-nums" aria-label={`${seconds} seconds left`}>{formatPoolClock(left)} left</p>
        </div>
        <div className="mt-3 h-1 overflow-hidden rounded-full bg-ink-800" role="progressbar" aria-valuemin={0} aria-valuemax={target} aria-valuenow={raised} aria-label="Raised so far">
          <div className="h-full bg-[rgb(var(--fg))] transition-[width] duration-200" style={{ width: `${target ? (raised / target) * 100 : 0}%` }} />
        </div>
        <p role="status" aria-live="polite" className="sr-only">{announcement}</p>

        {pool.contributors.length > 0 && (
          <ul aria-label="Who is in" className="scrollbar-hide -mx-4 mt-4 flex gap-3 overflow-x-auto px-4">
            {pool.contributors.map((c) => (
              <li key={c.userId} className="w-[52px] flex-none text-center text-label">
                <Face hueKey={c.username} name={c.displayName || c.username || '?'} src={c.avatarUrl} size={52} />
                <span className="mt-1 block truncate font-medium text-secondary">{c.userId === myId ? 'You' : firstName(c.displayName || c.username || '')}</span>
                <span className="block tabular-nums text-tertiary">{c.threads.toLocaleString()}</span>
              </li>
            ))}
          </ul>
        )}

        {member ? (
          <>
            <div role="radiogroup" aria-label="How much to chip in" className="mt-4 flex gap-2">
              {chips.map((c) => {
                const on = !custom && amount === c.value;
                return (
                  <button
                    key={c.value}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => { setAmount(c.value); setCustom(false); haptic('light'); }}
                    className={`min-h-[60px] min-w-0 flex-1 rounded-2xl active:opacity-60 ${on ? 'bg-ink-800' : ''}`}
                    style={{ boxShadow: on ? 'inset 0 0 0 2px #F5C044' : 'inset 0 0 0 1px var(--border-hairline)' }}
                  >
                    <span className="t-name block tabular-nums">{c.value.toLocaleString()}</span>
                    <span className="block text-label text-secondary">{c.note}</span>
                  </button>
                );
              })}
            </div>
            <div className="flex min-h-[44px] items-center justify-between gap-3 text-body text-secondary">
              <span className="tabular-nums">{balance !== null && `You have ${currencyAmount(balance)}`}</span>
              <button type="button" onClick={() => { setCustom((v) => !v); haptic('light'); }} className="min-h-[44px] font-[650] text-primary">
                {custom ? 'Use a set amount' : 'Other amount'}
              </button>
            </div>
            {custom && (
              <input
                type="number"
                inputMode="numeric"
                min={MIN_CHIP}
                max={remaining || undefined}
                value={customText}
                aria-label={`Amount in ${CURRENCY.many}`}
                onChange={(e) => {
                  setCustomText(e.target.value);
                  const n = Math.floor(Number(e.target.value));
                  if (Number.isFinite(n) && n > 0) setAmount(n);
                }}
                placeholder={`${MIN_CHIP} to ${(remaining || target).toLocaleString()}`}
                className="h-[52px] w-full rounded-2xl bg-ink-800 px-4 text-chat tabular-nums text-primary placeholder:text-tertiary focus:outline-none"
              />
            )}
          </>
        ) : (
          <p className="mt-4 text-body text-secondary">
            {eligible
              ? 'Your gifts have earned you a place in the club. Join it to chip in.'
              : `Only club members chip in. Send ${firstName(creatorName || '') || 'this creator'} a few gifts and you can join.`}
          </p>
        )}

        {error ? <p role="alert" className="pt-2 text-body text-live">{error}</p>
          : view.warning && !sending ? (
            <div role="alert" className="flex items-center gap-2 pt-2 text-body text-live">
              <p className="min-w-0 flex-1">We couldn&apos;t confirm your {view.warning.label}. Check what you have. The same chip again won&apos;t charge you twice.</p>
              <button type="button" onClick={() => guard.dismiss()} aria-label="OK, hide this message" className="q-btn q-btn-sm q-btn-quiet flex-none">OK</button>
            </div>
          ) : notice && <p role="status" className="pt-2 text-body text-secondary">{notice}</p>}

        {member ? (
          <button type="button" onClick={chip} disabled={sending || view.locked || left <= 0} aria-busy={sending || undefined} className="q-btn q-btn-lg q-btn-gold mt-3 w-full">
            {view.pending ? 'Sending' : view.result?.kind === 'sent' && !notice ? <span aria-live="polite">Sent</span> : `Chip in ${effective.toLocaleString()}, ${about(effective)}`}
          </button>
        ) : eligible ? (
          <button type="button" onClick={() => onJoinClub?.()} disabled={joiningClub} className="q-btn q-btn-lg q-btn-gold mt-3 w-full">
            {joiningClub ? 'Joining' : 'Join the club'}
          </button>
        ) : null}

        <p className="mt-3 text-label text-tertiary">
          If it falls short when the time is up, everyone gets their {CURRENCY.many} back.
          {member ? ` Your ${effective.toLocaleString()} count as yours on the leaderboard.` : ''} The gift is sent in the name of {clubLabel}.
        </p>

        {isOpener && (
          <button type="button" onClick={cancelPool} disabled={sending} className="mt-1 min-h-[44px] text-body font-[650] text-secondary disabled:opacity-50">
            Cancel and refund everyone
          </button>
        )}
      </GlassBottomSheet>
    </div>,
    pageRoot(),
  );
}

/**
 * Starting a club gift: which of the three, and whether to send what was raised
 * if it falls short. That switch ships off: the full refund is what makes a
 * small chip safe. A Halo needs a Plus opener, and the server decides (403).
 */
const POOL_GIFT_IDS = ['crown', 'halo', 'diamond'] as const;

export function ClubPoolOpener({
  open,
  onClose,
  streamId,
  creatorName,
  plus,
  plusOffered,
  onPlusNeeded,
  onOpened,
}: {
  open: boolean;
  onClose: () => void;
  streamId: string;
  creatorName?: string;
  /** Viewer is a Plus member — required to open a Halo pool. */
  plus: boolean;
  /** Plus is purchasable here (iOS StoreKit + server flag) — else hide Halo. */
  plusOffered: boolean;
  onPlusNeeded?: () => void;
  onOpened?: (pool: Pool | null) => void;
}) {
  // The ladder (crown 500 / halo 750 / diamond 1,000) is the server's.
  const config = usePoolConfig();
  const [giftType, setGiftType] = useState<string>('crown');
  const [sendPartial, setSendPartial] = useState(false);
  const myId = useAuthStore((s) => s.user?.id) || '';
  const { guard, view } = useSendGuard(`pool-open:${streamId}`);
  const working = !!view.pending;
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setError('');
    setSendPartial(false);
  }, [open]);

  const close = onClose;

  const options = useMemo(
    () =>
      POOL_GIFT_IDS.map((id) => getGift(id)).filter((g) => !(g.plusOnly && !plus && !plusOffered)),
    [plus, plusOffered],
  );
  const chosen = getGift(giftType);
  const targetOf = (id: string) => poolTargetFor(config, id) || getGift(id).cost;
  const chosenTarget = targetOf(giftType);
  const haloLocked = !!chosen.plusOnly && !plus;

  /** Only the guard calls this. A repeat after a lost answer gets the first one back, never a second. */
  const performOpen: OnSend = async ({ attemptId }) => {
    setError('');
    const started = (pool: Pool | null) => { haptic('heavy'); onOpened?.(pool); close(); return 'sent' as const; };
    const result = await openPool({ streamId, giftType, sendPartial, attemptId });
    if (result.ok) {
      if (result.duplicate && result.pool?.status !== 'OPEN') {
        setError('Your first try had started one, and it is over now.');
        return 'sent';
      }
      if (!result.duplicate) track('pool_opened', { streamId, giftType, sendPartial });
      return started(result.pool);
    }
    if (result.code === 'UNCONFIRMED') {
      const now = await refreshPool(streamId);
      const by = now && typeof now.opener === 'object' ? now.opener?.userId ?? now.opener?.id : null;
      return now && by === myId && now.giftType === giftType && !!now.sendPartial === sendPartial ? started(now) : 'unknown';
    }
    if (result.code === 'PLUS_REQUIRED') onPlusNeeded?.();
    else if (result.code === 'CLUB_REQUIRED') setError('Only club members can start one.');
    else if (result.status === 409) setError('One is already running. There can only be one at a time.');
    else if (result.status === 429) setError('The last one just ended. Try again in two minutes.');
    else if (result.code === 'SELF_GIFT') setError("You can't start one in your own room.");
    else setError(result.message || "That didn't start. Nothing was charged.");
    return 'failed';
  };

  function submit() {
    if (haloLocked) { onPlusNeeded?.(); return; }
    guard.run({ giftId: `${giftType}${sendPartial ? '+partial' : ''}`, label: chosen.label, quantity: 1, total: 0 }, performOpen);
  }

  if (!open) return null;

  return createPortal(
    <div className="relative z-[70]">
      <GlassBottomSheet open onClose={close} title="Start a club gift" maxHeight="92vh" locked={working}>
        <p className="text-body text-secondary">
          Everyone chips in for 60 seconds, and {firstName(creatorName || '') || 'the creator'} gets one big gift.
        </p>
        <div role="radiogroup" aria-label="Which gift" className="mt-3 flex gap-2">
          {options.map((g) => {
            const locked = !!g.plusOnly && !plus;
            const on = giftType === g.id;
            return (
              <button
                key={g.id}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => { setGiftType(g.id); haptic('light'); }}
                aria-label={locked ? `${g.label}, for Plus members` : `${g.label}, ${currencyAmount(targetOf(g.id))}, ${about(targetOf(g.id))}`}
                className={`flex min-w-0 flex-1 flex-col items-center rounded-2xl px-1 pb-2.5 pt-2 active:opacity-60 ${on ? 'bg-ink-800' : ''}`}
                style={{ boxShadow: on ? 'inset 0 0 0 2px #F5C044' : undefined }}
              >
                <GiftArt id={g.id} size={72} />
                <span className="mt-1 text-body font-[650]">{g.label}</span>
                <span className="text-label tabular-nums text-secondary">{locked ? 'Plus' : targetOf(g.id).toLocaleString()}</span>
              </button>
            );
          })}
        </div>

        <div className="mt-3 flex items-center gap-3 border-t border-hairline py-3">
          <span className="min-w-0 flex-1">
            <span className="t-name block">Send what we raise</span>
            <span className="block text-body text-secondary">
              {sendPartial
                ? 'If it falls short, the biggest gift that fits is sent and the rest goes back.'
                : 'Off: if it falls short, everyone gets everything back.'}
            </span>
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={sendPartial}
            aria-label="Send what we raise if it falls short"
            onClick={() => { setSendPartial((v) => !v); haptic('light'); }}
            className="flex h-11 w-[52px] flex-none items-center"
          >
            <span className={`flex h-8 w-[52px] items-center rounded-full px-1 transition-colors duration-150 ${sendPartial ? 'bg-[rgb(var(--fg))]' : 'bg-ink-700'}`}>
              <span className={`h-6 w-6 rounded-full transition-transform duration-150 ${sendPartial ? 'translate-x-5 bg-ground' : 'bg-[rgb(var(--fg))]'}`} />
            </span>
          </button>
        </div>

        {(error || (view.warning && !working)) && (
          <p role="alert" className="pb-1 text-body text-live">
            {error || `We couldn't confirm that your ${view.warning!.label} started. Trying again won't start a second one.`}
          </p>
        )}

        <button type="button" onClick={submit} disabled={working} aria-busy={working || undefined} className="q-btn q-btn-lg q-btn-gold mt-1 w-full">
          {working ? 'Starting' : haloLocked ? 'See Plus' : `Start a ${chosen.label}, ${currencyAmount(chosenTarget)}`}
        </button>
        <p className="mt-3 text-label text-tertiary">
          Starting it costs nothing. The club raises the {chosenTarget.toLocaleString()} together.
        </p>
      </GlassBottomSheet>
    </div>,
    pageRoot(),
  );
}
