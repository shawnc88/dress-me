import { useCallback, useEffect, useMemo, useState } from 'react';
import { SwitchRow } from '@/components/settings/SwitchRow';
import { EmptyLine } from '@/components/ui/EmptyLine';
import { apiFetch } from '@/utils/api';

interface Prefs {
  creatorLive: boolean;
  creatorReel: boolean;
  creatorStory: boolean;
  likes: boolean;
  comments: boolean;
  follows: boolean;
  gifts: boolean;
  mentions: boolean;
  streakReminder: boolean;
  comebackAlert: boolean;
  quietHoursStart: number | null;
  quietHoursEnd: number | null;
}

const TOGGLES: { key: keyof Prefs; label: string; detail?: string }[] = [
  { key: 'creatorLive', label: 'Someone goes live', detail: 'People you follow, and a few others' },
  { key: 'creatorReel', label: 'New reels', detail: 'From people you follow' },
  { key: 'creatorStory', label: 'New stories', detail: 'From people you follow' },
  { key: 'likes', label: 'Likes' },
  { key: 'comments', label: 'Comments' },
  { key: 'follows', label: 'New followers' },
  { key: 'gifts', label: 'Gifts' },
  { key: 'streakReminder', label: 'Daily check-in', detail: 'One reminder a day' },
  { key: 'comebackAlert', label: "What you've missed", detail: "When you haven't been here for a while" },
];

/** The server keeps whole hours in UTC. Show each one as the clock on this phone, saved unchanged. */
function localHours(): { utc: number; at: number; label: string }[] {
  return Array.from({ length: 24 }, (_, utc) => {
    const d = new Date();
    d.setUTCHours(utc, 0, 0, 0);
    return { utc, at: d.getHours() * 60 + d.getMinutes(), label: d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) };
  }).sort((a, b) => a.at - b.at);
}

export function NotificationSettings() {
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState('');
  const hours = useMemo(localHours, []);

  const load = useCallback(() => {
    setFailed(false);
    apiFetch<{ preferences?: Prefs }>('/api/push/preferences')
      .then((d) => { if (d?.preferences) setPrefs(d.preferences); else setFailed(true); })
      .catch(() => setFailed(true));
  }, []);
  useEffect(load, [load]);

  async function update<K extends keyof Prefs>(key: K, value: Prefs[K]) {
    if (!prefs) return;
    const before = prefs[key];
    setPrefs({ ...prefs, [key]: value });
    setError('');
    try {
      await apiFetch('/api/push/preferences', { method: 'POST', body: JSON.stringify({ [key]: value }) });
    } catch {
      setPrefs((p) => (p ? { ...p, [key]: before } : p));
      setError("That didn't save. Try again.");
    }
  }

  if (failed) {
    return <EmptyLine title="Can't load your settings." detail="Check your connection and try again." action={{ label: 'Try again', onClick: load }} />;
  }
  if (!prefs) {
    return <div role="status" aria-label="Loading your settings">{TOGGLES.map((t) => <div key={t.key} className="h-16 border-t border-hairline first:border-t-0" />)}</div>;
  }

  const half = (prefs.quietHoursStart === null) !== (prefs.quietHoursEnd === null);
  const select = (key: 'quietHoursStart' | 'quietHoursEnd', label: string) => (
    <div className="min-w-0 flex-1">
      <label htmlFor={key} className="mb-2 block text-body font-semibold text-primary">{label}</label>
      <select
        id={key}
        value={prefs[key] ?? ''}
        onChange={(e) => update(key, e.target.value === '' ? null : Number(e.target.value))}
        className="input-field"
      >
        <option value="">Off</option>
        {hours.map((h) => <option key={h.utc} value={h.utc}>{h.label}</option>)}
      </select>
    </div>
  );

  return (
    <div>
      {/* Said where the change was made, and always in view. */}
      {error && <p role="alert" className="sticky top-[52px] z-10 bg-ground py-3 text-body text-live">{error}</p>}
      <div>
        {TOGGLES.map((t) => (
          <SwitchRow key={t.key} title={t.label} detail={t.detail} on={!!prefs[t.key]} onChange={(next) => update(t.key, next as never)} />
        ))}
      </div>

      <section aria-labelledby="quiet" className="mt-8">
        <h2 id="quiet" className="t-h2">Quiet hours</h2>
        <p className="mb-4 mt-1 text-body text-secondary">No notifications between these times.</p>
        <div className="flex gap-3">
          {select('quietHoursStart', 'From')}
          {select('quietHoursEnd', 'To')}
        </div>
        {half && <p role="status" className="mt-2 text-body text-secondary">Pick both times to turn quiet hours on.</p>}
      </section>
    </div>
  );
}
