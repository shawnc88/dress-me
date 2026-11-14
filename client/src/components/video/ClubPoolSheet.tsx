/**
 * ClubPoolSheet — the fan club raising one big gift together, in the room.
 *
 * The signature is the double ring: the outer ember hairline is TIME, the inner
 * molten band is THREADS, and the contributors dock on the filled arc at the
 * exact angle their chip bought. Nothing here is color-only — "310 / 500" and
 * "0:42" are always on screen, and the live region reads them out loud every
 * ten seconds for anyone who can't see the arc at all.
 *
 * The two rule lines under the CTA are the whole reason a small chip feels
 * safe: falls short → everyone's threads come straight back, and your 50 stay
 * yours on the leaderboard. They are never collapsed or truncated.
 *
 * Contract (BUILD-CONTRACT.md → Club pool): POST /api/pools/:id/chip, sockets
 * pool:progress | pool:fired | pool:refunded. Every failure is a sentence, and
 * a 404 means pools aren't on this server — the sheet closes itself rather
 * than shelving an error.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { RotateCcw, Trophy, X, Zap } from 'lucide-react';
import { GiftGlyph, Portrait } from '@/components/gift/primitives';
import { getGift } from '@/lib/liveEffects/catalog';
import { approxFanUsd } from '@/lib/money';
import {
  chipIn,
  closePool,
  formatPoolClock,
  openPool,
  openerName,
  poolTargetFor,
  poolTimeLeft,
  usePool,
  usePoolConfig,
  type Pool,
} from '@/lib/pools';
import { useAuthStore } from '@/store/authStore';
import { haptic } from '@/utils/native';
import { track } from '@/lib/analytics';

/** Ring geometry — the mockup's 220px viewBox, arcs at r=98 (time) and r=78 (threads). */
const RING = 220;
const R_TIME = 98;
const R_THREADS = 78;
const C_TIME = 2 * Math.PI * R_TIME;
const C_THREADS = 2 * Math.PI * R_THREADS;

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
}

function firstName(name?: string | null): string {
  return (name || '').trim().split(/\s+/)[0] || '';
}

/** Where a contributor docks: the middle of the arc their chip filled. */
function dockPosition(cumulative: number, threads: number, target: number) {
  const mid = target > 0 ? (cumulative + threads / 2) / target : 0;
  const angle = Math.min(1, mid) * 2 * Math.PI - Math.PI / 2;
  return {
    left: RING / 2 + R_THREADS * Math.cos(angle),
    top: RING / 2 + R_THREADS * Math.sin(angle),
  };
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
}: ClubPoolSheetProps) {
  const reduce = useReducedMotion();
  const { pool, available } = usePool(streamId);
  // The minimum chip and the window length are the server's to decide.
  const { minChip: MIN_CHIP, windowMs } = usePoolConfig();
  const myId = useAuthStore((s) => s.user?.id) || '';

  const [amount, setAmount] = useState<number>(50);
  const [custom, setCustom] = useState(false);
  const [customText, setCustomText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [left, setLeft] = useState(() => poolTimeLeft(pool));

  const sheetRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<Element | null>(null);
  const announcedRef = useRef(0);
  const [announcement, setAnnouncement] = useState('');

  const gift = getGift(pool?.giftType || 'crown');
  const target = pool?.target || gift.cost || 0;
  const raised = Math.min(pool?.raised || 0, target);
  const remaining = Math.max(0, target - raised);
  const threadsFrac = target > 0 ? Math.min(1, raised / target) : 0;

  // Contributors in the order they filled the arc, so the docks don't jump
  // when a new chip lands behind an existing one.
  const docks = useMemo(() => {
    if (!pool || target <= 0) return [];
    let cumulative = 0;
    return pool.contributors.slice(0, 6).map((c) => {
      const pos = dockPosition(cumulative, c.threads, target);
      cumulative += c.threads;
      return { ...c, ...pos, you: !!myId && c.userId === myId };
    });
  }, [pool, target, myId]);

  const timeFrac = useMemo(() => {
    if (!pool) return 0;
    // Prefer the server's own window (expiresAt − createdAt); fall back to the
    // spec's 60 s so the hairline drains honestly either way.
    const created = Date.parse(String(pool.createdAt ?? ''));
    const ends = Date.parse(pool.expiresAt);
    const span = Number.isFinite(created) && Number.isFinite(ends) ? ends - created : NaN;
    const total = Number.isFinite(span) && span > 0 ? span : windowMs;
    return Math.max(0, Math.min(1, left / total));
  }, [pool, left, windowMs]);

  const amountFinishes = remaining > 0 && remaining <= (balance ?? Infinity) ? remaining : null;
  const effective = Math.max(MIN_CHIP, Math.min(amount, remaining || amount));
  const short = balance !== null ? Math.max(0, effective - balance) : 0;
  const isOpener =
    !!myId && !!pool?.opener && typeof pool.opener === 'object' &&
    (pool.opener.userId === myId || pool.opener.id === myId);

  /* ── lifecycle ─────────────────────────────────────────────────────────── */

  useEffect(() => {
    if (!open) return;
    triggerRef.current = typeof document !== 'undefined' ? document.activeElement : null;
    setError('');
    setCustom(false);
    setCustomText('');
    const t = setTimeout(() => sheetRef.current?.focus(), 30);
    return () => clearTimeout(t);
  }, [open]);

  const close = useCallback(() => {
    onClose();
    const t = triggerRef.current as HTMLElement | null;
    if (t && typeof t.focus === 'function') setTimeout(() => t.focus(), 0);
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') close(); }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, close]);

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
      `${raised.toLocaleString()} of ${target.toLocaleString()} threads, ${Math.round(left / 1000)} seconds left`,
    );
  }, [open, pool, raised, target, left]);

  // Keep the proposed chip inside what's actually left to raise.
  useEffect(() => {
    if (custom || remaining <= 0) return;
    if (amount > remaining) setAmount(Math.max(MIN_CHIP, remaining));
  }, [custom, remaining, amount, MIN_CHIP]);

  /* ── chip in ───────────────────────────────────────────────────────────── */

  const chip = useCallback(async () => {
    if (!pool || sending) return;
    if (!member) { onJoinClub?.(); return; }
    const threads = effective;
    if (threads < MIN_CHIP) { setError(`The smallest chip is ${MIN_CHIP} Threads.`); return; }
    if (short > 0) { onShort?.(short); close(); return; }

    setSending(true);
    setError('');
    const result = await chipIn(streamId, pool.id, threads);
    setSending(false);

    if (result.ok) {
      haptic(result.fired ? 'heavy' : threads >= 100 ? 'heavy' : 'medium');
      track('pool_chip', { streamId, poolId: pool.id, giftType: pool.giftType, threads });
      // The server returns the balance it actually debited — never guess it.
      if (typeof result.balance === 'number') onBalance?.(result.balance);
      else if (balance !== null) onBalance?.(Math.max(0, balance - threads));
      setCustom(false);
      setCustomText('');
      return;
    }

    if (result.status === 403 && result.code === 'CLUB_REQUIRED') {
      setError('Club members chip in — join the club first.');
      return;
    }
    if (result.status === 402 || result.code === 'INSUFFICIENT_THREADS') {
      const have = typeof result.balance === 'number' ? result.balance : (balance ?? 0);
      const need = typeof result.needed === 'number' ? result.needed : threads;
      if (typeof result.balance === 'number') onBalance?.(result.balance);
      onShort?.(Math.max(1, need - have));
      close();
      return;
    }
    if (result.code === 'SELF_GIFT') { setError("You can't chip into your own pool."); return; }
    if (result.code === 'POOL_CLOSED' || result.code === 'POOL_EXPIRED' || result.status === 409) {
      setError('That pool just closed — nothing was charged.');
      return;
    }
    if (result.status === 400) {
      setError(result.message || 'That chip didn’t go through — nothing was charged.');
      return;
    }
    setError(result.message || 'No connection — nothing was sent.');
  }, [pool, sending, member, onJoinClub, effective, short, onShort, close, streamId, balance, onBalance, MIN_CHIP]);

  const cancelPool = useCallback(async () => {
    if (!pool) return;
    setSending(true);
    const result = await closePool(streamId, pool.id);
    setSending(false);
    if (result.ok) { haptic('light'); close(); return; }
    setError(result.message || "That didn't go through.");
  }, [pool, streamId, close]);

  if (!open || !pool) return null;

  const openedBy = openerName(pool);
  const clubLabel = pool.clubName || (creatorName ? `${firstName(creatorName)}'s club` : 'The club');

  return (
    <AnimatePresence>
      <>
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={close}
          className="fixed inset-0 z-[70] bg-black/75 backdrop-blur-md"
          aria-hidden
        />
        <motion.div
          ref={sheetRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-label={`Club pool for a ${gift.label}`}
          initial={reduce ? { opacity: 0 } : { y: '100%' }}
          animate={reduce ? { opacity: 1 } : { y: 0 }}
          exit={reduce ? { opacity: 0 } : { y: '100%' }}
          transition={reduce ? { duration: 0.15 } : { type: 'spring', damping: 30, stiffness: 300 }}
          className="fixed bottom-0 left-0 right-0 z-[71] rounded-t-[28px] border-t border-white/10 bg-ink-900/95 backdrop-blur-2xl shadow-couture surface-cinema outline-none max-h-[94vh] overflow-y-auto"
        >
          <div className="flex justify-center pt-3 pb-1">
            <div className="h-1 w-10 rounded-full bg-white/20" />
          </div>

          <div
            className="px-5 md:mx-auto md:max-w-xl"
            style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 26px)' }}
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-[20px] font-extrabold tracking-[-0.015em] text-white">Club pool</h2>
                <p className="mt-0.5 truncate text-[12px] text-tertiary">
                  {gift.label} for {firstName(creatorName) || 'the creator'}
                  {openedBy ? ` · started by ${openedBy}` : ''}
                </p>
              </div>
              <button
                onClick={close}
                aria-label="Close the club pool"
                className="flex h-9 w-9 min-h-[44px] min-w-[44px] items-center justify-center rounded-full text-tertiary"
              >
                <span className="flex h-9 w-9 items-center justify-center rounded-full bg-white/[0.06]">
                  <X className="h-4 w-4" />
                </span>
              </button>
            </div>

            {/* ─── The ring: outer = time, inner = threads ─── */}
            <div
              className="relative mx-auto mt-2"
              style={{ width: RING, height: RING }}
              aria-label={`${raised} of ${target} threads, ${Math.round(left / 1000)} seconds left`}
            >
              <svg
                viewBox={`0 0 ${RING} ${RING}`}
                width={RING}
                height={RING}
                className="absolute inset-0"
                style={{ transform: 'rotate(-90deg)' }}
                aria-hidden
              >
                <defs>
                  <linearGradient id="pool-arc" x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0" stopColor="#FFD98E" />
                    <stop offset="1" stopColor="#F5A83C" />
                  </linearGradient>
                  <filter id="pool-arc-glow" x="-20%" y="-20%" width="140%" height="140%">
                    <feGaussianBlur stdDeviation="3" result="b" />
                    <feMerge>
                      <feMergeNode in="b" />
                      <feMergeNode in="SourceGraphic" />
                    </feMerge>
                  </filter>
                </defs>
                {/* time */}
                <circle cx={RING / 2} cy={RING / 2} r={R_TIME} fill="none" stroke="rgba(255,255,255,.07)" strokeWidth={3} />
                <circle
                  cx={RING / 2}
                  cy={RING / 2}
                  r={R_TIME}
                  fill="none"
                  stroke="#FF6A3D"
                  strokeWidth={3}
                  strokeLinecap="round"
                  strokeDasharray={`${(timeFrac * C_TIME).toFixed(1)} ${C_TIME.toFixed(1)}`}
                  opacity={0.9}
                  style={{ transition: reduce ? 'none' : 'stroke-dasharray 250ms linear' }}
                />
                {/* threads */}
                <circle cx={RING / 2} cy={RING / 2} r={R_THREADS} fill="none" stroke="rgba(255,255,255,.08)" strokeWidth={12} />
                <circle
                  cx={RING / 2}
                  cy={RING / 2}
                  r={R_THREADS}
                  fill="none"
                  stroke="url(#pool-arc)"
                  strokeWidth={12}
                  strokeLinecap="round"
                  strokeDasharray={`${(threadsFrac * C_THREADS).toFixed(1)} ${C_THREADS.toFixed(1)}`}
                  filter="url(#pool-arc-glow)"
                  style={{ transition: reduce ? 'none' : 'stroke-dasharray 400ms cubic-bezier(0.22,1,0.36,1)' }}
                />
              </svg>

              {/* Centre — the numbers that are never color-only */}
              <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
                <span className="text-gold-300" style={{ filter: 'drop-shadow(0 0 14px rgba(255,176,32,0.55))' }}>
                  <GiftGlyph id={pool.giftType} className="h-10 w-10" />
                </span>
                <b className="mt-1 text-[28px] font-extrabold leading-none tracking-[-0.03em] tabular-nums text-white">
                  {raised.toLocaleString()}
                  <small className="ml-1 text-[14px] font-bold text-tertiary">/ {target.toLocaleString()}</small>
                </b>
                <span className="mt-1.5 flex items-center gap-1.5 text-[13px] font-extrabold tabular-nums text-brand-400">
                  <i
                    className="h-[7px] w-[7px] rounded-full bg-brand-500"
                    style={{ boxShadow: '0 0 10px #FF6A3D' }}
                    aria-hidden
                  />
                  {formatPoolClock(left)}
                </span>
              </div>

              {/* Contributors docked on the arc they filled */}
              {docks.map((d) => (
                <span
                  key={d.userId}
                  className="absolute flex items-center gap-1"
                  style={{
                    left: d.left,
                    top: d.top,
                    transform: 'translate(-50%, -50%)',
                  }}
                >
                  {d.you && (
                    <b className="whitespace-nowrap rounded-full bg-brand-500 px-1.5 py-px text-[11px] font-extrabold leading-tight text-white">
                      +{d.threads.toLocaleString()} you
                    </b>
                  )}
                  <Portrait
                    src={d.avatarUrl}
                    size={28}
                    accent={d.you ? '#FF6A3D' : '#F5C044'}
                    alt={d.displayName || d.username || 'A club member'}
                    className="shadow-[0_0_0_2px_#0D0B18]"
                  />
                  {!d.you && (
                    <b className="whitespace-nowrap rounded-full bg-ink-900 px-1.5 py-px text-[11px] font-extrabold leading-tight text-gold-300 shadow-[inset_0_0_0_1px_rgba(245,192,68,0.35)]">
                      +{d.threads.toLocaleString()}
                    </b>
                  )}
                </span>
              ))}
            </div>

            {/* Who's in */}
            <p className="mt-1 flex items-center justify-center gap-2 text-[11px] font-semibold text-tertiary">
              <span className="flex -space-x-2" aria-hidden>
                {pool.contributors.slice(0, 4).map((c) => (
                  <Portrait key={c.userId} src={c.avatarUrl} size={22} accent="#F5C044" />
                ))}
              </span>
              {pool.contributors.length} {pool.contributors.length === 1 ? 'fan' : 'fans'} in · one pool at a time
            </p>

            <p role="status" aria-live="polite" className="sr-only">{announcement}</p>

            {/* ─── Chips ─── */}
            {member ? (
              <>
                <div className="mt-3 flex gap-1.5">
                  {CHIPS.map((c) => (
                    <button
                      key={c}
                      onClick={() => { setAmount(c); setCustom(false); haptic('light'); }}
                      aria-pressed={!custom && amount === c}
                      className={`flex min-h-[44px] flex-1 flex-col items-center justify-center rounded-2xl border text-[14px] font-extrabold tabular-nums transition-colors ${
                        !custom && amount === c
                          ? 'border-gold-400/75 bg-gold-400/[0.12] text-gold-200'
                          : 'border-hairline bg-white/[0.05] text-white'
                      }`}
                    >
                      +{c}
                      <small className="mt-0.5 text-[11px] font-medium text-tertiary">{approxFanUsd(c)}</small>
                    </button>
                  ))}
                  {amountFinishes !== null && amountFinishes > MIN_CHIP && (
                    <button
                      onClick={() => { setAmount(amountFinishes); setCustom(false); haptic('medium'); }}
                      aria-pressed={!custom && amount === amountFinishes}
                      className="flex min-h-[44px] flex-1 flex-col items-center justify-center rounded-2xl border border-accent-amber/50 text-[14px] font-extrabold tabular-nums text-white"
                      style={{ background: 'linear-gradient(180deg,rgba(255,176,32,0.18),rgba(255,176,32,0.05))' }}
                    >
                      +{amountFinishes.toLocaleString()}
                      <small className="mt-0.5 text-[11px] font-medium text-accent-amber">finishes it</small>
                    </button>
                  )}
                </div>

                <div className="mt-1.5 flex items-center justify-between px-1 text-[11px] text-tertiary">
                  <span>
                    You have{' '}
                    <b className="font-extrabold tabular-nums text-gold-300">
                      {balance !== null ? balance.toLocaleString() : '—'}
                    </b>
                  </span>
                  <button
                    onClick={() => { setCustom((v) => !v); haptic('light'); }}
                    className="min-h-[44px] font-semibold text-gold-300"
                  >
                    {custom ? 'Use a chip' : 'Custom amount →'}
                  </button>
                </div>

                {custom && (
                  <div className="mt-1 flex items-center gap-2">
                    <label htmlFor="pool-custom" className="sr-only">Custom chip amount in Threads</label>
                    <input
                      id="pool-custom"
                      type="number"
                      inputMode="numeric"
                      min={MIN_CHIP}
                      max={remaining || undefined}
                      value={customText}
                      onChange={(e) => {
                        setCustomText(e.target.value);
                        const n = Math.floor(Number(e.target.value));
                        if (Number.isFinite(n) && n > 0) setAmount(n);
                      }}
                      placeholder={`${MIN_CHIP}–${(remaining || target).toLocaleString()}`}
                      className="min-h-[44px] flex-1 rounded-2xl border border-white/10 bg-white/[0.04] px-3.5 text-[15px] font-bold tabular-nums text-white placeholder-white/25 focus:border-gold-400/50 focus:outline-none"
                    />
                    <span className="text-[12px] text-tertiary">{approxFanUsd(effective)}</span>
                  </div>
                )}
              </>
            ) : (
              <div className="mt-3 rounded-2xl border border-brand-400/25 bg-brand-500/[0.08] px-3.5 py-3 text-center">
                <p className="text-[13px] font-bold text-white">
                  {eligible ? 'Join the club to chip in' : 'Club members chip into pools'}
                </p>
                <p className="mt-0.5 text-[11px] text-tertiary">
                  {eligible
                    ? 'One tap — your gifts already earned it.'
                    : `Send ${firstName(creatorName) || 'this creator'} a few gifts and the club opens up.`}
                </p>
              </div>
            )}

            {error && (
              <p role="status" className="mt-2.5 rounded-xl bg-white/[0.06] py-2 text-center text-[12px] font-semibold text-primary">
                {error}
              </p>
            )}

            {/* ─── CTA ─── */}
            {member ? (
              <motion.button
                whileTap={reduce ? undefined : { scale: 0.97 }}
                onClick={chip}
                disabled={sending || left <= 0}
                className="glimmer btn-couture no-select mt-3 flex w-full min-h-[52px] items-center justify-center gap-2 overflow-hidden text-[15px] disabled:opacity-60"
              >
                {sending ? (
                  <span className="h-5 w-5 animate-spin rounded-full border-2 border-current border-t-transparent" />
                ) : (
                  <>
                    <Zap className="h-[18px] w-[18px]" aria-hidden />
                    Chip in {effective.toLocaleString()}
                    <span className="font-bold opacity-75">· {approxFanUsd(effective)}</span>
                  </>
                )}
              </motion.button>
            ) : eligible ? (
              <motion.button
                whileTap={reduce ? undefined : { scale: 0.97 }}
                onClick={() => onJoinClub?.()}
                disabled={joiningClub}
                className="no-select mt-3 flex w-full min-h-[52px] items-center justify-center gap-1.5 rounded-full border border-brand-400/50 bg-brand-500/20 text-[14px] font-bold text-brand-200 disabled:opacity-50"
              >
                <Zap className="h-4 w-4" aria-hidden />
                {joiningClub ? 'Joining…' : 'Join the club'}
              </motion.button>
            ) : null}

            {/* ─── The two promises ─── */}
            <div className="mt-3 flex flex-col gap-1.5">
              <p className="flex items-start gap-2 text-[11px] leading-[1.4] text-tertiary">
                <RotateCcw className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
                <span>
                  <b className="font-bold text-secondary">Falls short at 0:00?</b> Everyone&apos;s threads come
                  straight back. No partial {gift.label}, no loss.
                </span>
              </p>
              <p className="flex items-start gap-2 text-[11px] leading-[1.4] text-tertiary">
                <Trophy className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
                <span>
                  <b className="font-bold text-secondary">Your {effective.toLocaleString()} count as yours</b> on the
                  leaderboard and your level. {clubLabel} gets the banner.
                </span>
              </p>
            </div>

            {isOpener && (
              <button
                onClick={cancelPool}
                disabled={sending}
                className="mt-2 w-full min-h-[44px] text-[12px] font-medium text-tertiary disabled:opacity-50"
              >
                Cancel the pool · everyone is refunded
              </button>
            )}
          </div>
        </motion.div>
      </>
    </AnimatePresence>
  );
}

/* ─────────────────────────────────────────────────────────────────────────────
 * ClubPoolOpener — the three gifts a club can raise together, and the one
 * decision the opener makes on everyone else's behalf.
 *
 * "Send what we raise" ships OFF (spec Decision 3): the full-refund promise is
 * what makes a 25-Thread chip safe, so the opener has to deliberately trade it
 * away. Halo pools need a Plus opener — the gift is sent in the club's name but
 * the entitlement is the opener's, and the server is the authority (403).
 * ──────────────────────────────────────────────────────────────────────────── */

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
  const reduce = useReducedMotion();
  // The ladder (crown 500 / halo 750 / diamond 1,000) is the server's.
  const config = usePoolConfig();
  const [giftType, setGiftType] = useState<string>('crown');
  const [sendPartial, setSendPartial] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const triggerRef = useRef<Element | null>(null);

  useEffect(() => {
    if (!open) return;
    triggerRef.current = typeof document !== 'undefined' ? document.activeElement : null;
    setError('');
    setSendPartial(false);
  }, [open]);

  const close = useCallback(() => {
    onClose();
    const t = triggerRef.current as HTMLElement | null;
    if (t && typeof t.focus === 'function') setTimeout(() => t.focus(), 0);
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') close(); }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, close]);

  const options = useMemo(
    () =>
      POOL_GIFT_IDS.map((id) => getGift(id)).filter((g) => !(g.plusOnly && !plus && !plusOffered)),
    [plus, plusOffered],
  );
  const chosen = getGift(giftType);
  const targetOf = (id: string) => poolTargetFor(config, id) || getGift(id).cost;
  const chosenTarget = targetOf(giftType);
  const haloLocked = !!chosen.plusOnly && !plus;

  async function submit() {
    if (working) return;
    if (haloLocked) { onPlusNeeded?.(); return; }
    setWorking(true);
    setError('');
    const result = await openPool({ streamId, giftType, sendPartial });
    setWorking(false);
    if (result.ok) {
      haptic('heavy');
      track('pool_opened', { streamId, giftType, sendPartial });
      onOpened?.(result.pool);
      close();
      return;
    }
    if (result.status === 403 && result.code === 'PLUS_REQUIRED') { onPlusNeeded?.(); return; }
    if (result.status === 403 && result.code === 'CLUB_REQUIRED') {
      setError('Only club members can open a pool.');
      return;
    }
    if (result.status === 409 || result.code === 'POOL_OPEN') {
      setError("There's already a pool running — one at a time.");
      return;
    }
    if (result.status === 429 || result.code === 'POOL_COOLDOWN') {
      setError('The last pool just ended — give it two minutes.');
      return;
    }
    if (result.code === 'SELF_GIFT') { setError("You can't open a pool in your own room."); return; }
    setError(result.message || 'That didn’t open — nothing was charged.');
  }

  if (!open) return null;

  return (
    <>
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        onClick={close}
        className="fixed inset-0 z-[70] bg-black/75 backdrop-blur-md"
        aria-hidden
      />
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="Open a club pool"
        initial={reduce ? { opacity: 0 } : { y: '100%' }}
        animate={reduce ? { opacity: 1 } : { y: 0 }}
        transition={reduce ? { duration: 0.15 } : { type: 'spring', damping: 30, stiffness: 300 }}
        className="fixed bottom-0 left-0 right-0 z-[71] rounded-t-[28px] border-t border-white/10 bg-ink-900/95 backdrop-blur-2xl shadow-couture surface-cinema max-h-[92vh] overflow-y-auto"
      >
        <div className="flex justify-center pt-3 pb-1">
          <div className="h-1 w-10 rounded-full bg-white/20" />
        </div>
        <div
          className="px-5 md:mx-auto md:max-w-xl"
          style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 26px)' }}
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-[20px] font-extrabold tracking-[-0.015em] text-white">Open a club pool</h2>
              <p className="mt-0.5 text-[12px] text-tertiary">
                60 seconds, everyone chips in, {firstName(creatorName) || 'the creator'} gets one big gift.
              </p>
            </div>
            <button
              onClick={close}
              aria-label="Close"
              className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full text-tertiary"
            >
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-white/[0.06]">
                <X className="h-4 w-4" />
              </span>
            </button>
          </div>

          <div className="mt-3 flex gap-2">
            {options.map((g) => {
              const locked = !!g.plusOnly && !plus;
              const on = giftType === g.id;
              return (
                <button
                  key={g.id}
                  onClick={() => { setGiftType(g.id); haptic('light'); }}
                  aria-pressed={on}
                  aria-label={
                    locked
                      ? `${g.label} pool, ${targetOf(g.id)} threads — Be With Me Plus members only`
                      : `${g.label} pool, ${targetOf(g.id)} threads, about ${approxFanUsd(targetOf(g.id))}`
                  }
                  className={`relative flex min-h-[86px] flex-1 flex-col items-center justify-center rounded-2xl border px-1 pt-3 pb-2 transition-colors ${
                    on
                      ? g.plusOnly
                        ? 'border-gold-400/80 bg-gold-400/[0.14] shadow-gold-sm'
                        : 'border-white/25 bg-white/[0.08]'
                      : g.plusOnly
                        ? 'border-gold-400/35 bg-gold-400/[0.06]'
                        : 'border-hairline bg-white/[0.03]'
                  } ${locked ? 'opacity-[0.55]' : ''}`}
                >
                  {g.plusOnly && (
                    <span className="absolute -top-2 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full border border-gold-400/60 bg-charcoal px-2 py-0.5 text-[11px] font-extrabold leading-none text-gold-300">
                      Plus
                    </span>
                  )}
                  <span className="text-gold-300" aria-hidden>
                    <GiftGlyph id={g.id} className="h-7 w-7" />
                  </span>
                  <b className="mt-1.5 text-[13px] font-bold text-white">{g.label}</b>
                  <span className="text-[13px] font-extrabold tabular-nums text-gold-300">
                    {targetOf(g.id).toLocaleString()}
                  </span>
                  <small className="text-[11px] text-tertiary">{approxFanUsd(targetOf(g.id))}</small>
                </button>
              );
            })}
          </div>

          {/* The one decision that trades the refund promise away */}
          <div className="mt-3 flex items-start justify-between gap-3 rounded-2xl border border-hairline bg-white/[0.03] px-3.5 py-3">
            <div className="min-w-0">
              <b className="block text-[13px] font-bold text-white">Send what we raise</b>
              <span className="mt-0.5 block text-[11px] leading-[1.4] text-tertiary">
                Off: fall short and everyone gets their threads back. On: we send the biggest gift that fits and
                refund the rest.
              </span>
            </div>
            <button
              role="switch"
              aria-checked={sendPartial}
              aria-label="Send what we raise if the pool falls short"
              onClick={() => { setSendPartial((v) => !v); haptic('light'); }}
              className="relative mt-0.5 h-[26px] w-[42px] shrink-0 rounded-full transition-colors"
              style={{ background: sendPartial ? '#F5C044' : 'rgba(255,255,255,0.12)' }}
            >
              <span
                className="absolute top-[3px] h-5 w-5 rounded-full transition-all"
                style={{ left: sendPartial ? 19 : 3, background: sendPartial ? '#2A1804' : '#fff' }}
              />
            </button>
          </div>

          {error && (
            <p role="status" className="mt-2.5 rounded-xl bg-white/[0.06] py-2 text-center text-[12px] font-semibold text-primary">
              {error}
            </p>
          )}

          <motion.button
            whileTap={reduce ? undefined : { scale: 0.97 }}
            onClick={submit}
            disabled={working}
            className="glimmer btn-couture no-select mt-3 flex w-full min-h-[52px] items-center justify-center gap-2 overflow-hidden text-[15px] disabled:opacity-60"
          >
            {working ? (
              <span className="h-5 w-5 animate-spin rounded-full border-2 border-current border-t-transparent" />
            ) : haloLocked ? (
              'Halo pools are a Plus thing'
            ) : (
              <>
                <Zap className="h-[18px] w-[18px]" aria-hidden />
                Open the pool · {chosen.label} {chosenTarget.toLocaleString()}
              </>
            )}
          </motion.button>
          <p className="mt-2 text-center text-[11px] leading-[1.45] text-tertiary">
            You don&apos;t pay the {chosenTarget.toLocaleString()} — the club raises it together. Your own chip
            counts as yours on the leaderboard.
          </p>
        </div>
      </motion.div>
    </>
  );
}
