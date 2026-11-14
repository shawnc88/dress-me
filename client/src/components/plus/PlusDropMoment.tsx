/**
 * PlusDropMoment — the 500 Threads arriving, as a moment instead of a toast.
 *
 * Mounted once in `_app.tsx` because it listens app-wide: lib/plus wires the
 * shared socket's `plus:drop` (room `user:${id}`) and re-broadcasts it as the
 * `bwm:plus-drop` window event, deduped per period in localStorage so a
 * reload can't replay the celebration.
 *
 * The screen asks exactly one question — where are you going to spend it —
 * and answers it with three live rooms and a gold CTA. That is the whole point
 * of the membership: it turns back into gifting.
 *
 * Gold, not money-green: Threads are the gold metal; green is reserved for
 * creator dollars.
 *
 * Choreography (celebration speed, not UI speed): canvas fades up, the number
 * rolls 0→500 in the display face at 160px, the verb rises, the ledger counts
 * the balance before→after, the live row arrives last. Heavy haptic on the
 * number, medium on the ledger. Under reduced motion everything renders at its
 * final value behind a single 200ms fade.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { motion, AnimatePresence } from 'framer-motion';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { NumberRoller } from '@/components/ui/NumberRoller';
import { PortraitSilhouette } from '@/components/plus/PlusGlyphs';
import { PLUS_DROP_EVENT, usePlus, type PlusDropSignal } from '@/lib/plus';
import { haptic } from '@/utils/native';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

interface LiveStream {
  id: string;
  title: string;
  viewerCount: number;
  scheduledFor?: string | null;
  creator?: { user?: { username?: string; displayName?: string; avatarUrl?: string | null } };
}

function reduceMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function dayMonth(iso: string | null | undefined): string {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function firstName(s: LiveStream): string {
  const u = s.creator?.user;
  return (u?.displayName || u?.username || 'their').split(' ')[0];
}

export function PlusDropMoment() {
  const router = useRouter();
  const { data } = usePlus();
  const [drop, setDrop] = useState<PlusDropSignal | null>(null);
  const [live, setLive] = useState<LiveStream[]>([]);
  const [scheduledCount, setScheduledCount] = useState(0);
  const [rolled, setRolled] = useState(0);
  const ctaRef = useRef<HTMLButtonElement | null>(null);
  const still = reduceMotion();

  const close = useCallback(() => setDrop(null), []);

  // ─── The signal ───
  useEffect(() => {
    function onDrop(e: Event) {
      const detail = (e as CustomEvent<PlusDropSignal>).detail;
      if (!detail) return;
      setDrop(detail);
    }
    window.addEventListener(PLUS_DROP_EVENT, onDrop);
    return () => window.removeEventListener(PLUS_DROP_EVENT, onDrop);
  }, []);

  // ─── Choreography + the rooms to spend it in ───
  useEffect(() => {
    if (!drop) return;

    haptic('heavy');
    const timers: ReturnType<typeof setTimeout>[] = [];
    if (still) {
      setRolled(drop.threads);
    } else {
      // The roller animates from its previous value, so hand it the target
      // one tick after mount (300ms in, per the spec's 300–1400ms window).
      timers.push(setTimeout(() => setRolled(drop.threads), 300));
      timers.push(setTimeout(() => haptic('medium'), 1700));
    }

    let alive = true;
    fetch(`${API_URL}/api/streams?status=LIVE&limit=20`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!alive || !d?.streams) return;
        setLive(
          [...(d.streams as LiveStream[])]
            .sort((a, b) => (b.viewerCount || 0) - (a.viewerCount || 0))
            .slice(0, 3),
        );
      })
      .catch(() => {});

    return () => {
      alive = false;
      timers.forEach(clearTimeout);
    };
  }, [drop, still]);

  // Only asked for when nobody is live — the empty state needs a real number.
  useEffect(() => {
    if (!drop || live.length > 0) return;
    let alive = true;
    fetch(`${API_URL}/api/streams?status=SCHEDULED&limit=10`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!alive || !d?.streams) return;
        const dayOut = Date.now() + 24 * 60 * 60 * 1000;
        setScheduledCount(
          (d.streams as LiveStream[]).filter((s) => s.scheduledFor && new Date(s.scheduledFor).getTime() < dayOut)
            .length,
        );
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [drop, live.length]);

  useEffect(() => {
    if (!drop) return;
    const t = setTimeout(() => ctaRef.current?.focus(), still ? 200 : 2400);
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') close();
    }
    window.addEventListener('keydown', onKey);
    return () => {
      clearTimeout(t);
      window.removeEventListener('keydown', onKey);
    };
  }, [drop, still, close]);

  const top = live[0];
  const balanceAfter = drop?.balance ?? null;
  const balanceBefore = balanceAfter !== null && drop ? balanceAfter - drop.threads : null;

  const jump = useCallback(() => {
    if (!top) {
      close();
      router.push('/?tab=live');
      return;
    }
    haptic('medium');
    close();
    router.push(`/stream/${top.id}`);
  }, [top, close, router]);

  return (
    <AnimatePresence>
      {drop && (
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label={`Your Plus drop — ${drop.threads} Threads landed`}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: still ? 0.2 : 0.3 }}
          className="fixed inset-0 z-[95] overflow-y-auto surface-cinema grain"
          style={{
            background:
              'radial-gradient(80% 45% at 50% 22%, rgba(245,192,68,0.3) 0%, rgba(245,192,68,0.08) 40%, transparent 70%),' +
              'radial-gradient(60% 40% at 50% 100%, rgba(124,92,255,0.18), transparent 70%),' +
              'linear-gradient(180deg, #0E0B1A, #07060E 70%)',
          }}
        >
          {/* Two concentric hairline rings behind the number — the only
              ornament on the screen, and it echoes the Halo. */}
          <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden>
            <div
              className="absolute left-1/2 top-[27%] -translate-x-1/2 -translate-y-1/2 w-[300px] h-[300px] rounded-full"
              style={{ border: '1px solid rgba(245,192,68,0.22)', boxShadow: 'inset 0 0 60px rgba(245,192,68,0.18)' }}
            />
            <div
              className="absolute left-1/2 top-[27%] -translate-x-1/2 -translate-y-1/2 w-[420px] h-[420px] rounded-full"
              style={{ border: '1px solid rgba(245,192,68,0.1)' }}
            />
          </div>

          {/* NOTE: .safe-area-* utilities set padding on the same sides as
              Tailwind's p-* and win the cascade, so combining them silently
              drops the gutter (0px insets on web = flush to the edge). Padding
              is written once here, with the inset folded in. */}
          <div
            className="relative min-h-full flex flex-col items-center text-center"
            style={{
              paddingTop: 'calc(env(safe-area-inset-top, 0px) + 72px)',
              paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 24px)',
              paddingLeft: 'calc(env(safe-area-inset-left, 0px) + 20px)',
              paddingRight: 'calc(env(safe-area-inset-right, 0px) + 20px)',
            }}
          >
            <span className="text-[11px] font-semibold uppercase tracking-[0.18em] text-gold-400">
              Your Plus drop · {new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
            </span>

            <div
              className="font-plus text-plus-gold mt-2.5 tabular-nums"
              style={{
                fontSize: 'clamp(104px, 40vw, 160px)',
                letterSpacing: '-0.045em',
                filter: 'drop-shadow(0 12px 40px rgba(245,192,68,0.35))',
              }}
            >
              <NumberRoller value={rolled} stiffness={60} damping={20} />
            </div>

            <motion.p
              initial={still ? false : { opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: still ? 0 : 1.4, duration: 0.4 }}
              className="text-[26px] font-bold tracking-[-0.02em] text-white mt-0.5"
            >
              Threads landed.
            </motion.p>

            {balanceAfter !== null && balanceBefore !== null && (
              <motion.div
                initial={still ? false : { opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: still ? 0 : 1.7, duration: 0.4 }}
                className="flex items-center gap-2.5 mt-4 h-11 px-4 rounded-full bg-white/[0.05] border border-white/10 text-[13px] text-tertiary"
              >
                <span>Balance</span>
                <b className="text-secondary font-bold tabular-nums text-[15px]">{balanceBefore.toLocaleString()}</b>
                <i className="not-italic text-gold-400">→</i>
                <b className="text-white font-bold tabular-nums text-[17px]">{balanceAfter.toLocaleString()}</b>
              </motion.div>
            )}

            <p className="text-sm text-secondary mt-3.5">A Crown. Or ten Stars. Or fifty Roses.</p>

            {/* Where to spend it */}
            <motion.div
              initial={still ? false : { opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: still ? 0 : 2, duration: 0.45 }}
              className="w-full mt-5 text-left"
            >
              {live.length > 0 ? (
                <>
                  <span className="block text-[11px] font-semibold uppercase tracking-[0.18em] text-tertiary">
                    Live right now
                  </span>
                  <div className="flex gap-2.5 mt-2.5">
                    {live.map((s) => (
                      <Link
                        key={s.id}
                        href={`/stream/${s.id}`}
                        onClick={close}
                        className="relative flex-1 min-w-0 rounded-[18px] overflow-hidden aspect-[3/4] flex flex-col justify-end p-2.5"
                      >
                        <PortraitSilhouette
                          avatarUrl={s.creator?.user?.avatarUrl}
                          name={s.creator?.user?.displayName || s.creator?.user?.username}
                        />
                        <div
                          className="absolute inset-0"
                          style={{ background: 'linear-gradient(0deg, rgba(7,6,14,0.9) 0%, rgba(7,6,14,0.2) 55%, transparent)' }}
                          aria-hidden
                        />
                        <span className="absolute top-2 left-2 inline-flex items-center h-[18px] px-1.5 rounded-full bg-live text-white text-[11px] font-extrabold tracking-[0.1em]">
                          Live
                        </span>
                        <b className="relative text-[13px] font-bold leading-[1.1] text-white truncate">
                          {s.creator?.user?.displayName || s.creator?.user?.username || s.title}
                        </b>
                        <small className="relative block text-[11px] text-secondary mt-0.5 tabular-nums">
                          {(s.viewerCount || 0).toLocaleString()} watching
                        </small>
                      </Link>
                    ))}
                  </div>
                </>
              ) : (
                <p className="text-sm text-secondary">
                  Nobody&apos;s live right now
                  {scheduledCount > 0
                    ? ` — ${scheduledCount} show${scheduledCount === 1 ? '' : 's'} tonight.`
                    : '. Your Threads will keep.'}
                </p>
              )}
            </motion.div>

            <motion.button
              ref={ctaRef}
              initial={still ? false : { opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: still ? 0 : 2.15, duration: 0.45 }}
              whileTap={{ scale: 0.97 }}
              onClick={jump}
              className="glimmer overflow-hidden btn-couture w-full min-h-[52px] mt-4 text-base flex items-center justify-center gap-2 no-select"
            >
              {top ? `Jump into ${firstName(top)}'s room` : "See tonight's lineup"}
              <ArrowRight className="w-5 h-5" />
            </motion.button>

            <button
              onClick={close}
              className="w-full min-h-[44px] mt-1.5 text-[15px] text-secondary font-medium"
            >
              Keep it for later
            </button>

            <p className="mt-auto pt-6 text-[11px] leading-relaxed text-tertiary">
              {data.nextDropAt ? `Next drop ${dayMonth(data.nextDropAt)} · $7.99 renews then · ` : ''}
              <Link href="/settings/plus" onClick={close} className="underline underline-offset-2">
                Manage Plus
              </Link>
            </p>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export default PlusDropMoment;
