import { useEffect, useRef, useState, useCallback } from 'react';
import { connectSocket, getSocket } from '@/utils/socket';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

interface FloatingHeart {
  id: number;
  size: number;
  driftX: number;
  startX: number;
  delay: number;
}

// Cap the DOM hearts to avoid runaway lists during raid-tap spikes
const MAX_HEARTS = 60;
const HEART_DURATION_MS = 1400;

let globalCounter = 0;

function makeHeart(xPercent?: number): FloatingHeart {
  return {
    id: ++globalCounter,
    size: 20 + Math.floor(Math.random() * 8),
    driftX: (Math.random() - 0.5) * 36,
    startX: xPercent ?? 71 + Math.random() * 3, // above the heart button
    delay: Math.floor(Math.random() * 100),
  };
}

interface HeartTapOverlayProps {
  streamId: string | undefined;
  /**
   * Optional ref — parent can call `.tap()` to spawn a local heart without
   * hitting the server (useful for optimistic feedback on button press).
   */
  controlRef?: React.MutableRefObject<{ tap: () => void; tapBurst: (n?: number) => void } | null>;
}

/**
 * A heart rises from the strip into the picture's corner when someone taps it.
 * Local taps come through `controlRef`, everyone else's through `heart:tapped`.
 * Still under reduced motion: the heart fades in and out where it stands.
 */
export function HeartTapOverlay({ streamId, controlRef }: HeartTapOverlayProps) {
  const [hearts, setHearts] = useState<FloatingHeart[]>([]);

  const addHeart = useCallback((xPercent?: number) => {
    setHearts((prev) => {
      const next = makeHeart(xPercent);
      // Cap total concurrent hearts
      const capped = prev.length >= MAX_HEARTS ? prev.slice(prev.length - MAX_HEARTS + 1) : prev;
      return [...capped, next];
    });
  }, []);

  // Remove heart from list after animation completes
  useEffect(() => {
    if (hearts.length === 0) return;
    const oldest = hearts[0];
    const timer = setTimeout(() => {
      setHearts((prev) => prev.filter((h) => h.id !== oldest.id));
    }, HEART_DURATION_MS + oldest.delay + 100);
    return () => clearTimeout(timer);
  }, [hearts]);

  // Expose tap / tapBurst to parent via ref
  useEffect(() => {
    if (!controlRef) return;
    controlRef.current = {
      tap: () => addHeart(),
      tapBurst: (n = 8) => {
        for (let i = 0; i < n; i++) {
          setTimeout(() => addHeart(), i * 60);
        }
      },
    };
    return () => { if (controlRef) controlRef.current = null; };
  }, [controlRef, addHeart]);

  // Listen for heart:tapped from server (other viewers' taps)
  useEffect(() => {
    if (!streamId) return;
    const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
    if (!token) return;

    const socket = getSocket() ?? connectSocket(token);
    socket.emit('join-stream', streamId);

    function onTap(payload: { streamId: string }) {
      if (payload.streamId !== streamId) return;
      addHeart();
    }
    socket.on('heart:tapped', onTap);
    return () => { socket.off('heart:tapped', onTap); };
  }, [streamId, addHeart]);

  if (!streamId) return null;

  return (
    <div className="absolute inset-0 pointer-events-none z-[45] overflow-hidden" aria-hidden="true">
      {hearts.map((h) => (
        <HeartBubble key={h.id} heart={h} />
      ))}
      <style jsx>{`
        @keyframes heart-float {
          0%   { transform: translate(0, 0) scale(0.7); opacity: 0; }
          15%  { transform: translate(0, -24px) scale(1); opacity: 1; }
          60%  { opacity: 1; }
          100% { transform: translate(var(--drift), -190px) scale(1); opacity: 0; }
        }
        @media (prefers-reduced-motion: reduce) {
          @keyframes heart-float {
            0%, 100% { opacity: 0; }
            30%, 70% { opacity: 1; }
          }
        }
      `}</style>
    </div>
  );
}

function HeartBubble({ heart }: { heart: FloatingHeart }) {
  const style: React.CSSProperties & Record<string, string> = {
    position: 'absolute',
    left: `${heart.startX}%`,
    bottom: 'calc(72px + env(safe-area-inset-bottom, 0px))',
    width: `${heart.size}px`,
    height: `${heart.size}px`,
    animation: `heart-float ${HEART_DURATION_MS}ms cubic-bezier(.2,.8,.2,1) ${heart.delay}ms forwards`,
    '--drift': `${heart.driftX}px`,
    willChange: 'transform, opacity',
  };
  return (
    <div style={style}>
      <svg viewBox="0 0 24 24" width="100%" height="100%">
        <path
          d="M12 21s-7.5-4.5-10-9.5A5.5 5.5 0 0 1 12 6a5.5 5.5 0 0 1 10 5.5C19.5 16.5 12 21 12 21z"
          fill="#fff" stroke="rgb(7 6 14 / .35)" strokeWidth="1"
        />
      </svg>
    </div>
  );
}

/**
 * Fire a heart tap against the server (broadcasts to all viewers).
 * Safe to call unauthenticated — silently no-ops without a token.
 */
export async function tapHeart(streamId: string): Promise<void> {
  const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
  if (!token || !streamId) return;
  try {
    await fetch(`${API_URL}/api/engagement/${streamId}/heart-tap`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    /* swallow — optimistic local heart already showed */
  }
}
