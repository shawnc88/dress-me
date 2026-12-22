import { useState, useEffect } from 'react';
import { useRouter } from 'next/router';
import { motion, AnimatePresence } from 'framer-motion';
import { currencyAmount } from '@/lib/currency';
import { isRootScreen } from '@/lib/back';
import { apiFetch } from '@/utils/api';

export function StreakBanner() {
  const { pathname } = useRouter();
  const [visible, setVisible] = useState(false);
  const [streakData, setStreakData] = useState<{ currentStreak: number; reward: number; badge: string | null } | null>(null);

  useEffect(() => {
    const token = localStorage.getItem('token');
    if (!token) return;

    // The banner (via Layout) mounts on every tab switch — without this guard it
    // fired a streak-checkin POST on every navigation. Once per session is enough.
    const today = new Date().toISOString().slice(0, 10);
    if (sessionStorage.getItem('streak-checkin') === today) return;
    sessionStorage.setItem('streak-checkin', today);

    apiFetch<{ streak: any; reward: number; badge: string | null; alreadyCheckedIn?: boolean }>('/api/growth/streak-checkin', {
      method: 'POST',
    })
      .then((data) => {
        if (!data.alreadyCheckedIn && data.reward > 0) {
          setStreakData({
            currentStreak: data.streak.currentStreak,
            reward: data.reward,
            badge: data.badge,
          });
          setVisible(true);
        }
      })
      .catch(() => {});
  }, []);

  // Auto-dismiss after 4 seconds
  useEffect(() => {
    if (!visible) return;
    const timer = setTimeout(() => setVisible(false), 4000);
    return () => clearTimeout(timer);
  }, [visible]);

  return (
    <AnimatePresence>
      {visible && streakData && (
        <motion.div
          initial={{ opacity: 0, y: -16 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -16 }}
          role="status"
          className="pointer-events-none fixed inset-x-0 z-[60] mx-auto flex max-w-[630px]"
          style={{ top: 'calc(env(safe-area-inset-top, 0px) + 5px)', paddingLeft: isRootScreen(pathname) ? 12 : 52 }}
        >
          {/* Takes the title's place in the header for a moment: no button is under it. */}
          <button
            onClick={() => setVisible(false)}
            className="q-btn q-btn-quiet pointer-events-auto"
          >
            <span>
              {streakData.currentStreak} day streak
            </span>
            <span className="font-normal text-secondary">+{currencyAmount(streakData.reward)}</span>
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
