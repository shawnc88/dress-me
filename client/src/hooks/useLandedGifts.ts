import { useEffect, useState } from 'react';
import { connectSocket, getSocket } from '@/utils/socket';
import { GIFTS } from '@/lib/liveEffects/catalog';
import { firstName } from '@/lib/shows';
import type { LandedGift } from '@/components/touch';

const KEEP = 8;
let nextId = 0;

/** Gifts that really arrived in this room since you came in. The server sends `gift-received` only after payment. */
export function useLandedGifts(streamId: string | undefined, on: boolean): LandedGift[] {
  const [items, setItems] = useState<LandedGift[]>([]);
  useEffect(() => { setItems([]); }, [streamId]);
  useEffect(() => {
    const token = localStorage.getItem('token');
    if (!streamId || !on || !token) return;
    const socket = getSocket() ?? connectSocket(token);
    const onGift = (d: any) => {
      if (!d || (d.streamId && d.streamId !== streamId) || !GIFTS.some((g) => g.id === d.giftType)) return;
      const gift: LandedGift = {
        id: `landed-${++nextId}`,
        giftId: d.giftType,
        senderName: d.pool ? d.pool.clubName || 'The club' : firstName(d.sender || 'Someone'),
        quantity: Math.max(1, Number(d.quantity) || 1),
        at: Date.now(),
      };
      setItems((prev) => [...prev, gift].slice(-KEEP));
    };
    socket.on('gift-received', onGift);
    return () => { socket.off('gift-received', onGift); };
  }, [streamId, on]);
  return items;
}
