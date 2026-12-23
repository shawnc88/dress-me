import { useCallback, useEffect, useRef, useState } from 'react';
import type { GiftTableData } from '@/lib/studio/countUp';
import { apiFetch } from '@/utils/api';

/**
 * The creator's real gifts and the money they add up to. Undefined while it
 * loads; 'failed' is never the same as having none. Read again when the app
 * comes back to the front. Only the newest read counts, so a slow older one
 * can never put old money back. When a later read fails, `keepOld` keeps the
 * last true answer; without it the answer becomes 'failed'.
 */
export function useGiftTable(on: boolean, keepOld = true) {
  const [data, setData] = useState<GiftTableData | 'failed'>();
  const alive = useRef(true);
  const turn = useRef(0);
  const load = useCallback(() => {
    const mine = ++turn.current;
    const newest = () => alive.current && mine === turn.current;
    return apiFetch<GiftTableData>('/api/creators/me/gift-table')
      .then((d) => { if (newest()) setData(d); })
      .catch(() => { if (newest()) setData((was) => (keepOld && was && was !== 'failed' ? was : 'failed')); });
  }, [keepOld]);
  useEffect(() => {
    alive.current = true;
    if (!on) return;
    load();
    const back = () => { if (!document.hidden) load(); };
    document.addEventListener('visibilitychange', back);
    return () => { alive.current = false; document.removeEventListener('visibilitychange', back); };
  }, [on, load]);
  const retry = useCallback(() => { setData(undefined); load(); }, [load]);
  return { data, load, retry };
}
