import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { useGuideStore } from '@/store/guideStore';
import { TOURS } from './tours';

interface Spot { index: number; top: number; left: number; width: number; height: number; scroll?: 'up' | 'down' }

// Room the app's own bars take at the top and bottom of the screen.
const TOP_BAR = 60, BOTTOM_BAR = 64;

function isPinned(el: Element): boolean {
  for (let n: Element | null = el; n && n !== document.body; n = n.parentElement) {
    if (getComputedStyle(n).position === 'fixed') return true;
  }
  return false;
}

/** Where a control is: on screen, or further up/down the page (needs a scroll). */
function locate(el: Element): { r: DOMRect; scroll?: 'up' | 'down' } | null {
  const r = el.getBoundingClientRect();
  if (r.width < 4 || r.height < 4) return null;
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  if (cx < 0 || cx > window.innerWidth) return null; // on another panel
  if (cy >= 0 && cy <= window.innerHeight && isPinned(el)) return { r }; // the app's own bars
  if (cy < TOP_BAR) return { r, scroll: 'up' };
  if (cy > window.innerHeight - BOTTOM_BAR) return { r, scroll: 'down' };
  return { r };
}

/**
 * The walkthrough pointer: a gold ring on the control to tap, an arrow aimed
 * at it and one short instruction. It never blocks the screen (only "Skip" is
 * tappable), so the person completes the step by tapping the real control.
 */
export function GuidePointer() {
  const router = useRouter();
  const tour = useGuideStore((s) => s.tour);
  const stop = useGuideStore((s) => s.stop);
  const [spot, setSpot] = useState<Spot | null>(null);
  // Furthest step reached, so the arrow never jumps back to an earlier control
  // that happens to still be on screen (the + stays visible on most screens).
  const reachedRef = useRef(0);

  useEffect(() => { reachedRef.current = 0; setSpot(null); }, [tour]);
  // Back on Home means starting over: point at the first control again.
  useEffect(() => { if (router.pathname === '/') reachedRef.current = 0; }, [router.pathname]);

  useEffect(() => {
    if (!tour) return;
    const steps = TOURS[tour];
    const find = () => {
      let found: Spot | null = null;
      for (let i = reachedRef.current; i < steps.length; i++) {
        const el = document.querySelector(`[data-guide="${steps[i].target}"]`);
        const at = el && locate(el);
        if (at) found = { index: i, top: at.r.top, left: at.r.left, width: at.r.width, height: at.r.height, scroll: at.scroll };
      }
      if (found) reachedRef.current = found.index;
      setSpot((prev) =>
        prev && found && prev.index === found.index && prev.scroll === found.scroll && Math.abs(prev.top - found.top) < 1 &&
        Math.abs(prev.left - found.left) < 1 && Math.abs(prev.width - found.width) < 1 ? prev : found);
    };
    find();
    const id = window.setInterval(find, 200);
    // Tapping the last control finishes the walkthrough.
    const onClick = (e: MouseEvent) => {
      const last = document.querySelector(`[data-guide="${steps[steps.length - 1].target}"]`);
      if (last && e.target instanceof Node && last.contains(e.target)) window.setTimeout(stop, 0);
    };
    document.addEventListener('click', onClick, true);
    return () => { window.clearInterval(id); document.removeEventListener('click', onClick, true); };
  }, [tour, stop]);

  if (!tour || !spot) return null;
  const steps = TOURS[tour];
  const step = steps[spot.index];
  const vw = window.innerWidth, vh = window.innerHeight;

  // The control is further up or down the page: say so instead of pointing off screen.
  if (spot.scroll) {
    const down = spot.scroll === 'down';
    return (
      <div className="fixed inset-x-0 z-[95] pointer-events-none flex flex-col items-center gap-2" style={down ? { bottom: BOTTOM_BAR + 22 } : { top: TOP_BAR + 22 }} aria-live="polite">
        <div className="rounded-2xl bg-gold-400 text-black px-4 py-3 shadow-[0_10px_30px_rgba(0,0,0,0.55)] max-w-[280px] text-center">
          <p className="text-[11px] font-bold uppercase tracking-[0.14em] opacity-60">Step {spot.index + 1} of {steps.length}</p>
          <p className="text-[17px] font-extrabold leading-snug">Scroll {down ? 'down' : 'up'}: {step.text.charAt(0).toLowerCase() + step.text.slice(1)}</p>
        </div>
        <button onClick={stop} className="pointer-events-auto min-h-[36px] px-4 rounded-full bg-black/85 border border-white/20 text-white/80 text-[13px] font-semibold" style={{ order: down ? -1 : 2 }}>
          Skip walkthrough
        </button>
        <svg className={`text-gold-400 ${down ? 'guide-bob-down' : 'guide-bob-up'}`} width="34" height="40" viewBox="0 0 34 40" fill="none" aria-hidden style={down ? undefined : { transform: 'rotate(180deg)', order: -1 }}>
          <path d="M17 3v30M5 22l12 13 12-13" stroke="currentColor" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </div>
    );
  }
  const cx = spot.left + spot.width / 2;
  const bubbleW = Math.min(280, vw - 24);
  const bubbleLeft = Math.max(12, Math.min(vw - bubbleW - 12, cx - bubbleW / 2));
  const pad = 6;
  // Where the instruction sits: inside a control that fills the screen,
  // otherwise on whichever side of the control has more room.
  const side: 'inside' | 'above' | 'below' =
    spot.height > vh * 0.4 ? 'inside' : spot.top + spot.height / 2 > vh / 2 ? 'above' : 'below';

  const arrow = (
    <svg
      className={`text-gold-400 flex-shrink-0 ${side === 'below' ? 'guide-bob-up' : 'guide-bob-down'}`}
      width="34" height="40" viewBox="0 0 34 40" fill="none" aria-hidden
      style={{ alignSelf: 'flex-start', marginLeft: Math.max(4, Math.min(vw - 38, cx - 17)), transform: side === 'below' ? 'rotate(180deg)' : undefined }}
    >
      <path d="M17 3v30M5 22l12 13 12-13" stroke="currentColor" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
  const bubble = (
    <div
      className="rounded-2xl bg-gold-400 text-black px-4 py-3 shadow-[0_10px_30px_rgba(0,0,0,0.55)]"
      style={{ alignSelf: 'flex-start', marginLeft: bubbleLeft, width: bubbleW }}
    >
      <p className="text-[11px] font-bold uppercase tracking-[0.14em] opacity-60">Step {spot.index + 1} of {steps.length}</p>
      <p className="text-[17px] font-extrabold leading-snug">{step.text}</p>
    </div>
  );
  const skip = (
    <button
      onClick={stop}
      className="pointer-events-auto min-h-[36px] px-4 rounded-full bg-black/85 border border-white/20 text-white/80 text-[13px] font-semibold"
      style={{ alignSelf: 'flex-start', marginLeft: bubbleLeft + bubbleW / 2 - 76, width: 152 }}
    >
      Skip walkthrough
    </button>
  );

  return (
    <div className="fixed inset-0 z-[95] pointer-events-none" aria-live="polite">
      {/* Ring on the control */}
      <div
        className="guide-ring absolute rounded-2xl border-2 border-gold-400"
        style={{ top: spot.top - pad, left: spot.left - pad, width: spot.width + pad * 2, height: spot.height + pad * 2 }}
      />
      <div
        className="absolute inset-x-0 flex flex-col gap-2"
        style={
          side === 'above' ? { bottom: vh - (spot.top - pad - 4) }
          : side === 'below' ? { top: spot.top + spot.height + pad + 4 }
          : { top: Math.max(TOP_BAR + 8, spot.top + 16) }
        }
      >
        {side === 'above' && <>{skip}{bubble}{arrow}</>}
        {side === 'below' && <>{arrow}{bubble}{skip}</>}
        {side === 'inside' && <>{bubble}{arrow}{skip}</>}
      </div>
    </div>
  );
}
