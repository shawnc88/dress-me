import { useEffect, useRef } from 'react';
import { roomVideo } from '@/components/video/roomVideo';

const EVERY_MS = 2000;
/** Enough to reach back past the empty picture that arrived before we heard. */
const KEEP = 16;
const WIDTH = 640;
/** The server can be this late to notice, and an empty picture may already have come. */
const NOTICED_LATE_MS = 5000;

/**
 * Keeps small copies of the live picture on this phone, and holds the last good
 * one on the screen while the host's camera is gone.
 */
export function LastPicture({ goneSince }: { goneSince: number | null }) {
  const shown = useRef<HTMLCanvasElement>(null);
  const kept = useRef<{ at: number; canvas: HTMLCanvasElement }[]>([]);

  useEffect(() => {
    if (goneSince) return;
    kept.current = [];
    const t = setInterval(() => {
      const v = roomVideo();
      if (!v || v.paused || document.hidden || v.readyState < 2 || !v.videoWidth) return;
      const canvas = (kept.current.length >= KEEP && kept.current.shift()?.canvas) || document.createElement('canvas');
      canvas.width = Math.min(WIDTH, v.videoWidth);
      canvas.height = Math.round((canvas.width * v.videoHeight) / v.videoWidth);
      canvas.getContext('2d')?.drawImage(v, 0, 0, canvas.width, canvas.height);
      kept.current.push({ at: Date.now(), canvas });
    }, EVERY_MS);
    return () => clearInterval(t);
  }, [goneSince]);

  useEffect(() => {
    const to = shown.current;
    if (!goneSince || !to) return;
    // Pictures reach viewers late, never early: one from before the drop is safe.
    const before = kept.current.filter(({ at }) => at < goneSince);
    const last = before.filter(({ at }) => at < goneSince - NOTICED_LATE_MS).pop() ?? before.pop();
    if (!last) return;
    to.width = last.canvas.width;
    to.height = last.canvas.height;
    to.getContext('2d')?.drawImage(last.canvas, 0, 0);
    to.style.visibility = 'visible';
  }, [goneSince]);

  if (!goneSince) return null;
  return <canvas ref={shown} aria-hidden style={{ visibility: 'hidden' }} className="absolute inset-0 h-full w-full object-cover" />;
}
