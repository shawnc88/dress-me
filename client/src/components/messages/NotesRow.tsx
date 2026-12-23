import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/router';
import { Plus } from 'lucide-react';
import { Face } from '@/components/ui/Face';
import { apiFetch } from '@/utils/api';

// Notes: up to 60 characters, gone after 24 hours, one per person, seen by followers.

interface NoteItem {
  id: string;
  text: string;
  mine: boolean;
  user: { id: string; username: string; displayName: string; avatarUrl?: string | null };
}

const LIMIT = 60;

/** Bump refreshKey to read the notes again; one being written stays. */
export function NotesRow({ refreshKey = 0 }: { refreshKey?: number }) {
  const router = useRouter();
  const [notes, setNotes] = useState<NoteItem[] | null>(null);
  const [composing, setComposing] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    if (!localStorage.getItem('token')) return;
    apiFetch<{ notes: NoteItem[] }>('/api/notes').then((d) => setNotes(d.notes ?? [])).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load, refreshKey]);

  const mine = notes?.find((n) => n.mine);

  async function save() {
    // Checked here rather than with `required`, whose bubble looks broken in the app.
    const text = draft.trim();
    if (!text || busy) return;
    setBusy(true);
    setError('');
    try {
      await apiFetch('/api/notes', { method: 'POST', body: JSON.stringify({ text: text.slice(0, LIMIT) }) });
      setComposing(false);
      setDraft('');
      load();
    } catch {
      setError("Your note didn't post. Try again.");
    }
    setBusy(false);
  }

  async function remove() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await apiFetch('/api/notes/mine', { method: 'DELETE' });
      load();
    } catch {
      setError("Your note wasn't removed. Try again.");
    }
    setBusy(false);
  }

  async function open(userId: string) {
    setError('');
    try {
      const d = await apiFetch<{ conversationId: string }>('/api/messages/open', { method: 'POST', body: JSON.stringify({ recipientId: userId }) });
      router.push(`/messages/${d.conversationId}`);
    } catch {
      setError("That conversation didn't open. Try again.");
    }
  }

  if (!notes) return null;

  const row = 'flex min-h-[64px] w-full items-center gap-3 border-t border-hairline py-2.5 text-left';
  return (
    <section>
      <h2 className="t-h2">Notes</h2>
      <p className="mb-2 mt-0.5 text-body text-secondary">A line your followers see here for a day</p>

      {composing ? (
        <form className="pb-3" onSubmit={(e) => { e.preventDefault(); save(); }}>
          <label htmlFor="note" className="sr-only">Your note</label>
          <input
            id="note"
            value={draft}
            onChange={(e) => setDraft(e.target.value.slice(0, LIMIT))}
            maxLength={LIMIT}
            placeholder="On at 9 tonight"
            autoFocus
            autoComplete="off"
            enterKeyHint="done"
            className="input-field"
          />
          <div className="mt-2.5 flex items-center gap-2.5">
            <span className="mr-auto text-label font-normal tabular-nums text-tertiary">{LIMIT - draft.length} left</span>
            <button type="button" onClick={() => { setComposing(false); setDraft(''); setError(''); }} className="q-btn q-btn-quiet">Cancel</button>
            <button type="submit" disabled={!draft.trim() || busy} aria-busy={busy || undefined} className="q-btn q-btn-gold">{busy ? 'Posting' : 'Post'}</button>
          </div>
        </form>
      ) : mine ? (
        <div className={row}>
          <Face hueKey={mine.user.username} name={mine.user.displayName} src={mine.user.avatarUrl} size={44} />
          <span className="min-w-0 flex-1">
            <span className="t-name block">You</span>
            <span className="block break-words text-body text-secondary">{mine.text}</span>
          </span>
          <button type="button" onClick={remove} disabled={busy} aria-label="Remove your note" className="q-btn q-btn-sm q-btn-quiet">Remove</button>
        </div>
      ) : (
        <button type="button" onClick={() => setComposing(true)} className={`${row} transition-opacity duration-[90ms] active:opacity-60`}>
          <span aria-hidden className="flex h-11 w-11 flex-none items-center justify-center rounded-full bg-ink-800"><Plus className="h-5 w-5" strokeWidth={1.9} /></span>
          <span className="t-name">Leave a note</span>
        </button>
      )}
      {error && <p role="alert" className="py-2 text-body text-live">{error}</p>}

      {notes.filter((n) => !n.mine).map((n) => (
        <button key={n.id} type="button" onClick={() => open(n.user.id)} className={`${row} transition-opacity duration-[90ms] active:opacity-60`}>
          <Face hueKey={n.user.username} name={n.user.displayName} src={n.user.avatarUrl} size={44} />
          <span className="min-w-0 flex-1">
            <span className="t-name block truncate">{n.user.displayName}</span>
            <span className="block break-words text-body text-secondary">{n.text}</span>
          </span>
        </button>
      ))}
    </section>
  );
}
