import { ReactNode, useCallback, useEffect, useId, useRef } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import { X } from 'lucide-react';
import { useSheetDrag } from '@/components/touch/useSheetDrag';
import type { Hue } from '@/lib/hue';
import { useVisibleHeight } from '@/hooks/useVisibleHeight';

interface GlassBottomSheetProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
  /** Stays at the bottom while the content scrolls above it: a field, a main button. */
  footer?: ReactNode;
  /** CSS height limit; the content scrolls inside it. */
  maxHeight?: string;
  /** A payment or a save is running: a swipe does not close it. The X, Escape and the backdrop are as before. */
  locked?: boolean;
  /** What is typed here is kept when the sheet closes, so a swipe may close it. Otherwise typed text locks it. */
  keepsText?: boolean;
  /** The whole sheet in one color. Plain night without it. */
  hue?: Hue | 'green';
}

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

const TEXT = 'textarea,input:not([type]),input[type="text"],input[type="number"],input[type="email"],input[type="url"],input[type="tel"]';

/** The app's one sheet. Closes on Escape, the backdrop, the X or a swipe down. Open one at a time. */
export function GlassBottomSheet({ open, onClose, title, children, footer, maxHeight = '60vh', locked = false, keepsText = false, hue }: GlassBottomSheetProps) {
  const panel = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const veil = useRef<HTMLDivElement>(null);
  const still = useReducedMotion();
  const titleId = useId();
  const v = useVisibleHeight();
  const close = useRef(onClose);
  close.current = onClose;

  // Fields as they were when first touched. One that reads differently now holds unsaved text.
  const asFound = useRef(new WeakMap<Element, string>());
  const unsaved = () => !keepsText && Array.from(panel.current?.querySelectorAll<HTMLInputElement>(TEXT) ?? [])
    .some((f) => asFound.current.has(f) && f.value !== asFound.current.get(f));

  // Closing may be refused, or lead to another step in this same sheet: then it comes back up.
  const back = useRef<ReturnType<typeof setTimeout>>();
  const dragged = useCallback(() => {
    close.current();
    clearTimeout(back.current);
    back.current = setTimeout(() => restoreRef.current(), 600);
  }, []);
  const { sheetProps, handleProps, restore } = useSheetDrag({ onClose: dragged, scrollRef: body, backdropRef: veil, locked: () => locked || unsaved() });
  const restoreRef = useRef(restore);
  restoreRef.current = () => { if (open) restore(); };
  useEffect(() => { if (open) restoreRef.current(); }, [open, title]);
  useEffect(() => () => clearTimeout(back.current), []);

  useEffect(() => {
    if (!open) return;
    const before = document.activeElement as HTMLElement | null;
    // Focus the panel itself: focusing a field would throw the keyboard up.
    const raf = requestAnimationFrame(() => {
      if (!panel.current?.contains(document.activeElement)) panel.current?.focus({ preventScroll: true });
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); close.current(); return; }
      if (e.key !== 'Tab' || !panel.current) return;
      const items = Array.from(panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null);
      if (!items.length) { e.preventDefault(); return; }
      const first = items[0], last = items[items.length - 1], at = document.activeElement;
      if (e.shiftKey && (at === first || at === panel.current)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
      else if (!panel.current.contains(at)) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('keydown', onKey);
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, [open]);

  const foot = v.keyboard ? 12 : 'calc(env(safe-area-inset-bottom, 0px) + 20px)';
  const away = still ? { opacity: 0 } : { y: '100%' };
  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            key="backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={onClose}
            className="fixed inset-0 z-[55]"
          >
            <div ref={veil} className="h-full bg-black/50" />
          </motion.div>
          <motion.div
            key="panel"
            ref={panel}
            role="dialog"
            aria-modal="true"
            aria-labelledby={title ? titleId : undefined}
            aria-label={title ? undefined : 'Options'}
            tabIndex={-1}
            initial={away}
            animate={still ? { opacity: 1 } : { y: 0 }}
            exit={{ ...away, transition: { duration: still ? 0.12 : 0.2 } }}
            transition={{ duration: still ? 0.12 : 0.26, ease: [0.2, 0.8, 0.2, 1] }}
            onFocus={(e) => { const f = e.target as unknown as HTMLInputElement; if (f.matches(TEXT) && !asFound.current.has(f)) asFound.current.set(f, f.value); }}
            className="fixed inset-x-0 bottom-0 z-[60] mx-auto flex max-w-[630px] flex-col text-primary outline-none"
            style={v.keyboard
              ? { maxHeight: v.height - 12, bottom: Math.max(0, v.full - v.offsetTop - v.height) }
              : { maxHeight }}
          >
            {/* The outer box slides in and out; this one follows the finger. */}
            <div {...sheetProps} data-hue={hue} className={`flex min-h-0 flex-auto flex-col overflow-hidden rounded-t-[20px] ${hue ? 'on-field' : 'on-ground bg-ink-900'}`}>
            {/* Swipe from here at any time, or from the content once it is scrolled to its top. */}
            <div {...handleProps} className="flex-none">
              <div className="flex justify-center pb-1 pt-2.5"><span className="h-[5px] w-9 rounded-full bg-ink-600" /></div>
              {title && (
                <div className="flex items-center justify-between gap-3 pl-4 pr-1.5">
                  <h2 id={titleId} className="t-h2 min-w-0 truncate py-2">{title}</h2>
                  <button type="button" onClick={onClose} aria-label="Close" className="top-action flex-none">
                    <X className="h-6 w-6" strokeWidth={1.9} />
                  </button>
                </div>
              )}
            </div>
            <div ref={body} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-1" style={{ paddingBottom: footer ? 0 : foot }}>
              {children}
            </div>
            {footer && <div className="flex-none px-4 pt-2" style={{ paddingBottom: foot }}>{footer}</div>}
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}
