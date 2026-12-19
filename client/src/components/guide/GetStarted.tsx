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
// Where the entry pill may appear: screens with room for it under the header.
const PILL_ROUTES = new Set(['/', '/profile']);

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
          className={`fixed left-3 ${router.pathname === '/' ? 'top-[188px]' : 'top-[76px]'} z-40 flex items-center gap-2 min-h-[40px] pl-2 pr-3.5 rounded-full bg-[#17161F]/90 border border-gold-400/50 text-white text-[13px] font-bold shadow-[0_6px_20px_rgba(0,0,0,0.45)] active:scale-[0.97] transition-transform no-select`}
          style={{ marginTop: 'env(safe-area-inset-top, 0px)' }}
        >
          <span className="w-6 h-6 rounded-full bg-gold-400 text-black text-[12px] font-extrabold flex items-center justify-center">
            {TOUR_ROWS.length - doneCount}
          </span>
          Finish setting up
        </button>
      )}

      <AnimatePresence>
        {sheetOpen && (
          <>
            <motion.div
              initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
              onClick={closeSheet}
              className="fixed inset-0 z-[80] bg-black/65"
            />
            <motion.div
              role="dialog" aria-label="Get set up"
              initial={{ y: '100%' }} animate={{ y: 0 }} exit={{ y: '100%' }}
              transition={{ type: 'spring', damping: 30, stiffness: 320 }}
              className="fixed bottom-0 left-0 right-0 z-[81] mx-auto max-w-[630px] rounded-t-3xl bg-[#17161F] border-t border-white/15 px-5 pt-5 safe-area-pb"
            >
              <div className="flex items-start justify-between gap-3 mb-1">
                <div>
                  <h2 className="text-[22px] font-extrabold tracking-tight text-white leading-tight">Get set up</h2>
                  <p className="text-white/65 text-[14px] mt-1">Tap a step and we&apos;ll point to every button.</p>
                </div>
                <button onClick={closeSheet} aria-label="Close" className="w-10 h-10 -mr-2 -mt-1 rounded-full flex items-center justify-center text-white/60 active:opacity-60">
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Progress */}
              <div className="flex items-center gap-3 mt-3 mb-4">
                <div className="flex-1 h-1.5 rounded-full bg-white/10 overflow-hidden">
                  <div className="h-full rounded-full bg-gold-400 transition-[width] duration-500" style={{ width: `${(doneCount / TOUR_ROWS.length) * 100}%` }} />
                </div>
                <span className="text-white/65 text-[13px] font-semibold tabular-nums">{doneCount} of {TOUR_ROWS.length} done</span>
              </div>

              <ul className="pb-5 space-y-2">
                {TOUR_ROWS.map((row) => {
                  const done = checklist[row.id];
                  const Icon = ICONS[row.id];
                  const needsCreator = !!row.creatorOnly && !checklist.isCreator;
                  return (
                    <li key={row.id}>
                      <button
                        disabled={done}
                        onClick={() => begin(row.id, row.creatorOnly)}
                        className={`w-full flex items-center gap-3.5 min-h-[64px] px-3.5 py-3 rounded-2xl text-left transition-colors no-select ${
                          done ? 'bg-white/[0.03]' : 'bg-white/[0.07] active:bg-white/[0.12]'
                        }`}
                      >
                        <span className={`w-11 h-11 rounded-full flex items-center justify-center flex-shrink-0 ${
                          done ? 'bg-gold-400 text-black' : 'bg-white/[0.08] text-white'
                        }`}>
                          {done ? <Check className="w-5 h-5" strokeWidth={3} /> : <Icon className="w-5 h-5" />}
                        </span>
                        <span className="flex-1 min-w-0">
                          <span className={`block text-[16px] font-bold leading-tight ${done ? 'text-white/45 line-through' : 'text-white'}`}>{row.title}</span>
                          <span className="block text-[13px] text-white/55 mt-0.5">
                            {done ? 'Done' : needsCreator ? 'Creators only. Set up takes a minute.' : row.why}
                          </span>
                        </span>
                        {!done && (
                          <span className="flex items-center gap-0.5 text-gold-400 text-[14px] font-bold flex-shrink-0">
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
