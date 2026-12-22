import { useId, useState } from 'react';
import { apiFetch } from '@/utils/api';

const day = (d: number, weekday: 'long' | 'short') => new Intl.DateTimeFormat(undefined, { weekday }).format(new Date(2023, 0, 1 + d)); // Jan 1 2023 was a Sunday
const hourWord = (h: number) => new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).format(new Date(2023, 0, 1, h % 24));

export interface PrimeHour { day: number | null; hour: number | null; tz: string }

/** From GET /api/creators/me. The columns may be missing on an older server. */
export function primeHourOf(creator: any): PrimeHour {
  let tz = 'UTC';
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch {}
  const d = creator?.primeHourDow ?? creator?.doubleImpactDay ?? null;
  const h = creator?.primeHourStart ?? creator?.doubleImpactHour ?? null;
  return { day: typeof d === 'number' ? d : null, hour: typeof h === 'number' ? h : null, tz: creator?.primeHourTz || tz };
}
export const primeHourLabel = (p: PrimeHour) => (p.day != null && p.hour != null ? `${day(p.day, 'short')} ${hourWord(p.hour)}` : 'Off');

/**
 * One hour a week when a Plus member's gift counts double on the goal bar.
 * Score only: it never moves money.
 */
export default function DoubleImpactSetting({ value, onChange }: { value: PrimeHour; onChange: (v: PrimeHour) => void }) {
  const id = useId();
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');

  async function save(d: number | null, h: number | null) {
    const before = value;
    onChange({ ...value, day: d, hour: h });
    setState('saving');
    try {
      await apiFetch('/api/creators/me/double-impact', { method: 'PUT', body: JSON.stringify({ day: d, hour: h, tz: value.tz }) });
      setState('saved');
    } catch {
      onChange(before); // never show an hour that isn't set
      setState('error');
    }
  }

  return (
    <div>
      <p className="text-body text-secondary">One hour a week when gifts from Plus members count twice on your goal bar. What you earn stays the same.</p>
      <div role="group" aria-label="Day" className="mt-4 grid grid-cols-7 gap-1">
        {Array.from({ length: 7 }, (_, i) => {
          const on = value.day === i;
          return (
            <button key={i} type="button" aria-pressed={on} aria-label={day(i, 'long')} disabled={state === 'saving'}
              onClick={() => save(on ? null : i, on ? null : value.hour ?? 21)}
              className={`min-h-[48px] rounded-[14px] text-body font-medium active:opacity-60 ${on ? 'bg-[rgb(var(--fg))] text-ground' : 'bg-ink-800'}`}>
              {day(i, 'short')}
            </button>
          );
        })}
      </div>
      <label htmlFor={id} className="t-name block pb-2 pt-5">Hour</label>
      <select id={id} value={value.hour ?? ''} disabled={state === 'saving'} className="input-field !bg-ink-800"
        onChange={(e) => (e.target.value === '' ? save(null, null) : save(value.day ?? new Date().getDay(), Number(e.target.value)))}>
        <option value="">Off</option>
        {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{`${hourWord(h)} to ${hourWord(h + 1)}`}</option>)}
      </select>
      <p role="status" className={`min-h-[36px] pt-3 text-body ${state === 'error' ? 'text-live' : 'text-secondary'}`}>
        {state === 'error' ? "That didn't save. Try again." : state === 'saving' ? 'Saving' : state === 'saved' ? 'Saved' : value.hour != null ? `Times are in ${value.tz.replace(/_/g, ' ')}.` : ''}
      </p>
    </div>
  );
}
