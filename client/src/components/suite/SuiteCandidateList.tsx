import { useEffect, useId, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { Face } from '@/components/ui/Face';
import { apiFetch } from '@/utils/api';

const TIER: Record<string, string> = { SUPPORTER: 'Supporter', VIP: 'VIP', INNER_CIRCLE: 'Inner Circle' };
const MODES = [['manual', 'I pick'], ['weighted', 'Most active'], ['randomized', 'Random']] as const;

interface SuiteCandidateListProps {
  streamId: string;
  maxGuests: number;
  onInvitesSent: (userIds: string[]) => void;
}

/** Choose who comes on camera: members from the list, or anyone by name. */
export function SuiteCandidateList({ streamId, maxGuests, onInvitesSent }: SuiteCandidateListProps) {
  const [candidates, setCandidates] = useState<any[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [mode, setMode] = useState<(typeof MODES)[number][0]>('manual');

  useEffect(() => {
    let live = true;
    apiFetch(`/api/streams/${streamId}/suite/candidates`)
      .then((d) => { if (live) { setCandidates(d.candidates || []); setState('ready'); } })
      .catch(() => { if (live) setState('failed'); });
    return () => { live = false; };
  }, [streamId]);

  function toggle(userId: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(userId)) next.delete(userId);
      else if (next.size < maxGuests) next.add(userId);
      return next;
    });
  }

  async function choose() {
    setBusy(true); setError('');
    try {
      const d = await apiFetch(`/api/streams/${streamId}/suite/select`, { method: 'POST', body: JSON.stringify({ mode, count: maxGuests }) });
      setSelected(new Set((d.selected || []).map((u: any) => u.id)));
    } catch (err: any) {
      setError(err.message || "Couldn't choose. Try again.");
    } finally { setBusy(false); }
  }

  async function send() {
    if (!selected.size) return;
    setBusy(true); setError('');
    try {
      const userIds = Array.from(selected);
      await apiFetch(`/api/streams/${streamId}/suite/invite`, { method: 'POST', body: JSON.stringify({ userIds }) });
      onInvitesSent(userIds);
    } catch (err: any) {
      setError(err.message || "Invites didn't send. Try again.");
    } finally { setBusy(false); }
  }

  return (
    <div className="space-y-4">
      {/* An invite by name goes out at once. DO NOT auto-join the host here: that
          hides this list and caps the show at one guest. */}
      <InviteByName streamId={streamId} />

      {state === 'failed' && <p className="text-body text-secondary">Can&apos;t load your members right now. You can still invite by name.</p>}
      {state === 'ready' && candidates.length === 0 && <p className="text-body text-secondary">No members yet. Invite someone by name.</p>}
      {candidates.length > 0 && (
        <div>
          <h3 className="t-name">Your members</h3>
          <p className="text-body text-secondary">Choose up to {maxGuests}.</p>
          <div role="group" aria-label="How to choose" className="mt-3 flex flex-wrap gap-2">
            {MODES.map(([m, label]) => (
              <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)}
                className={`min-h-[44px] rounded-full px-4 text-body font-medium active:opacity-60 ${mode === m ? 'bg-[rgb(var(--fg))] text-ground' : 'bg-ink-800'}`}>
                {label}
              </button>
            ))}
          </div>
          {mode !== 'manual' && (
            <button type="button" onClick={choose} aria-busy={busy || undefined} className="q-btn q-btn-quiet mt-3 w-full">Choose for me</button>
          )}
          <div className="mt-2">
            {candidates.map((c) => {
              const on = selected.has(c.userId);
              return (
                <button key={c.userId} type="button" aria-pressed={on} disabled={mode !== 'manual'} onClick={() => toggle(c.userId)}
                  className="flex min-h-[64px] w-full items-center gap-3 border-t border-hairline py-2 text-left first:border-t-0 active:opacity-60">
                  <Face hueKey={c.user?.username} name={c.user?.displayName || '?'} src={c.user?.avatarUrl} />
                  <span className="min-w-0 flex-1">
                    <span className="t-name block truncate">{c.user?.displayName}</span>
                    <span className="block truncate text-body text-secondary">{TIER[c.tierName] ?? 'Member'}</span>
                  </span>
                  <span aria-hidden className={`flex h-7 w-7 flex-none items-center justify-center rounded-full ${on ? 'bg-[rgb(var(--fg))] text-ground' : 'bg-ink-800'}`}>
                    {on && <Check className="h-4 w-4" strokeWidth={2.6} />}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
      {error && <p role="alert" className="text-body text-live">{error}</p>}
      {selected.size > 0 && (
        <button type="button" onClick={send} aria-busy={busy || undefined} className="q-btn q-btn-gold q-btn-lg w-full">
          {busy ? 'Sending' : selected.size === 1 ? 'Send 1 invite' : `Send ${selected.size} invites`}
        </button>
      )}
    </div>
  );
}

interface Person { id: string; username: string; displayName: string; avatarUrl?: string | null }

/** Search as you type; Invite sends straight away. */
function InviteByName({ streamId }: { streamId: string }) {
  const id = useId();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Person[] | null>(null);
  const [sending, setSending] = useState<string | null>(null);
  const [invited, setInvited] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const asked = useRef('');
  useEffect(() => () => clearTimeout(timer.current), []);

  function search(value: string) {
    setQuery(value);
    setError('');
    clearTimeout(timer.current);
    const q = value.trim().replace('@', '');
    asked.current = q;
    if (q.length < 2) { setResults(null); return; }
    timer.current = setTimeout(async () => {
      try {
        const d = await apiFetch<{ users: Person[] }>(`/api/search?q=${encodeURIComponent(q)}`);
        if (asked.current === q) setResults((d.users || []).slice(0, 8));
      } catch {
        if (asked.current === q) { setResults(null); setError("Search isn't working right now."); }
      }
    }, 300);
  }

  async function invite(p: Person) {
    if (sending || invited.has(p.id)) return;
    setSending(p.id); setError('');
    try {
      await apiFetch(`/api/streams/${streamId}/suite/invite-by-username`, { method: 'POST', body: JSON.stringify({ username: p.username }) });
      setInvited((s) => new Set([...s, p.id]));
    } catch (err: any) {
      setError(err.message || "The invite didn't send. Try again.");
    } finally { setSending(null); }
  }

  return (
    <div>
      <label htmlFor={id} className="t-name block pb-2">Invite by name</label>
      <input id={id} value={query} onChange={(e) => search(e.target.value)} placeholder="Name or username" autoComplete="off" autoCapitalize="none"
        aria-describedby={error ? `${id}-e` : undefined} className="input-field !bg-ink-800" />
      {error && <p id={`${id}-e`} role="alert" className="pt-2 text-body text-live">{error}</p>}
      {results && results.length === 0 && <p className="pt-3 text-body text-secondary">Nobody by that name.</p>}
      {results?.map((p) => (
        <div key={p.id} className="flex min-h-[64px] items-center gap-3 border-b border-hairline py-2">
          <Face hueKey={p.username} name={p.displayName} src={p.avatarUrl} />
          <span className="min-w-0 flex-1">
            <span className="t-name block truncate">{p.displayName}</span>
            <span className="block truncate text-body text-secondary">{p.username}</span>
          </span>
          <button type="button" onClick={() => invite(p)} disabled={invited.has(p.id)} aria-busy={sending === p.id || undefined} className="q-btn q-btn-sm q-btn-quiet">
            {invited.has(p.id) ? 'Invited' : 'Invite'}
          </button>
        </div>
      ))}
    </div>
  );
}
