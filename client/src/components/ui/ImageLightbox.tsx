import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { X } from 'lucide-react';
// Straight from the file: the picture must not wait for a lazy wrapper.
import DragToDismiss from '@/components/touch/DragToDismiss';

interface Props {
  /** Image to show full screen; null/undefined = closed. */
  src: string | null | undefined;
  onClose: () => void;
  alt?: string;
}

/**
 * Full-screen photo viewer for avatars and post photos. Tap anywhere,
 * drag the photo up or down, or press Escape to close. Native pinch-zoom works.
 */
export function ImageLightbox({ src, onClose, alt = '' }: Props) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const veil = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!src) return;
    const before = document.activeElement as HTMLElement | null;
    const raf = requestAnimationFrame(() => closeRef.current?.focus({ preventScroll: true }));
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      // Close is the only control here.
      if (e.key === 'Tab') { e.preventDefault(); closeRef.current?.focus(); }
    };
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, [src, onClose]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      {src && (
        <motion.div
          key="lightbox"
          role="dialog"
          aria-modal="true"
          aria-label="Photo"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          onClick={onClose}
          className="fixed inset-0 z-[120]"
        >
          <div ref={veil} aria-hidden className="absolute inset-0 bg-ground" />
          <DragToDismiss key={src} onDismiss={onClose} backdropRef={veil} className="absolute inset-0">
            <div className="flex h-full items-center justify-center">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={src} alt={alt} draggable={false} className="max-h-[100dvh] max-w-full object-contain" />
            </div>
          </DragToDismiss>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Close photo"
            className="q-btn q-btn-icon q-btn-video absolute right-2.5"
            style={{ top: 'calc(env(safe-area-inset-top, 0px) + 8px)' }}
          >
            <X className="h-6 w-6" strokeWidth={1.9} />
          </button>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
