import { useCallback, useEffect } from 'react';
import { useRouter } from 'next/router';
import { motion, AnimatePresence } from 'framer-motion';
import { Camera, Check, ChevronRight, Film, ImagePlus, Radio, X } from 'lucide-react';
import { useAuthStore } from '@/store/authStore';
import { useGuideStore, type Checklist, type TourId } from '@/store/guideStore';
import { fetchWithTimeout } from '@/utils/api';
import { TOUR_ROWS } from './tours';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const ICONS: Record<TourId, typeof Camera> = { photo: Camera, post: ImagePlus, reel: Film, live: Radio };
// Home stays clear; the way back into set-up is a quiet button on your own profile.
const PILL_ROUTES = new Set(['/profile']);

/**
 * "Get set up": the four first steps of a new account (photo, post, reel,
 * live), each one tick derived from real data. Tapping a step starts its
 * walkthrough, where GuidePointer points at each control in turn.
 */
export function GetStarted() {
  const router = useRouter();
  const user = useAuthStore((s) => s.user);
  const { checklist, sheetOpen, tour, setChecklist, openSheet, closeSheet, start, stop } = useGuideStore();
  const userId = user?.id;

  const refresh = useCallback(async () => {
    const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
    if (!token) { setChecklist(null); return; }
    try {
      const res = await fetchWithTimeout(`${API_URL}/api/users/me/checklist`, { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) setChecklist((await res.json()) as Checklist);
    } catch {}
  }, [setChecklist]);

  // Re-check after every screen change: finishing a step usually moves you.
  useEffect(() => { if (userId) refresh(); else setChecklist(null); }, [userId, router.asPath, refresh, setChecklist]);
  // Steps that finish without a screen change (a new profile photo).
  useEffect(() => { if (userId) refresh(); }, [user?.avatarUrl, userId, refresh]);

  // The walkthrough ends by itself once its step is done.
  useEffect(() => { if (tour && checklist?.[tour]) stop(); }, [tour, checklist, stop]);

  const doneCount = checklist ? TOUR_ROWS.filter((r) => checklist[r.id]).length : 0;
  const allDone = !!checklist && doneCount === TOUR_ROWS.length;

  // Open once by itself for an account that has not seen it.
  useEffect(() => {
    if (!userId || !checklist || allDone || router.pathname !== '/') return;
    const key = `bwm_setup_seen:${userId}`;
    try { if (localStorage.getItem(key)) return; } catch { return; }
    const t = setTimeout(() => {
      try { localStorage.setItem(key, '1'); } catch {}
      openSheet();
    }, 1800);
    return () => clearTimeout(t);
  }, [userId, checklist, allDone, router.pathname, openSheet]);

  if (!userId || !checklist || allDone) return null;

  function begin(id: TourId, creatorOnly?: boolean) {
    if (creatorOnly && !checklist!.isCreator) {
      closeSheet();
      router.push('/become-creator');
      return;
    }
    start(id);
  }

  const showPill = PILL_ROUTES.has(router.pathname) && !sheetOpen && !tour;

  return (
    <>
      {showPill && (
        <button
          onClick={openSheet}
          className="q-btn q-btn-quiet no-select !fixed left-3 top-[60px] z-40"
          style={{ marginTop: 'env(safe-area-inset-top, 0px)' }}
        >
          Finish setting up
          <span className="font-normal text-secondary">{TOUR_ROWS.length - doneCount} left</span>
        </button>
      )}

      <AnimatePresence>
        {sheetOpen && (
          <>
            <motion.div
              initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
              onClick={closeSheet}
              className="fixed inset-0 z-[80] bg-black/50"
            />
            <motion.div
              role="dialog" aria-label="Get set up"
              initial={{ y: '100%' }} animate={{ y: 0 }} exit={{ y: '100%', transition: { duration: 0.2 } }}
              transition={{ duration: 0.26, ease: [0.2, 0.8, 0.2, 1] }}
              className="fixed bottom-0 left-0 right-0 z-[81] mx-auto max-w-[630px] rounded-t-[20px] bg-ink-900 px-4 pt-5 safe-area-pb"
            >
              <div className="flex items-start justify-between gap-3 mb-1">
                <div>
                  <h2 className="t-h2 text-primary">Get set up</h2>
                  <p className="text-body text-secondary mt-1">Tap a step and we&apos;ll point to every button.</p>
                </div>
                <button onClick={closeSheet} aria-label="Close" className="top-action -mr-2 -mt-2.5">
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Progress */}
              <div className="flex items-center gap-3 mt-3 mb-4">
                <div className="flex-1 h-1.5 rounded-full bg-white/10 overflow-hidden">
                  <div className="h-full rounded-full bg-gold-400 transition-[width] duration-500" style={{ width: `${(doneCount / TOUR_ROWS.length) * 100}%` }} />
                </div>
                <span className="text-label font-normal text-secondary tabular-nums">{doneCount} of {TOUR_ROWS.length} done</span>
              </div>

              <ul className="pb-3">
                {TOUR_ROWS.map((row) => {
                  const done = checklist[row.id];
                  const Icon = ICONS[row.id];
                  const needsCreator = !!row.creatorOnly && !checklist.isCreator;
                  return (
                    <li key={row.id} className="border-t border-hairline first:border-t-0">
                      <button
                        disabled={done}
                        onClick={() => begin(row.id, row.creatorOnly)}
                        className={`w-full flex items-center gap-3 min-h-[64px] py-2.5 text-left no-select ${done ? '' : 'active:opacity-60'}`}
                      >
                        <span className={`w-11 h-11 rounded-full flex items-center justify-center flex-shrink-0 ${
                          done ? 'text-secondary' : 'bg-ink-800 text-primary'
                        }`}>
                          {done ? <Check className="w-5 h-5" strokeWidth={3} /> : <Icon className="w-5 h-5" />}
                        </span>
                        <span className="flex-1 min-w-0">
                          <span className={`block t-name ${done ? 'text-tertiary' : 'text-primary'}`}>{row.title}</span>
                          <span className="block text-body text-secondary">
                            {done ? 'Done' : needsCreator ? 'Creators only. Set up takes a minute.' : row.why}
                          </span>
                        </span>
                        {!done && (
                          <span className="flex items-center gap-0.5 text-body font-semibold text-primary flex-shrink-0">
                            {needsCreator ? 'Set up' : 'Show me'} <ChevronRight className="w-4 h-4" />
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </>
  );
}
