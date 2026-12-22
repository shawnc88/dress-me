import { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { connectSocket, getSocket } from '@/utils/socket';
import { getStoredUser } from '@/utils/authUser';
import { haptic } from '@/utils/native';
import { track } from '@/lib/analytics';
import { creatorUsd } from '@/lib/money';
import { giftWords } from '@/lib/liveEffects/catalog';
import { useStageStore } from '@/components/live-effects/glb/stageStore';

// Money moments: only the creator sees these. A gift is a number of threads
// until it is shown as money: "+$2.38, Dee sent a Crown". Plus the two that
// happen once: the first gift ever, and the first full dollar.

interface MoneyToast {
  id: number;
  usd: string;
  sender: string;
  giftName: string;
}

export function MoneyMomentLayer({ streamId, hold = false }: {
  streamId?: string;
  /** A big gift is on the screen: the milestone waits until it has gone. */
  hold?: boolean;
}) {
  const [toasts, setToasts] = useState<MoneyToast[]>([]);
  const [bigMoment, setBigMoment] = useState<'first-gift' | 'first-dollar' | null>(null);
  // Effects Lab: "first gift ever" / "first dollar" fire through the stage
  // store (no socket), so Shawn can see the creator's two big moments.
  const labMoment = useStageStore((s) => s.moneyMoment);
  useEffect(() => {
    if (!labMoment) return;
    haptic('heavy');
    setBigMoment(labMoment.kind);
  }, [labMoment]);
  // Five seconds on the screen, counted from when it can be seen.
  useEffect(() => {
    if (!bigMoment || hold) return;
    const t = setTimeout(() => setBigMoment(null), 5000);
    return () => clearTimeout(t);
  }, [bigMoment, hold]);

  useEffect(() => {
    if (!streamId) return;
    const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
    const me = getStoredUser();
    if (!token || !me?.id) return;

    const socket = getSocket() ?? connectSocket(token);

    const onGift = (data: {
      streamId?: string;
      sender: string;
      giftType: string;
      threads: number;
      quantity?: number;
      creatorUserId?: string;
      firstGiftForCreator?: boolean;
      firstDollarForCreator?: boolean;
    }) => {
      if (data.streamId && data.streamId !== streamId) return;
      // Creator-only surface — viewers already get the gift spectacle.
      if (!data.creatorUserId || data.creatorUserId !== me.id) return;

      const usd = creatorUsd(data.threads);
      // Less than a cent is not worth saying as money; the chat shows the gift.
      if (usd !== creatorUsd(0)) {
        const toast: MoneyToast = {
          id: Date.now() + Math.random(),
          usd,
          sender: data.sender,
          giftName: giftWords(data.giftType, Math.max(1, Number(data.quantity) || 1)),
        };
        setToasts((prev) => [...prev.slice(-2), toast]);
        setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== toast.id)), 4200);
      }

      if (data.firstGiftForCreator) {
        haptic('heavy');
        setBigMoment('first-gift');
        track('first_gift_received', { threads: data.threads });
      } else if (data.firstDollarForCreator) {
        haptic('heavy');
        setBigMoment('first-dollar');
        track('first_dollar_earned', {});
      }
    };

    socket.on('gift-received', onGift);
    return () => { socket.off('gift-received', onGift); };
  }, [streamId]);

  return (
    <div className="pointer-events-none absolute inset-0 z-50 overflow-hidden">
      <div className="absolute right-4 flex flex-col items-end gap-2" style={{ top: 'calc(env(safe-area-inset-top, 0px) + 64px)' }} role="status">
        <AnimatePresence>
          {toasts.map((t) => (
            <motion.p
              key={t.id}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
              className="flex max-w-[calc(100vw-32px)] gap-1 whitespace-nowrap rounded-full bg-ink-900 px-4 py-2 text-body text-secondary"
            >
              <span className="font-[650] tabular-nums text-[rgb(var(--acc-green))]">+{t.usd}</span><span className="min-w-0 truncate">{t.sender}</span><span className="flex-none">sent {t.giftName}</span>
            </motion.p>
          ))}
        </AnimatePresence>
      </div>

      {/* Once in a creator's life, and still not over their own face. */}
      <AnimatePresence>
        {bigMoment && !hold && (
          <motion.div
            key={bigMoment}
            role="status"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            className="absolute inset-x-4 rounded-2xl bg-ink-900 p-4"
            style={{ bottom: 'calc(84px + env(safe-area-inset-bottom, 0px))' }}
          >
            <p className="t-h1 text-primary">{bigMoment === 'first-gift' ? 'Your first gift' : 'Your first dollar'}</p>
            <p className="mt-1.5 text-body text-secondary">
              {bigMoment === 'first-gift' ? 'Say their name out loud. They will remember it.' : 'You earned it live, on your own show.'}
            </p>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
