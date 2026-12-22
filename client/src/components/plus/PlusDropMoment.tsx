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
 * The number counts up once, the rest is there. Reduced motion: no counting.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { motion, AnimatePresence } from 'framer-motion';
import Link from 'next/link';
import { LiveTag } from '@/components/ui/LiveTag';
import { CURRENCY } from '@/lib/currency';
import { NumberRoller } from '@/components/ui/NumberRoller';
import { PortraitSilhouette } from '@/components/plus/PlusGlyphs';
import { PLUS_DROP_EVENT, usePlus, type PlusDropSignal } from '@/lib/plus';
import { authHeaders } from '@/utils/api';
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
  return (u?.displayName || u?.username || 'the').split(' ')[0];
}

export function PlusDropMoment() {
  const router = useRouter();
  const { data } = usePlus();
  const [drop, setDrop] = useState<PlusDropSignal | null>(null);
  const [live, setLive] = useState<LiveStream[]>([]);
  const [scheduledCount, setScheduledCount] = useState(0);
  const [rolled, setRolled] = useState(0);
  const panelRef = useRef<HTMLDivElement | null>(null);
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
    }

    let alive = true;
    fetch(`${API_URL}/api/streams?status=LIVE&limit=20`, { headers: authHeaders() })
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
    fetch(`${API_URL}/api/streams?status=SCHEDULED&limit=10`, { headers: authHeaders() })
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
    const t = setTimeout(() => panelRef.current?.focus({ preventScroll: true }), 300);
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') close();
      if (e.key === 'Tab' && panelRef.current) {
        const items = Array.from(panelRef.current.querySelectorAll<HTMLElement>('a[href],button:not([disabled])'));
        if (!items.length) return;
        const first = items[0], last = items[items.length - 1], at = document.activeElement;
        if (!panelRef.current.contains(at) || (e.shiftKey && (at === first || at === panelRef.current))) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
        else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
      }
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
          aria-label={`${drop.threads} ${CURRENCY.many} from Plus`}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          className="fixed inset-0 z-[95] overflow-y-auto bg-ground text-primary"
        >
          <div
            ref={panelRef}
            tabIndex={-1}
            className="mx-auto flex min-h-full max-w-[460px] flex-col px-4 outline-none"
            style={{
              paddingTop: 'calc(env(safe-area-inset-top, 0px) + 36px)',
              paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 20px)',
            }}
          >
            <p className="text-chat text-secondary">From Plus, {new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}</p>
            <div className="t-show mt-2 tabular-nums text-gold-400" style={{ fontSize: 'clamp(96px, 34vw, 140px)', lineHeight: 0.95 }}>
              <NumberRoller value={rolled} stiffness={60} damping={20} />
            </div>
            <p className="t-h1 mt-1">{CURRENCY.many} for you</p>
            {balanceAfter !== null && balanceBefore !== null && (
              <p className="mt-2 text-chat tabular-nums text-secondary">You had {balanceBefore.toLocaleString()}. Now you have {balanceAfter.toLocaleString()}.</p>
            )}

            <div className="mt-6">
              {live.length > 0 ? (
                <>
                  <h2 className="t-h2">Live now</h2>
                  <div className="mt-3 flex gap-2">
                    {live.map((s) => (
                      <Link
                        key={s.id}
                        href={`/stream/${s.id}`}
                        onClick={close}
                        className="relative aspect-[3/4] min-w-0 max-w-[40%] flex-1 overflow-hidden rounded-[14px] bg-ink-900 transition-opacity duration-[90ms] active:opacity-60"
                      >
                        <PortraitSilhouette avatarUrl={s.creator?.user?.avatarUrl} name={s.creator?.user?.displayName || s.creator?.user?.username} />
                        <span aria-hidden className="scrim-bottom !h-24" />
                        <LiveTag className="absolute left-2 top-2" />
                        <span className="absolute inset-x-2.5 bottom-2 text-[#fff]">
                          <b className="block truncate text-body font-semibold">{s.creator?.user?.displayName || s.creator?.user?.username || s.title}</b>
                          {s.viewerCount > 0 && <span className="block text-[13px] leading-4 tabular-nums">{s.viewerCount.toLocaleString()} watching</span>}
                        </span>
                      </Link>
                    ))}
                  </div>
                </>
              ) : (
                <p className="text-chat text-secondary">
                  Nobody is live right now.
                  {scheduledCount > 0 ? ` ${scheduledCount} show${scheduledCount === 1 ? '' : 's'} in the next day.` : ' They stay in your balance.'}
                </p>
              )}
            </div>

            <div className="mt-auto pt-5">
              <button ref={ctaRef} type="button" onClick={jump} className="q-btn q-btn-gold q-btn-lg w-full">
                {top ? `Go to ${firstName(top)}'s room` : "See what's next"}
              </button>
              <button type="button" onClick={close} className="mt-1 min-h-[44px] w-full text-chat font-semibold text-secondary">Keep them for later</button>
              <p className="mt-2 flex items-center justify-center gap-1.5 text-[13px] text-secondary">
                {data.nextDropAt ? `Next on ${dayMonth(data.nextDropAt)}.` : ''}
                <Link href="/settings/plus" onClick={close} className="inline-flex min-h-[44px] items-center underline underline-offset-2">Manage Plus</Link>
              </p>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export default PlusDropMoment;
