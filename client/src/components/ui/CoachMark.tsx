import { ReactNode, useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { X } from 'lucide-react';

/**
 * CoachMark — one-time creator guidance. A quiet glass card with a 1–2
 * sentence tip that shows once per `id` and never again after dismissal
 * (localStorage). Drop it at the top of any surface where a creator is
 * about to do the thing the tip is about.
 */
export function CoachMark({ id, children }: { id: string; children: ReactNode }) {
  const [show, setShow] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!localStorage.getItem(`coachmark:${id}`)) setShow(true);
  }, [id]);

  function dismiss() {
    try { localStorage.setItem(`coachmark:${id}`, '1'); } catch {}
    setShow(false);
  }

  return (
    <AnimatePresence>
      {show && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.12 }}
          className="mb-4 rounded-2xl bg-ink-900 py-1.5 pl-4 pr-1.5 flex items-start gap-2"
        >
          <p className="text-body text-secondary flex-1 py-3">{children}</p>
          <button
            onClick={dismiss}
            aria-label="Dismiss tip"
            className="top-action flex-none"
          >
            <X className="h-5 w-5" strokeWidth={1.9} />
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
