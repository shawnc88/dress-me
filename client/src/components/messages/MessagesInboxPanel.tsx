import Link from 'next/link';
import { useRouter } from 'next/router';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
// Straight from the file: the list must not wait for a lazy wrapper.
import PullToRefresh from '@/components/touch/PullToRefresh';
import { NotesRow } from '@/components/messages/NotesRow';
import { findShowLink } from '@/components/messages/ShowMessageCard';
import { ShowPoster } from '@/components/stage/ShowPoster';
import { EmptyLine } from '@/components/ui/EmptyLine';
import { NotificationBell } from '@/components/ui/NotificationBell';
import { personHue } from '@/lib/hue';
import { useReminder } from '@/hooks/useReminder';
import { fetchShows, showState, type Show } from '@/lib/shows';
import { apiFetch } from '@/utils/api';
import { connectSocket } from '@/utils/socket';

interface Person { id: string; username: string; displayName: string; avatarUrl: string | null }

interface ConvItem {
  id: string;
  otherUser: Person;
  lastMessage: string | null;
  lastSenderId?: string | null;
  lastAt: string;
  unreadCount: number;
}

/**
 * The Messages inbox. Lives in two places: the /messages route and, `embedded`,
 * a panel of the home pager. Embedded it never leaves the page when signed out
 * (it says so instead) and shows a way back to the feed.
 */
export function MessagesInboxPanel({ embedded = false, onBack }: { embedded?: boolean; onBack?: () => void }) {
  const router = useRouter();
  const [conversations, setConversations] = useState<ConvItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [loggedOut, setLoggedOut] = useState(false);
  const [people, setPeople] = useState<Person[] | null>(null);
  const [show, setShow] = useState<Show | null>(null);

  const [round, setRound] = useState(0);

  const read = useCallback(async () => {
    const d = await apiFetch<{ conversations: ConvItem[] }>('/api/messages');
    setConversations(d.conversations ?? []);
    setFailed(false);
  }, []);
  const load = useCallback(() => { read().catch(() => setFailed(true)); }, [read]);
  /** Pulled down: the same list again, then what hangs off it. A failure is said, and the old list stays. */
  const refresh = useCallback(async () => { await read(); setRound((n) => n + 1); }, [read]);

  useEffect(() => {
    const token = localStorage.getItem('token');
    if (!token) {
      // The standalone page goes to sign-in; the pager panel must never take
      // the person off the home screen.
      if (embedded) setLoggedOut(true);
      else router.push('/auth/login');
      return;
    }
    load();
    // Keep the list and unread dots current while it is open.
    const socket = connectSocket(token);
    socket.on('dm:new', load);
    return () => { socket.off('dm:new', load); };
  }, [router, embedded, load]);

  // Who to say hello to, and the next show worth a reminder. Read once, after
  // the list itself: neither may hold it up or break it.
  const ready = conversations !== null;
  const known = useRef<ConvItem[]>([]);
  known.current = conversations ?? [];
  useEffect(() => {
    if (!ready) return;
    let on = true;
    (async () => {
      const follows = new Set((await apiFetch<{ following: string[] }>('/api/feed/following')).following ?? []);
      if (!on) return;
      if (follows.size === 0) { setPeople([]); return; }
      nextShow(follows).then((s) => { if (on) setShow(s); }).catch(() => {});
      const list = await unmessaged(known.current, follows);
      if (on) setPeople(list);
    })().catch(() => { if (on) setPeople(null); });
    return () => { on = false; };
  }, [ready, round]);

  const empty = ready && conversations.length === 0;
  // In the home pager the panel scrolls by itself and belongs to Home, which has no pull.
  const pull = (list: ReactNode) => (embedded ? list : (
    <PullToRefresh onRefresh={refresh} disabled={!ready} className="min-h-[calc(100vh-60px)]">{list}</PullToRefresh>
  ));

  return (
    <div className={`${embedded ? 'min-h-full' : 'min-h-screen'} bg-ground text-primary`}>
      <header className={`sticky top-0 z-40 bg-ground ${embedded ? 'safe-area-pt' : ''}`}>
        <div className="mx-auto flex h-[60px] max-w-[630px] items-center pl-4 pr-1.5">
          <h1 className="t-h1 mr-auto">Messages</h1>
          {embedded ? (
            <button type="button" onClick={onBack} aria-label="Back to the feed" className="top-action">
              <ChevronRight className="h-6 w-6" strokeWidth={1.9} />
            </button>
          ) : <NotificationBell />}
        </div>
      </header>

      {pull(<div className="mx-auto max-w-[630px] px-4" style={{ paddingBottom: 'calc(var(--tabbar-h) + 28px)' }}>
        {loggedOut ? (
          <EmptyLine
            title="Sign in to see your messages."
            detail="Write to the people you watch, and hear back."
            action={{ label: 'Sign in', href: '/auth/login', gold: true }}
          />
        ) : failed && !ready ? (
          <EmptyLine title="Can't reach Be With Me." detail="Your messages are safe. Try again." action={{ label: 'Try again', onClick: load }} />
        ) : !ready ? (
          <div aria-label="Loading messages" className="pt-2">
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex h-20 items-center gap-3">
                <span className="h-[60px] w-11 flex-none rounded-[14px] bg-ink-900" />
                <span className="h-4 w-32 rounded bg-ink-900" />
              </div>
            ))}
          </div>
        ) : (
          <>
            {show && <NextShow show={show} />}

            {conversations.length > 0 && (
              <ul className="pt-1">
                {conversations.map((c) => (
                  <li key={c.id} className="border-t border-hairline first:border-t-0">
                    <Link href={`/messages/${c.id}`} className="flex h-20 items-center gap-3.5 transition-opacity duration-[90ms] active:opacity-60">
                      <Photo person={c.otherUser} className="h-[60px] w-11 rounded-[14px] text-[17px]" />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-baseline gap-3">
                          <span className="t-name min-w-0 flex-1 truncate">{c.otherUser.displayName}</span>
                          <span className="flex-none text-label font-normal text-tertiary">{when(c.lastAt)}</span>
                        </span>
                        <span className="mt-0.5 flex items-center gap-3">
                          <span className={`min-w-0 flex-1 truncate text-chat ${c.unreadCount > 0 ? 'text-primary' : 'text-secondary'}`}>
                            {c.lastMessage && c.lastSenderId && c.lastSenderId !== c.otherUser.id ? 'You: ' : ''}{preview(c.lastMessage)}
                          </span>
                          {c.unreadCount > 0 && (
                            <span className="h-2 w-2 flex-none rounded-full bg-gold-400"><span className="sr-only">{c.unreadCount} unread</span></span>
                          )}
                        </span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}

            {empty && people !== null && (
              people.length > 0
                ? <EmptyLine title="No messages yet." detail="Start with someone you follow." className="!pb-0" />
                : <EmptyLine title="No messages yet." detail="Follow someone and you can write to them here." action={{ label: 'Find people', href: '/search', gold: true }} />
            )}

            {people && people.length > 0 && <SayHello people={people} />}
            {!empty && people?.length === 0 && (
              <Link href="/search" className="q-btn q-btn-quiet mt-5">Find people</Link>
            )}

            <Section><NotesRow refreshKey={round} /></Section>
          </>
        )}
      </div>)}
    </div>
  );
}

function Section({ children }: { children: ReactNode }) {
  return <div className="pt-7">{children}</div>;
}

/** The soonest booked show from someone followed, with a reminder one tap away. */
function NextShow({ show }: { show: Show }) {
  const router = useRouter();
  const { mine, busy, error, toggle } = useReminder(show.id);
  return (
    <section aria-label="Next show" data-hue={personHue(show.creator.username)} className="on-field -mx-2 mb-2 rounded-2xl px-2.5 py-2">
      <ShowPoster show={show} size="strip" mine={mine} remindBusy={busy} onRemind={toggle} onOpen={() => router.push(`/class/${show.id}`)} className="[&_.q-btn]:!px-3" />
      {error && <p role="alert" className="pb-1.5 text-label font-normal text-live">{error}</p>}
    </section>
  );
}

function SayHello({ people }: { people: Person[] }) {
  const router = useRouter();
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState('');

  // Opens an empty conversation: nothing is ever sent for the person.
  async function open(p: Person) {
    if (opening) return;
    setOpening(p.id);
    setError('');
    try {
      const d = await apiFetch<{ conversationId: string }>('/api/messages/open', { method: 'POST', body: JSON.stringify({ recipientId: p.id }) });
      await router.push(`/messages/${d.conversationId}`);
    } catch {
      setError("That conversation didn't open. Try again.");
    }
    setOpening(null);
  }

  return (
    <section className="pt-7">
      <h2 className="t-h2">Say hello</h2>
      <p className="mt-0.5 text-body text-secondary">People you follow and have not messaged</p>
      {error && <p role="alert" className="mt-2 text-body text-live">{error}</p>}
      <div data-pager-exempt-x className="scrollbar-hide -mx-4 mt-3.5 flex gap-2.5 overflow-x-auto overflow-y-hidden px-4">
        {people.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => open(p)}
            aria-busy={opening === p.id || undefined}
            aria-label={`Message ${p.displayName}`}
            className="w-[138px] flex-none text-left transition-opacity duration-[90ms] active:opacity-60"
          >
            <Photo person={p} className="h-[184px] w-full rounded-2xl text-[44px]" />
            <span className="t-name mt-2 block truncate">{p.displayName}</span>
            <span className="q-btn q-btn-sm q-btn-quiet mt-2">{opening === p.id ? 'Opening' : 'Message'}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

/** A person's own picture, upright; the first letter of their name without one. */
function Photo({ person, className }: { person: Person; className: string }) {
  const [broken, setBroken] = useState(false);
  const photo = !!person.avatarUrl && !broken;
  return (
    <span aria-hidden data-hue={photo ? undefined : personHue(person.username)} className={`flex flex-none items-center justify-center overflow-hidden ${photo ? 'bg-ink-800' : 'bg-hue-field'} font-[650] text-primary ${className}`}>
      {photo ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={person.avatarUrl!} alt="" loading="lazy" draggable={false} onError={() => setBroken(true)} className="h-full w-full object-cover object-[50%_30%]" />
      ) : (Array.from(person.displayName.trim())[0] || '?').toUpperCase()}
    </span>
  );
}

/** Followed people with no message in either direction, up to 12. */
async function unmessaged(conversations: ConvItem[], follows: Set<string>): Promise<Person[]> {
  const written = new Set(conversations.map((c) => c.otherUser.id));
  // The one endpoint that lists people I follow with their pictures. It leaves
  // out hidden and blocked people. "dm" also covers conversations that were
  // opened and never written in; those still count as not messaged.
  const rows = await apiFetch<{ userId: string; username: string; displayName: string; avatarUrl: string | null; source: string }[]>('/api/plus/gift/recipients');
  const left = rows.filter((r) => !written.has(r.userId));
  const opened = left.filter((r) => r.source === 'dm').slice(0, 6);
  const followedToo = await Promise.all(opened.map((r) =>
    apiFetch<{ user: { creatorProfile?: { id: string } | null } }>(`/api/users/profile/${encodeURIComponent(r.username)}`)
      .then((d) => !!d.user.creatorProfile && follows.has(d.user.creatorProfile.id))
      .catch(() => false)));
  return left
    .filter((r) => r.source === 'following' || followedToo[opened.indexOf(r)])
    .slice(0, 12)
    .map((r) => ({ id: r.userId, username: r.username, displayName: r.displayName, avatarUrl: r.avatarUrl }));
}

/** The soonest show from someone I follow that I have not answered yet. */
async function nextShow(follows: Set<string>): Promise<Show | null> {
  const { upcoming } = await fetchShows();
  const booked = upcoming
    .filter((s) => follows.has(s.creator.creatorId) && ['upcoming', 'soon', 'starting'].includes(showState(s)))
    .slice(0, 5);
  for (const s of booked) {
    const r = await apiFetch<{ mine: boolean }>(`/api/streams/${s.id}/rsvps`);
    if (!r.mine) return s;
  }
  return null;
}

/** The last line, with a show link said in words. */
function preview(text: string | null): string {
  if (!text) return 'Nothing sent yet';
  const link = findShowLink(text);
  return link ? [link.before, link.after].filter(Boolean).join(' ') || 'A show to come to' : text;
}

/** "2:10 PM" today, "Sun" this week, then "Dec 4". */
function when(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (now.getTime() - d.getTime() < 6 * 86_400_000) return d.toLocaleDateString(undefined, { weekday: 'short' });
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
