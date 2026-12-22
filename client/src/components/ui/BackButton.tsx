import { ChevronLeft } from 'lucide-react';
import { goBack } from '@/lib/back';

/**
 * The floating back button for full-screen surfaces that have no top bar.
 * Pinned top left, clear of the notch. `fallback` is where it lands when the
 * screen was opened cold (a link or a notification) and nothing is behind it.
 */
export function BackButton({ fallback = '/' }: { fallback?: string }) {
  return (
    <button
      type="button"
      onClick={() => goBack(fallback)}
      aria-label="Back"
      className="fixed left-3 z-40 flex h-11 w-11 items-center justify-center rounded-full border border-white/10 bg-ink-950/60 text-white backdrop-blur-xl active:opacity-60 transition-opacity no-select"
      style={{ top: 'calc(env(safe-area-inset-top, 0px) + 8px)' }}
    >
      <ChevronLeft className="h-5 w-5" />
    </button>
  );
}
