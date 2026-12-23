import { useEffect } from 'react';
import { tapHearts } from '@/lib/spectacle/replay';
import { connectSocket, getSocket } from '@/utils/socket';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

interface HeartTapOverlayProps {
  streamId: string | undefined;
  /** The parent can call `.tap()` for a heart at once, without waiting for the server. */
  controlRef?: React.MutableRefObject<{ tap: () => void; tapBurst: (n?: number) => void } | null>;
}

/**
 * Free hearts. It draws nothing itself: each tap joins the current of hearts that <GiftShow> draws on the picture,
 * small and white, so it can never pass for a gift. Local taps come through `controlRef`, everyone else's through
 * `heart:tapped`.
 */
export function HeartTapOverlay({ streamId, controlRef }: HeartTapOverlayProps) {
  useEffect(() => {
    if (!controlRef) return;
    controlRef.current = { tap: () => tapHearts(), tapBurst: (n = 8) => tapHearts(n) };
    return () => { controlRef.current = null; };
  }, [controlRef]);

  useEffect(() => {
    if (!streamId) return;
    const token = localStorage.getItem('token');
    if (!token) return;
    const socket = getSocket() ?? connectSocket(token);
    socket.emit('join-stream', streamId);
    const onTap = (d: { streamId: string }) => { if (d.streamId === streamId && !document.hidden) tapHearts(); };
    socket.on('heart:tapped', onTap);
    return () => { socket.off('heart:tapped', onTap); };
  }, [streamId]);

  return null;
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
