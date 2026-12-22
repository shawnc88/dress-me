import { useEffect, useState } from 'react';
import { SwitchRow } from '@/components/settings/SwitchRow';
import { apiFetch } from '@/utils/api';

/** One switch: whether other people can ring this account at all. */
export function CallSettings() {
  const [allow, setAllow] = useState<boolean | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    apiFetch<{ allowCalls: boolean }>('/api/calls/settings')
      .then((d) => setAllow(d.allowCalls))
      .catch(() => setError("Can't load your call setting."));
  }, []);

  async function change(next: boolean) {
    setAllow(next);
    setError('');
    try {
      await apiFetch('/api/calls/settings', { method: 'PUT', body: JSON.stringify({ allowCalls: next }) });
    } catch {
      setAllow(!next);
      setError("That didn't save. Try again.");
    }
  }

  return (
    <>
      {allow === null ? (
        !error && <div aria-hidden className="h-[84px]" />
      ) : (
        <SwitchRow title="Calls" detail="People you've written back to, or who follow you, can call you." on={allow} onChange={change} />
      )}
      {error && <p role="alert" className="py-2 text-body text-live">{error}</p>}
    </>
  );
}
