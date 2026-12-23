import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Face } from '@/components/ui/Face';
import type { RoomPerson } from '@/hooks/useRoomPeople';
import { apiFetch } from '@/utils/api';

const TIER: Record<string, string> = { SUPPORTER: 'Supporter', VIP: 'VIP', INNER_CIRCLE: 'Inner Circle' };
const STATE = { invited: 'Invited', joining: 'Joining', on: 'On camera' } as const;

interface Person { id: string; username: string; displayName: string; avatarUrl?: string | null }
interface Guest extends Person { state: keyof typeof STATE }

interface GuestPickerProps {
  streamId: string;
  maxGuests: number;
  /** Who is watching right now. */
  people: RoomPerson[];
}

/** Who is on camera, and who could be: people here first, then members, then anyone by name. */
export function GuestPicker({ streamId, maxGuests, people }: GuestPickerProps) {
  const [guests, setGuests] = useState<Guest[]>([]);
  const [members, setMembers] = useState<(Person & { tier: string })[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');

  const read = useCallback(
    () => apiFetch<{ guests?: Guest[] }>(`/api/streams/${streamId}/suite/status`).then((d) => setGuests(d.guests ?? [])).catch(() => {}),
    [streamId],
  );
  useEffect(() => {
    void read();
    const t = setInterval(read, 4000);
    return () => clearInterval(t);
  }, [read]);
  useEffect(() => {
    let live = true;
    apiFetch<{ candidates: any[] }>(`/api/streams/${streamId}/suite/candidates`)
      .then((d) => { if (live) setMembers((d.candidates ?? []).filter((c) => c.user).map((c) => ({ ...c.user, tier: TIER[c.tierName] ?? 'Member' }))); })
      .catch(() => {}); // people here, and search, still work
    return () => { live = false; };
  }, [streamId]);

  async function act(id: string, path: 'invite' | 'remove-guest', body: object) {
    if (busy) return;
    setBusy(id);
    setError('');
    try {
      await apiFetch(`/api/streams/${streamId}/suite/${path}`, { method: 'POST', body: JSON.stringify(body) });
      await read();
    } catch (err: any) {
      setError(err?.statusCode ? err.message : "That didn't work. Check your connection and try again.");
    } finally { setBusy(null); }
  }

  const full = guests.length >= maxGuests;
  const placed = new Set(guests.map((g) => g.id));
  const here = people.filter((p) => !p.isMe && !placed.has(p.id));
  const others = members.filter((m) => !placed.has(m.id) && !people.some((p) => p.id === m.id));
  const inviteButton = (p: Person) => (placed.has(p.id)
    ? <span className="flex-none text-body text-secondary">{STATE[guests.find((g) => g.id === p.id)!.state]}</span>
    : (
      <button type="button" onClick={() => act(p.id, 'invite', { userIds: [p.id] })} disabled={full} aria-busy={busy === p.id || undefined} aria-label={`Invite ${p.displayName}`} className="q-btn q-btn-sm q-btn-quiet flex-none">
        {busy === p.id ? 'Inviting' : 'Invite'}
      </button>
    ));

  return (
    <div className="space-y-5">
      {error && <p role="alert" className="text-body text-live">{error}</p>}
      {guests.length > 0 && (
        <section>
          <h3 className="t-name">With you</h3>
          {guests.map((g) => (
            <PersonRow key={g.id} person={g} detail={STATE[g.state]}>
              <button type="button" onClick={() => act(g.id, 'remove-guest', { userId: g.id })} aria-busy={busy === g.id || undefined}
                aria-label={g.state === 'invited' ? `Cancel the invite for ${g.displayName}` : `Take ${g.displayName} off camera`} className="q-btn q-btn-sm q-btn-quiet flex-none">
                {g.state === 'invited' ? 'Cancel' : 'Take off camera'}
              </button>
            </PersonRow>
          ))}
          {full && <p className="pt-2 text-body text-secondary">All {maxGuests} places are taken.</p>}
        </section>
      )}
      {here.length > 0 && (
        <section>
          <h3 className="t-name">In your show now</h3>
          {here.map((p) => <PersonRow key={p.id} person={p} detail={p.username}>{inviteButton(p)}</PersonRow>)}
        </section>
      )}
      <InviteByName>{inviteButton}</InviteByName>
      {others.length > 0 && (
        <section>
          <h3 className="t-name">Your members</h3>
          <p className="text-body text-secondary">Not in your show right now.</p>
          {others.map((m) => <PersonRow key={m.id} person={m} detail={m.tier}>{inviteButton(m)}</PersonRow>)}
        </section>
      )}
    </div>
  );
}

function PersonRow({ person, detail, children }: { person: Person; detail: string; children: ReactNode }) {
  return (
    <div className="flex min-h-[64px] items-center gap-3 border-b border-hairline py-2">
      <Face hueKey={person.username} name={person.displayName} src={person.avatarUrl} />
      <span className="min-w-0 flex-1">
        <span className="t-name block truncate">{person.displayName}</span>
        <span className="block truncate text-body text-secondary">{detail}</span>
      </span>
      {children}
    </div>
  );
}

/** Search as you type. */
function InviteByName({ children }: { children: (p: Person) => ReactNode }) {
  const id = useId();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Person[] | null>(null);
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

  return (
    <section>
      <label htmlFor={id} className="t-name block pb-2">Invite by name</label>
      <input id={id} value={query} onChange={(e) => search(e.target.value)} placeholder="Name or username" autoComplete="off" autoCapitalize="none"
        aria-describedby={error ? `${id}-e` : undefined} className="input-field !bg-ink-800" />
      {error && <p id={`${id}-e`} role="alert" className="pt-2 text-body text-live">{error}</p>}
      {results && results.length === 0 && <p className="pt-3 text-body text-secondary">Nobody by that name.</p>}
      {results?.map((p) => <PersonRow key={p.id} person={p} detail={p.username}>{children(p)}</PersonRow>)}
    </section>
  );
}
