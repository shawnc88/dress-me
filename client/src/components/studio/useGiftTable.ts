import { useCallback, useEffect, useRef, useState } from 'react';
import type { GiftTableData } from '@/lib/studio/countUp';
import { apiFetch } from '@/utils/api';

/**
 * The creator's real gifts and the money they add up to. Undefined while it
 * loads; 'failed' is never the same as having none. Read again when the app
 * comes back to the front; a failed second read keeps the last true answer.
 */
export function useGiftTable(on: boolean) {
  const [data, setData] = useState<GiftTableData | 'failed'>();
  const alive = useRef(true);
  const load = useCallback(() => apiFetch<GiftTableData>('/api/creators/me/gift-table')
    .then((d) => { if (alive.current) setData(d); })
    .catch(() => { if (alive.current) setData((was) => (was && was !== 'failed' ? was : 'failed')); }), []);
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
