import { useEffect, useState } from 'react';
import { Phone } from 'lucide-react';
import { apiFetch } from '@/utils/api';

/** One switch: whether other people can ring this account at all. */
export function CallSettings() {
  const [allow, setAllow] = useState<boolean | null>(null);

  useEffect(() => {
    apiFetch<{ allowCalls: boolean }>('/api/calls/settings')
      .then((d) => setAllow(d.allowCalls))
      .catch(() => {});
  }, []);

  if (allow === null) return null;

  async function toggle() {
    const next = !allow;
    setAllow(next);
    try {
      await apiFetch('/api/calls/settings', { method: 'PUT', body: JSON.stringify({ allowCalls: next }) });
    } catch {
      setAllow(!next);
    }
  }

  return (
    <div className="mt-6 pt-5 border-t border-white/5">
      <div className="flex items-center gap-2 mb-3 px-1">
        <Phone className="w-4 h-4 text-brand-400 flex-shrink-0" />
        <h3 className="text-white font-bold text-sm tracking-tight">Calls</h3>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={allow}
        onClick={toggle}
        className="w-full flex items-center justify-between px-3 py-3 rounded-xl hover:bg-white/5 transition-colors min-h-[44px]"
      >
        <div className="text-left pr-4">
          <p className={`text-sm font-medium ${allow ? 'text-white' : 'text-secondary'}`}>Let people call me</p>
          <p className="text-decorative text-[11px]">
            Voice and video calls from people you have messaged back or who follow you. Off means nobody can ring you.
          </p>
        </div>
        <div className={`relative w-10 h-6 rounded-full flex items-center px-0.5 transition-all duration-200 flex-shrink-0 ${
          allow ? 'bg-brand-500 shadow-glow-sm' : 'bg-white/10'
        }`}>
          <div className={`w-5 h-5 rounded-full bg-white shadow-sm transition-transform duration-200 ${
            allow ? 'translate-x-4' : 'translate-x-0'
          }`} />
        </div>
      </button>
    </div>
  );
}
