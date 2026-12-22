import { useEffect, useState } from 'react';
import { apiFetch } from '@/utils/api';

interface Moment { id: string; type: string; title: string }

/** What each kind of moment means, in plain words. Kinds left out are not shown. */
const WORDS: Record<string, (m: Moment) => string> = {
  engagement_peak: () => 'Chat is busy. Answer a few people by name.',
  gift_ask: () => 'A good moment to thank people for gifts, or say what a gift does.',
  timing: () => 'You are past 10 minutes. A good moment to say how gifts work.',
  vip_push: () => 'A good moment to say what members get.',
  milestone: (m) => `${m.title.replace(/[!.\s]+$/, '')}.`,
};

/** Quiet suggestions while live, from what is happening in the room. */
export function MoneyMomentPrompts({ streamId }: { streamId: string }) {
  const [moments, setMoments] = useState<Moment[]>([]);
  useEffect(() => {
    const read = () => { apiFetch(`/api/streams/${streamId}/money-moments`).then((r) => setMoments(r.moments || [])).catch(() => {}); };
    read();
    const t = setInterval(read, 30_000);
    return () => clearInterval(t);
  }, [streamId]);

  const lines = Array.from(new Set(moments.filter((m) => WORDS[m.type]).map((m) => WORDS[m.type](m)))).slice(0, 2);
  if (!lines.length) return null;
  return (
    <ul className="space-y-1.5 border-b border-hairline pb-4 pt-2">
      {lines.map((l) => <li key={l} className="text-body text-secondary">{l}</li>)}
    </ul>
  );
}
