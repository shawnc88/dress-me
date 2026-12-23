import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';
import { onReplay, type Replay } from '@/lib/spectacle/replay';

const GiftReplay = dynamic(() => import('./GiftReplay'), { ssr: false });
/** Mounted once for the app. Any screen opens it with `openReplay`. */
export function GiftReplayHost() {
  const [gift, setGift] = useState<Replay | null>(null);
  useEffect(() => onReplay(setGift), []);
  return gift ? <GiftReplay gift={gift} onClose={() => setGift(null)} /> : null;
}
