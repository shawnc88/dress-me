import { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Flame } from 'lucide-react';
import { apiFetch } from '@/utils/api';

export function StreakBanner() {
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
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 16 }}
          role="status"
          className="fixed bottom-[76px] left-0 right-0 z-40 flex justify-center px-4 safe-area-pb pointer-events-none"
        >
          {/* A small toast above the tab bar: the old full-width banner sat on
              top of the search box and the top of every page. */}
          <button
            onClick={() => setVisible(false)}
            className="pointer-events-auto flex items-center gap-2 pl-3 pr-4 min-h-[40px] rounded-full bg-[#1D1B26] border border-gold-400/40 shadow-[0_12px_32px_rgba(0,0,0,0.6)]"
          >
            <Flame className="w-4 h-4 text-gold-400" />
            <span className="text-white text-[13px] font-semibold">
              {streakData.currentStreak} day streak
            </span>
            <span className="text-gold-400 text-[13px] font-semibold">+{streakData.reward} Threads</span>
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
