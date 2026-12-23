import Link from 'next/link';
import { useRouter } from 'next/router';
import { useEffect, useState } from 'react';
import { ShowPoster } from '@/components/stage/ShowPoster';
import { personHue } from '@/lib/hue';
import { useReminder } from '@/hooks/useReminder';
import { toShow, type Show } from '@/lib/shows';
import { ApiError, apiFetch } from '@/utils/api';

// Our own show links only: that host, that path, nothing after the id but a
// query or a trailing slash. "notbewithme.live" and "bewithme.live.evil.com" do not match.
const LINK = /(^|\s)((?:https?:\/\/)?bewithme\.live\/class\/([A-Za-z0-9_-]+)\/?(?:\?[^\s]*)?)(?=$|[\s,.!?)])/i;

export interface ShowLink {
  id: string;
  /** What the person wrote around the link; empty when the message is only the link. */
  before: string;
  after: string;
  link: string;
}

/** Finds the first show link in a message. */
export function findShowLink(text: string): ShowLink | null {
  const m = LINK.exec(text);
  if (!m) return null;
  const at = m.index + m[1].length;
  return { id: m[3], link: m[2], before: text.slice(0, at).trim(), after: text.slice(at + m[2].length).trim() };
}

type LinkedShow = { show: Show; endedAt: string | null };
type Loaded = LinkedShow | 'gone';
// The thread is read again every few seconds: one request per show is enough.
const cache = new Map<string, Promise<Loaded>>();

function load(id: string): Promise<Loaded> {
  let p = cache.get(id);
  if (!p) {
    p = apiFetch<{ stream: any }>(`/api/streams/${id}`)
      .then((d): Loaded => ({ show: toShow(d.stream), endedAt: d.stream.endedAt ?? null }))
      .catch((err): Loaded => {
        // A lost connection may be fine next time; a missing or blocked show stays gone.
        if (!(err instanceof ApiError)) cache.delete(id);
        return 'gone';
      });
    cache.set(id, p);
  }
  return p;
}

/** undefined while loading, null when there is no show to draw (print the plain link then). */
export function useLinkedShow(id: string | undefined): LinkedShow | undefined | null {
  const [state, setState] = useState<Loaded | undefined>(undefined);
  useEffect(() => {
    if (!id) return;
    let on = true;
    setState(undefined);
    load(id).then((s) => { if (on) setState(s); });
    return () => { on = false; };
  }, [id]);
  return state === 'gone' ? null : state;
}

/**
 * A show link in a conversation, drawn as the show's poster. The person who
 * got it can set a reminder; the person who sent it sees "Sent".
 */
export function ShowMessageCard({ show, endedAt, sent }: { show: Show; endedAt: string | null; sent: boolean }) {
  const router = useRouter();
  const { mine, busy, error, toggle } = useReminder(show.status === 'SCHEDULED' && !sent ? show.id : undefined);
  const page = `/class/${show.id}`;

  if (show.status === 'ENDED' || show.status === 'ARCHIVED') {
    const day = endedAt && new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date(endedAt));
    return (
      <Link href={page} className="block rounded-[22px] bg-ink-900 px-4 py-3.5 transition-opacity duration-[90ms] active:opacity-60">
        <span className="t-name line-clamp-2 block break-words text-primary">{show.title || show.creator.displayName}</span>
        <span className="mt-0.5 block text-body text-secondary">{show.creator.displayName}. {day ? `Was live ${day}` : 'This show is over'}</span>
      </Link>
    );
  }

  const live = show.status === 'LIVE';
  return (
    <div>
      <div className="relative">
        <ShowPoster
          show={show}
          size="card"
          mine={mine}
          remindBusy={busy}
          onRemind={sent ? undefined : toggle}
          onOpen={live && !sent ? () => router.push(`/stream/${show.id}`) : undefined}
          className="!rounded-[22px]"
        />
        {/* The poster opens the show's page; its own buttons stay on top. */}
        <Link
          href={live ? `/stream/${show.id}` : page}
          aria-label={`Open ${show.title || `${show.creator.displayName}'s show`}`}
          className="absolute inset-x-0 top-0 rounded-t-[22px]"
          style={{ bottom: sent ? 0 : 72 }}
        />
        {sent && <span data-hue={personHue(show.creator.username)} className="pointer-events-none absolute bottom-4 right-4 bg-hue-field pl-3 text-body text-primary">Sent</span>}
      </div>
      {error && <p role="alert" className="mt-1.5 px-1 text-label font-normal text-live">{error}</p>}
    </div>
  );
}
