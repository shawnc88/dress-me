import Head from 'next/head';
import { useRouter } from 'next/router';
import { useCallback, useEffect, useId, useState } from 'react';
import { Check } from 'lucide-react';
import { Layout } from '@/components/layout/Layout';
import { EmptyLine } from '@/components/ui/EmptyLine';
import { GlassBottomSheet } from '@/components/ui/GlassBottomSheet';
import { StatRow, type Stat } from '@/components/ui/LiveStreamMetrics';
import { formatShow } from '@/lib/shows';
import { apiFetch } from '@/utils/api';
import { haptic } from '@/utils/native';

interface Task { id: string; type: 'live' | 'reel' | 'cta'; title: string; description: string; completed: boolean }
interface Day { day: string; tasks: Task[] }
interface WeekStats { lives: { completed: number }; reels: { completed: number }; earnings: { threads: number; usd: string }; newFollowers: number }

const KIND = { live: 'Show', reel: 'Clip', cta: 'Message' } as const;
const DAY: Record<string, string> = { MONDAY: 'Monday', WEDNESDAY: 'Wednesday', FRIDAY: 'Friday' };

/** The starter plan's message tasks are written as "Push: ..."; say what to do instead. */
const words = (t: Task) => (/^Push: /.test(t.title) ? { title: 'Tell your followers', detail: 'One message before you start.' } : { title: t.title, detail: t.description });

export default function PlaybookPage() {
  const router = useRouter();
  const id = useId();
  const [days, setDays] = useState<Day[] | null>(null);
  const [failed, setFailed] = useState<'' | 'creator' | 'failed'>('');
  const [stats, setStats] = useState<WeekStats | null>(null);
  const [bestTime, setBestTime] = useState('');
  const [note, setNote] = useState('');
  const [editing, setEditing] = useState<Task | null>(null);
  const [title, setTitle] = useState('');
  const [detail, setDetail] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [resetting, setResetting] = useState<'' | 'ask' | 'busy'>('');

  const load = useCallback(async () => {
    setFailed('');
    try {
      const d = await apiFetch<{ schedule: Day[] }>('/api/creators/playbook');
      setDays(d.schedule);
    } catch (err: any) { setFailed(err?.statusCode === 403 ? 'creator' : 'failed'); return; }
    apiFetch('/api/creators/playbook/stats').then((d) => setStats(d.stats)).catch(() => {});
    apiFetch('/api/creators/playbook/insights').then((d) => {
      // The server gives the hour in UTC; people live in their own time zone.
      const best = (d.insights ?? []).find((i: any) => i.type === 'best_time');
      const m = /(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?\s*UTC/i.exec(best?.title ?? '');
      if (!m) return;
      const h = (Number(m[1]) % (m[3] ? 12 : 24)) + (/pm/i.test(m[3] ?? '') ? 12 : 0);
      const at = new Date(); at.setUTCHours(h, Number(m[2] ?? 0), 0, 0);
      setBestTime(formatShow(at.toISOString()).time);
    }).catch(() => {});
  }, []);
  useEffect(() => {
    if (!localStorage.getItem('token')) { router.push('/auth/login'); return; }
    load();
  }, [router, load]);

  const patch = (taskId: string, change: Partial<Task>) =>
    setDays((ds) => ds?.map((d) => ({ ...d, tasks: d.tasks.map((t) => (t.id === taskId ? { ...t, ...change } : t)) })) ?? null);

  async function toggle(t: Task) {
    haptic('light');
    setNote('');
    patch(t.id, { completed: !t.completed });
    try {
      await apiFetch('/api/creators/playbook/complete', { method: 'POST', body: JSON.stringify({ taskId: t.id }) });
    } catch {
      patch(t.id, { completed: t.completed });
      setNote("That didn't save. Try again.");
    }
  }

  async function save() {
    if (!editing || saving) return;
    if (!title.trim()) { setSaveError('Give it a title.'); return; }
    setSaving(true); setSaveError('');
    try {
      const change = { title: title.trim(), description: detail.trim() };
      await apiFetch('/api/creators/playbook/task', { method: 'PUT', body: JSON.stringify({ taskId: editing.id, ...change }) });
      patch(editing.id, change);
      setEditing(null);
    } catch { setSaveError("That didn't save. Try again."); }
    setSaving(false);
  }

  async function reset() {
    setResetting('busy');
    try {
      await apiFetch('/api/creators/playbook/reset', { method: 'POST' });
      await load();
    } catch { setNote("That didn't work. Try again."); }
    setResetting('');
  }

  const row: Stat[] = stats ? [
    { n: stats.lives.completed, label: stats.lives.completed === 1 ? 'show' : 'shows', value: stats.lives.completed },
    { n: stats.reels.completed, label: stats.reels.completed === 1 ? 'clip' : 'clips', value: stats.reels.completed },
    { n: stats.newFollowers, label: stats.newFollowers === 1 ? 'new follower' : 'new followers', value: stats.newFollowers },
    { n: stats.earnings.threads, label: 'earned', value: `$${stats.earnings.usd}` },
  ].filter((s) => s.n > 0) : [];

  return (
    <Layout title="Playbook">
      <Head><title>Playbook - Be With Me</title></Head>
      <div className="mx-auto max-w-[630px] px-4">
        {failed === 'creator' ? (
          <EmptyLine title="Set up your creator page first" action={{ label: 'Set up my page', href: '/become-creator', gold: true }} />
        ) : failed ? (
          <EmptyLine title="Can't load your playbook" detail="Check your connection and try again." action={{ label: 'Try again', onClick: load }} />
        ) : !days ? (
          <p role="status" className="py-7 text-body text-secondary">Loading</p>
        ) : (
          <>
            <p className="pt-3 text-body text-secondary">
              A plan for three days this week. Change anything, and tick what you&apos;ve done.
              {bestTime ? ` Your fullest shows start around ${bestTime}.` : ''}
            </p>
            {row.length > 0 && <section aria-label="This week so far"><StatRow stats={row} className="pt-6" /></section>}
            {note && <p role="alert" className="pt-4 text-body text-live">{note}</p>}
            {days.map((d) => (
              <section key={d.day} aria-label={DAY[d.day]} className="pt-7">
                <h2 className="t-h2 pb-1">{DAY[d.day] ?? d.day}</h2>
                {d.tasks.map((t) => {
                  const w = words(t);
                  return (
                    <div key={t.id} className="flex items-center gap-1 border-t border-hairline first-of-type:border-t-0">
                      <button type="button" role="checkbox" aria-checked={t.completed} aria-label={`Done: ${w.title}`} onClick={() => toggle(t)}
                        className="-ml-2 flex h-11 w-11 flex-none items-center justify-center active:opacity-60">
                        <span className={`flex h-7 w-7 items-center justify-center rounded-full ${t.completed ? 'bg-[rgb(var(--fg))] text-ground' : 'shadow-[inset_0_0_0_2px_var(--text-tertiary)]'}`}>
                          {t.completed && <Check aria-hidden className="h-4 w-4" strokeWidth={2.8} />}
                        </span>
                      </button>
                      <button type="button" onClick={() => { setTitle(w.title); setDetail(w.detail); setSaveError(''); setEditing(t); }} aria-label={`Change: ${w.title}`}
                        className="min-h-[72px] min-w-0 flex-1 py-2.5 text-left active:opacity-60">
                        <span className={`t-name block break-words ${t.completed ? 'text-secondary' : ''}`}>{w.title}</span>
                        <span className="block text-body text-secondary">{KIND[t.type]}{w.detail ? `. ${w.detail}` : ''}</span>
                      </button>
                    </div>
                  );
                })}
              </section>
            ))}
            <div className="pb-2 pt-8">
              {resetting ? (
                <>
                  <p className="text-body text-secondary">This puts back the starter plan and clears your ticks and changes.</p>
                  <div className="mt-3 flex flex-wrap gap-3">
                    <button type="button" onClick={() => setResetting('')} className="q-btn q-btn-quiet flex-1">Keep mine</button>
                    <button type="button" onClick={reset} aria-busy={resetting === 'busy' || undefined} className="q-btn q-btn-quiet flex-1 !text-live">{resetting === 'busy' ? 'Starting over' : 'Start over'}</button>
                  </div>
                </>
              ) : (
                <button type="button" onClick={() => setResetting('ask')} className="q-btn q-btn-quiet">Start over</button>
              )}
            </div>
          </>
        )}
      </div>
      <GlassBottomSheet open={!!editing} onClose={() => setEditing(null)} title="Change this" maxHeight="85vh" locked={saving}>
        <label htmlFor={`${id}-t`} className="t-name block pb-2">Title</label>
        <input id={`${id}-t`} value={title} maxLength={100} onChange={(e) => { setTitle(e.target.value); setSaveError(''); }}
          aria-invalid={saveError ? true : undefined} aria-describedby={saveError ? `${id}-e` : undefined} className="input-field !bg-ink-800" />
        <label htmlFor={`${id}-d`} className="t-name block pb-2 pt-4">Notes</label>
        <textarea id={`${id}-d`} rows={3} maxLength={300} value={detail} onChange={(e) => setDetail(e.target.value)} className="input-field resize-none !bg-ink-800" />
        {saveError && <p id={`${id}-e`} role="alert" className="pt-2 text-body text-live">{saveError}</p>}
        <button type="button" onClick={save} aria-busy={saving || undefined} className="q-btn q-btn-gold q-btn-lg mt-5 w-full">{saving ? 'Saving' : 'Save'}</button>
      </GlassBottomSheet>
    </Layout>
  );
}
