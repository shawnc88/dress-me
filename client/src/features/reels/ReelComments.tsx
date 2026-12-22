import { useState, useEffect } from 'react';
import { useRouter } from 'next/router';
import { ArrowUp } from 'lucide-react';
import { EmptyLine } from '@/components/ui/EmptyLine';
import { Face } from '@/components/ui/Face';
import { GlassBottomSheet } from '@/components/ui/GlassBottomSheet';
import { apiFetch } from '@/utils/api';
import { getStoredUser } from '@/utils/authUser';

interface Comment {
  id: string;
  content: string;
  createdAt: string;
  user: { id: string; username: string; displayName: string; avatarUrl?: string | null } | null;
}

interface ReelCommentsProps {
  open: boolean;
  reelId: string;
  onClose: () => void;
  /** One more comment on this clip, written here. */
  onAdded?: () => void;
}

/** What people wrote under a clip, and a field to answer. */
export function ReelComments({ open, reelId, onClose, onAdded }: ReelCommentsProps) {
  const router = useRouter();
  const [comments, setComments] = useState<Comment[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(false);
  const [signedIn, setSignedIn] = useState(true);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setSignedIn(!!localStorage.getItem('token'));
    setFailed(false);
    apiFetch<{ comments: Comment[] }>(`/api/reels/${reelId}/comments`)
      .then((d) => { if (live) setComments(d.comments || []); })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [open, reelId, tries]);
  useEffect(() => { setComments(null); setText(''); setError(false); }, [reelId]);

  async function send() {
    const content = text.trim();
    if (!content || sending) return;
    setSending(true);
    setError(false);
    try {
      const { comment } = await apiFetch<{ comment: Comment }>(`/api/reels/${reelId}/comment`, { method: 'POST', body: JSON.stringify({ content }) });
      setComments((prev) => [{ ...comment, user: getStoredUser() as Comment['user'] }, ...(prev ?? [])]);
      setText('');
      onAdded?.();
    } catch {
      setError(true); // the words stay in the field
    } finally {
      setSending(false);
    }
  }

  return (
    <GlassBottomSheet open={open} onClose={onClose} title="Comments" maxHeight="70vh">
      <div className="min-h-[168px]">
        {failed && !comments ? (
          <EmptyLine title="Comments didn't load." action={{ label: 'Try again', onClick: () => setTries((n) => n + 1) }} className="!pt-3" />
        ) : comments?.length === 0 ? (
          <EmptyLine title="No comments yet" className="!pt-3" />
        ) : (
          <ul className="pb-3 pt-1">
            {(comments ?? []).map((c) => (
              <li key={c.id} className="flex gap-3 py-2">
                <Face name={c.user?.displayName || '?'} src={c.user?.avatarUrl} size={36} />
                <div className="min-w-0 flex-1">
                  <p className="text-body">
                    <span className="font-[650] text-primary">{c.user?.displayName || 'Someone'}</span>{' '}
                    <span className="text-label font-normal text-tertiary">{new Date(c.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span>
                  </p>
                  <p className="break-words text-chat text-primary">{c.content}</p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="sticky bottom-0 bg-ink-900 pt-2">
        {error && <p id="comment-error" role="alert" className="pb-2 text-body text-secondary">Comment didn&apos;t send. Try again.</p>}
        {signedIn ? (
          <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); send(); }}>
            <label htmlFor="comment" className="sr-only">Your comment</label>
            <input
              id="comment"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Say something"
              autoComplete="off"
              enterKeyHint="send"
              maxLength={500}
              aria-describedby={error ? 'comment-error' : undefined}
              className="h-12 min-w-0 flex-1 rounded-full bg-ink-950 px-[18px] text-chat text-primary placeholder:text-tertiary focus:outline-none focus:ring-2 focus:ring-gold-400"
            />
            <button type="submit" disabled={!text.trim()} aria-busy={sending || undefined} aria-label={sending ? 'Sending' : 'Send comment'} className="q-btn q-btn-gold !h-12 !w-12 flex-none !p-0">
              <ArrowUp aria-hidden size={22} strokeWidth={2.2} />
            </button>
          </form>
        ) : (
          <button type="button" onClick={() => router.push('/auth/login')} className="q-btn q-btn-lg q-btn-quiet w-full">Sign in to comment</button>
        )}
      </div>
    </GlassBottomSheet>
  );
}
