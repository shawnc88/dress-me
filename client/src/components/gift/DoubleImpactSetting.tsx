/**
 * DoubleImpactSetting — the creator picks ONE hour a week when a Plus
 * member's gift counts double on her goal bar. Score only: no Threads are
 * minted, no extra dollars are paid, so the setting can never move money.
 *
 * PUT /api/creators/me/double-impact { day: 0-6|null, hour: 0-23|null, tz }
 */
import { useEffect, useState } from 'react';
import { Check, Loader2, Zap } from 'lucide-react';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function hourLabel(h: number): string {
  const suffix = h < 12 ? 'am' : 'pm';
  const base = h % 12 === 0 ? 12 : h % 12;
  return `${base}${suffix}`;
}

function deviceTz(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
}

export default function DoubleImpactSetting() {
  const [day, setDay] = useState<number | null>(null);
  const [hour, setHour] = useState<number | null>(null);
  const [tz, setTz] = useState<string>(deviceTz());
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');

  useEffect(() => {
    const token = localStorage.getItem('token');
    if (!token) return;
    let cancelled = false;
    fetch(`${API_URL}/api/creators/me`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        const c = d?.creator;
        if (cancelled || !c) return;
        // Columns land with the Plus migration — read them defensively.
        const dow = c.primeHourDow ?? c.doubleImpactDay ?? null;
        const hr = c.primeHourStart ?? c.doubleImpactHour ?? null;
        if (typeof dow === 'number') setDay(dow);
        if (typeof hr === 'number') setHour(hr);
        if (typeof c.primeHourTz === 'string' && c.primeHourTz) setTz(c.primeHourTz);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  async function save(nextDay: number | null, nextHour: number | null) {
    setDay(nextDay);
    setHour(nextHour);
    const token = localStorage.getItem('token');
    if (!token) return;
    setState('saving');
    try {
      const res = await fetch(`${API_URL}/api/creators/me/double-impact`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ day: nextDay, hour: nextHour, tz }),
      });
      setState(res.ok ? 'saved' : 'error');
    } catch {
      setState('error');
    }
  }

  const set = day != null && hour != null;

  return (
    <section aria-label="Double Impact Hour" className="relative overflow-hidden rounded-4xl border border-white/[0.08] bg-white/[0.03] p-4">
      <div className="pointer-events-none absolute inset-x-6 top-0 h-px bg-gradient-to-r from-transparent via-accent-amber/50 to-transparent" aria-hidden />
      <div className="flex items-center gap-2">
        <span className="flex h-8 w-8 items-center justify-center rounded-xl border border-accent-amber/25 bg-accent-amber/10">
          <Zap className="h-4 w-4 text-accent-amber" />
        </span>
        <div className="min-w-0">
          <h3 className="font-display text-[17px] font-extrabold leading-tight text-white">Double Impact Hour</h3>
          <p className="text-[11px] text-tertiary">Plus members&rsquo; gifts count &times;2 on your goal bar during this hour.</p>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap gap-1.5">
        {DAYS.map((d, i) => (
          <button
            key={d}
            onClick={() => save(day === i ? null : i, day === i ? null : (hour ?? 21))}
            aria-pressed={day === i}
            className={`min-h-[44px] rounded-full border px-3 text-[13px] font-bold transition-colors ${
              day === i
                ? 'border-accent-amber/45 bg-accent-amber/15 text-accent-amber'
                : 'border-white/10 bg-white/[0.05] text-secondary hover:text-white'
            }`}
          >
            {d}
          </button>
        ))}
      </div>

      <div className="mt-2.5">
        <label htmlFor="di-hour" className="text-[11px] font-semibold uppercase tracking-[0.22em] text-tertiary">
          Hour
        </label>
        <select
          id="di-hour"
          value={hour ?? ''}
          onChange={(e) => save(day ?? new Date().getDay(), e.target.value === '' ? null : Number(e.target.value))}
          className="mt-1.5 w-full min-h-[48px] rounded-2xl border border-white/10 bg-white/[0.05] px-4 text-sm text-white focus:border-accent-amber/40 focus:outline-none"
        >
          <option value="">No hour set</option>
          {Array.from({ length: 24 }, (_, h) => (
            <option key={h} value={h}>{`${hourLabel(h)} – ${hourLabel((h + 1) % 24)}`}</option>
          ))}
        </select>
      </div>

      <p className="mt-2 flex items-center gap-1.5 text-[11px] text-tertiary">
        {state === 'saving' && <Loader2 className="h-3 w-3 animate-spin" />}
        {state === 'saved' && <Check className="h-3 w-3 text-accent-green" />}
        {state === 'error'
          ? "Couldn't save that hour — try again."
          : set
            ? `${DAYS[day!]} ${hourLabel(hour!)}–${hourLabel((hour! + 1) % 24)} · ${tz}`
            : `No hour set · ${tz}`}
      </p>
    </section>
  );
}
