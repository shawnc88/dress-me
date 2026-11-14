import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { connectSocket, getSocket } from '@/utils/socket';
import { usePlus, openPlusPaywall } from '@/lib/plus';
import {
  useStageStore,
  playEntranceLocally,
  selectEffectiveCapability,
  selectReduced,
} from '@/components/live-effects/glb/stageStore';
import { trackPlusPromptShown } from '@/lib/analytics';
import PlusBadge from '@/components/plus/PlusBadge';

const EntranceFlourish = lazy(() =>
  import('./EntranceFlourish').then((m) => ({ default: m.EntranceFlourish }))
);

/**
 * EntranceLayer — Bigo/Tango-style "VIP just arrived" entrance effects.
 *
 * Subscribes to the REAL `viewer:joined` socket event (server:
 * engagement.ts → `io.to('stream:${id}').emit('viewer:joined', { user, tier })`).
 * Only subscribers with a tier get an entrance (keeps a busy room from
 * spamming banners for every guest). Flashier the higher the tier.
 *
 * Plus adds a second, separable layer on top of whatever tier relationship the
 * viewer has with THIS room: the gold tile before the name, a gold stage rule
 * that draws under the pill, and six gold motes rising through it. The pill's
 * border and glow stay the creator-tier colour — the two things mean different
 * things and must never merge.
 *
 * The 3D flourish (a small crown for Plus, a star tinted violet for VIP and
 * amber for Inner Circle, swooping along the stage rule) is played by the
 * shared GLB stage: the socket handler hands the join to the stage store via
 * `playEntranceLocally`, exactly like the Effects Lab does, and the store
 * queues it behind any takeover. The Lottie flourish remains the fallback.
 *
 * Decorative: `pointer-events-none`, honors reduced-motion (static rule, no
 * motes, no sheen). The one exception is the Plus chip, which is a real
 * button and only ever appears AFTER an entrance has left the screen.
 */

interface ViewerJoined {
  streamId: string;
  user: { id: string | null; username: string; displayName: string; avatarUrl: string | null };
  tier?: string | null;
  level?: number;
  club?: boolean;
  plus?: boolean;
  isGuest?: boolean;
  at?: string;
}

interface Props {
  streamId?: string;
}

const GOLD = '#F5C044';

/**
 * Once per session, not once per room. Walking between three rooms should not
 * produce three chips — the point is made the first time.
 */
let entranceChipUsed = false;

export function EntranceLayer({ streamId }: Props) {
  const entrances = useStageStore((s) => s.entrances);
  const capability = useStageStore(selectEffectiveCapability);
  const reduceMotion = useStageStore(selectReduced);
  const [showPlusChip, setShowPlusChip] = useState(false);
  const { plus, plusPurchasable } = usePlus();

  // Hooks stay above every branch; the latest values are read from refs inside
  // the socket handler so the subscription never re-binds on a Plus refresh.
  const viewerIsPlusRef = useRef(plus);
  const plusOfferedRef = useRef(plusPurchasable);
  viewerIsPlusRef.current = plus;
  plusOfferedRef.current = plusPurchasable;

  useEffect(() => {
    if (!streamId) return;
    const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
    if (!token) return;

    // Reuse the shared authenticated stream socket (same one gifts/chat use).
    const socket = getSocket() ?? connectSocket(token);

    const onJoin = (data: ViewerJoined) => {
      if (!data) return;
      if (data.streamId && data.streamId !== streamId) return; // ignore other rooms (shared socket)
      // EVERY join gets a moment — a quiet room where friends arrive invisibly
      // reads as a dead app. The store decides the pill's life, caps the queue
      // (a raid can't flood the screen) and plays the 3D flourish for
      // Plus / VIP / Inner Circle on the shared stage.
      const isPlus = !data.isGuest && !!data.plus;
      const ttl = playEntranceLocally({
        name: data.user?.displayName || data.user?.username || 'A member',
        avatarUrl: data.user?.avatarUrl ?? null,
        tier: data.tier,
        level: data.level || 0,
        club: !!data.club,
        plus: isPlus,
        isGuest: !!data.isGuest,
      });

      // Envy, once. A non-member who just watched a gold walk-in gets one
      // chip — after the pill leaves, never over it (two-speed rule).
      if (
        isPlus &&
        !viewerIsPlusRef.current &&
        plusOfferedRef.current &&
        !entranceChipUsed
      ) {
        entranceChipUsed = true;
        setTimeout(() => {
          setShowPlusChip(true);
          trackPlusPromptShown('entrance', { streamId });
          setTimeout(() => setShowPlusChip(false), 6000);
        }, ttl + 200);
      }
    };

    socket.on('viewer:joined', onJoin);
    return () => {
      socket.off('viewer:joined', onJoin);
    };
  }, [streamId]);

  return (
    <div className="pointer-events-none absolute inset-x-0 top-[22%] z-[45] flex flex-col items-center gap-2 px-4">
      <AnimatePresence>
        {entrances.map((e) => (
          <motion.div
            key={e.key}
            initial={reduceMotion ? { opacity: 0 } : { opacity: 0, x: -70, scale: 0.92 }}
            animate={reduceMotion ? { opacity: 1 } : { opacity: 1, x: 0, scale: 1 }}
            exit={reduceMotion ? { opacity: 0 } : { opacity: 0, x: 80, scale: 0.9 }}
            transition={{ type: 'spring', stiffness: 300, damping: 26 }}
            className="relative flex flex-col items-center justify-center"
          >
            {/* Lottie flourish — fallback only; the GLB stage plays the 3D swoop otherwise */}
            {!reduceMotion && capability !== 'glb' && e.tier && (e.tier.id === 'VIP' || e.tier.id === 'INNER_CIRCLE') && (
              <Suspense fallback={null}>
                <EntranceFlourish tier={e.tier.id} />
              </Suspense>
            )}

            {/* Plus motes — six gold dots rising through the pill */}
            {e.plus && !reduceMotion && (
              <div className="pointer-events-none absolute inset-0 overflow-visible" aria-hidden>
                {[0, 1, 2, 3, 4, 5].map((i) => (
                  <motion.span
                    key={i}
                    initial={{ opacity: 0, y: 10, scale: 0.6 }}
                    animate={{ opacity: [0, 1, 0], y: -56, scale: [0.6, 1, 0.7] }}
                    transition={{ duration: 0.9, delay: 0.2 + i * 0.06, ease: 'easeOut' }}
                    className="absolute bottom-0 rounded-full"
                    style={{
                      left: `${14 + i * 14}%`,
                      width: 3 + (i % 3),
                      height: 3 + (i % 3),
                      background: GOLD,
                      boxShadow: `0 0 6px ${GOLD}`,
                    }}
                  />
                ))}
              </div>
            )}

            <div
              className={`relative z-[1] flex items-center gap-3 overflow-hidden rounded-full border py-1.5 pl-1.5 pr-5 backdrop-blur-xl ${e.tier?.glow ?? ''}`}
              style={{
                borderColor: e.tier ? `${e.tier.color}66` : e.plus ? `${GOLD}66` : 'rgba(255,255,255,0.22)',
                background: e.tier
                  ? `linear-gradient(100deg, ${e.tier.color}2e 0%, rgba(10,10,12,0.72) 55%)`
                  : e.plus
                    ? `linear-gradient(100deg, ${GOLD}26 0%, rgba(10,10,12,0.72) 55%)`
                    : 'rgba(10,10,12,0.65)',
              }}
            >
              {/* sheen sweep (skipped under reduced motion) */}
              {!reduceMotion && (
                <motion.span
                  aria-hidden
                  initial={{ x: '-120%' }}
                  animate={{ x: '220%' }}
                  transition={{ duration: 1.1, ease: 'easeOut', delay: 0.15 }}
                  className="pointer-events-none absolute inset-y-0 w-1/3 -skew-x-12 bg-white/25 blur-md"
                />
              )}

              {/* avatar */}
              <div
                className="h-11 w-11 flex-shrink-0 overflow-hidden rounded-full ring-2"
                style={
                  e.tier
                    ? { boxShadow: `0 0 12px ${e.tier.color}`, ['--tw-ring-color' as any]: e.tier.color }
                    : e.plus
                      ? { boxShadow: `0 0 12px ${GOLD}`, ['--tw-ring-color' as any]: GOLD }
                      : { ['--tw-ring-color' as any]: 'rgba(255,255,255,0.35)' }
                }
              >
                {e.avatarUrl ? (
                  <img src={e.avatarUrl} alt="" className="h-full w-full object-cover" />
                ) : (
                  <div className="flex h-full w-full items-center justify-center bg-white/10 text-base font-bold text-white">
                    {e.name.charAt(0).toUpperCase()}
                  </div>
                )}
              </div>

              <div className="leading-tight">
                <p className="flex items-center gap-1.5 text-[15px] font-bold text-white">
                  {/* Plus tile sits BEFORE the name; tier pills stay after. */}
                  {e.plus && <PlusBadge size="sm" />}
                  <span>
                    {e.name} <span className="font-medium text-primary">joined</span>
                  </span>
                </p>
                {(e.tier || e.level >= 1 || e.club || e.plus) && (
                  <p className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-[0.15em]">
                    {e.plus && <span style={{ color: GOLD }}>Plus</span>}
                    {e.tier && <span style={{ color: e.tier.color }}>{e.tier.label}</span>}
                    {e.level >= 1 && <span className="text-accent-amber">Lv{e.level}</span>}
                    {e.club && <span className="text-brand-300">⚡Club</span>}
                  </p>
                )}
              </div>
            </div>

            {/* Plus stage rule — 1.5px of gold drawn under the pill from centre */}
            {e.plus && (
              <motion.span
                aria-hidden
                initial={reduceMotion ? { scaleX: 1, opacity: 1 } : { scaleX: 0, opacity: 0 }}
                animate={{ scaleX: 1, opacity: 1 }}
                transition={
                  reduceMotion
                    ? { duration: 0 }
                    : { duration: 0.6, delay: 0.12, ease: [0.2, 0.8, 0.2, 1] }
                }
                className="mt-1.5 block h-[1.5px] w-[210px] max-w-full rounded-full"
                style={{ background: GOLD, boxShadow: `0 0 10px rgba(245,192,68,.7)` }}
              />
            )}
          </motion.div>
        ))}
      </AnimatePresence>

      {/* The one envy chip — a real button, never on screen with an entrance */}
      <AnimatePresence>
        {showPlusChip && entrances.length === 0 && (
          <motion.button
            key="plus-chip"
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            onClick={() => {
              setShowPlusChip(false);
              openPlusPaywall('entrance');
            }}
            className="pointer-events-auto inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-gold-400/40 bg-ink-950/75 px-3.5 text-[11px] font-bold text-gold-300 backdrop-blur-xl"
          >
            <PlusBadge size="sm" />
            That gold walk-in is Plus · get yours
          </motion.button>
        )}
      </AnimatePresence>
    </div>
  );
}

export default EntranceLayer;
