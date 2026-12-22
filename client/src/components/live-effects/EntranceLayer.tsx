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
import { Face } from '@/components/ui/Face';
import { firstName } from '@/lib/shows';

const EntranceFlourish = lazy(() =>
  import('./EntranceFlourish').then((m) => ({ default: m.EntranceFlourish }))
);

/**
 * EntranceLayer: someone came in.
 *
 * Follows the `viewer:joined` event. Two shapes:
 *   - default: a flat pill over the picture, for the Effects Lab.
 *   - `line`: one line for the room's strip, and only for people who have
 *     earned one (Plus, a membership, the fan club, a high level). Everyone
 *     else arrives as a face on the picture's edge, which is enough.
 *
 * Plus is a gold tile before the name; membership is a word after it. The two
 * mean different things and never merge. Nothing here moves under reduced
 * motion.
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
  /** Draw the newest arrival as one plain line, in the flow of the page. */
  line?: boolean;
  /** `line` only: told when the line has something to say. */
  onActive?: (active: boolean) => void;
}

/** What they are here: "Plus, VIP, fan club, level 4". */
function standing(e: { plus: boolean; tier: { label: string } | null; club: boolean; level: number }): string {
  return [e.plus && 'Plus', e.tier?.label, e.club && 'fan club', e.level >= 1 && `level ${e.level}`].filter(Boolean).join(', ');
}

/**
 * Once per session, not once per room. Walking between three rooms should not
 * produce three chips — the point is made the first time.
 */
let entranceChipUsed = false;

export function EntranceLayer({ streamId, line, onActive }: Props) {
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
        !line &&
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
  }, [streamId, line]);

  const special = entrances.filter((e) => e.plus || e.tier || e.club || e.level >= 3);
  const newest = special[special.length - 1];
  const active = !!line && !!newest;
  useEffect(() => { onActive?.(active); }, [active, onActive]);

  if (line) {
    if (!newest) return null;
    return (
      <p role="status" className="flex min-h-[44px] items-center gap-2 text-chat text-secondary">
        <Face name={newest.name} src={newest.avatarUrl} size={28} />
        {newest.plus && <PlusBadge size="sm" />}
        <span className="min-w-0 truncate">
          <span className="font-[650] text-primary">{firstName(newest.name)}</span> came in
        </span>
        <span className="flex-none text-label text-tertiary">{standing(newest)}</span>
      </p>
    );
  }

  return (
    <div className="pointer-events-none absolute inset-x-0 top-[22%] z-[45] flex flex-col items-center gap-2 px-4">
      <AnimatePresence>
        {entrances.map((e) => (
          <motion.div
            key={e.key}
            initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 16 }}
            animate={reduceMotion ? { opacity: 1 } : { opacity: 1, y: 0 }}
            exit={reduceMotion ? { opacity: 0 } : { opacity: 0 }}
            transition={{ duration: 0.28, ease: [0.2, 0.8, 0.2, 1] }}
            className="relative flex flex-col items-center justify-center"
          >
            {/* Lottie flourish — fallback only; the GLB stage plays the 3D swoop otherwise */}
            {!reduceMotion && capability !== 'glb' && e.tier && (e.tier.id === 'VIP' || e.tier.id === 'INNER_CIRCLE') && (
              <Suspense fallback={null}>
                <EntranceFlourish tier={e.tier.id} />
              </Suspense>
            )}

            <div className="relative z-[1] flex items-center gap-3 rounded-full bg-ink-900 py-1.5 pl-1.5 pr-5">
              <Face name={e.name} src={e.avatarUrl} size={44} />
              <div>
                <p className="flex items-center gap-1.5 text-body font-[650] text-primary">
                  {e.plus && <PlusBadge size="sm" />}
                  <span>{e.name} came in</span>
                </p>
                {standing(e) && <p className="text-label text-secondary">{standing(e)}</p>}
              </div>
            </div>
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
            className="q-btn q-btn-quiet pointer-events-auto"
          >
            <PlusBadge size="sm" />
            Come in with a gold mark, with Plus
          </motion.button>
        )}
      </AnimatePresence>
    </div>
  );
}

export default EntranceLayer;
