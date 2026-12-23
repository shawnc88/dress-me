import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { useAuthStore } from '@/store/authStore';
import { useGuideStore } from '@/store/guideStore';
import { birthdayAsked, wasBirthdayAsked, type AgeStatus } from '@/lib/birthDate';
import { apiFetch } from '@/utils/api';
import { BirthDateSheet } from './BirthDateSheet';

/** Ordinary screens only. Rooms, the go-live screens, sign-in and set-up are left out by not being here. */
const CALM = new Set(['/', '/streams', '/search', '/replays', '/classes', '/reels', '/messages', '/profile', '/dashboard', '/settings']);
const TICK_MS = 1000;
/** Quiet for this long first, so whatever else opens with the app goes first. */
const QUIET_TICKS = 3;

/** Asks people who joined before sign-up asked, once, when they open the app. */
export function BirthdayPrompt() {
  const { pathname } = useRouter();
  const userId = useAuthStore((s) => s.user?.id);
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const allowed = !!userId && CALM.has(pathname);

  useEffect(() => {
    if (!allowed || !userId || wasBirthdayAsked(userId)) return;
    let gone = false;
    let quiet = 0;
    let asking = false;
    let up = false;
    const calm = () => {
      const guide = useGuideStore.getState();
      const at = document.activeElement;
      return !document.hidden && !guide.sheetOpen && !guide.tour
        && ![...document.querySelectorAll('[role="dialog"],[data-app-prompt]')].some((el) => !box.current?.contains(el))
        && (box.current?.contains(at) || !at?.matches('input,textarea,select,[contenteditable="true"]'));
    };
    const tick = async () => {
      if (wasBirthdayAsked(userId)) { clearInterval(timer); return; }
      if (up) {
        // A call came in, or something else opened over it: make way, and ask later.
        if (!document.hidden && !calm()) { up = false; quiet = 0; setOpen(false); }
        return;
      }
      if (asking) return;
      quiet = calm() ? quiet + 1 : 0;
      if (quiet < QUIET_TICKS) return;
      asking = true;
      const answer = await apiFetch<{ status: AgeStatus; onAir?: boolean }>('/api/age').catch(() => null);
      if (gone) return;
      if (!answer || answer.onAir) { clearInterval(timer); return; } // not now: the next screen tries again
      asking = false;
      if (answer.status !== 'not_given') birthdayAsked(userId);
      else if (calm()) { up = true; setOpen(true); }
      else quiet = 0;
    };
    const timer = setInterval(tick, TICK_MS);
    return () => { gone = true; clearInterval(timer); setOpen(false); };
  }, [allowed, userId]);

  function finish() {
    if (userId) birthdayAsked(userId);
    setOpen(false);
  }

  return <div ref={box}><BirthDateSheet step={open && allowed ? 'ask' : null} later onClose={finish} onDone={finish} /></div>;
}
