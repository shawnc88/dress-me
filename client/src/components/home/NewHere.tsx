import { useEffect, useState } from 'react';
import Link from 'next/link';
import { RingAvatar } from '@/components/ui/RingAvatar';
import { apiFetch } from '@/utils/api';

export interface Newcomer {
  creatorId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
}

/** Who joined lately, asked each time the place that shows them opens. Empty when there is no answer. */
export const useNewcomers = (open: boolean) => usePeople('/api/creators/new', open);

/**
 * Who posted lately and may be suggested. The server picks them: whoever is in
 * the feed is not always somebody to suggest.
 */
export const useRecentPosters = (open: boolean) => usePeople('/api/creators/recent', open);

function usePeople(path: string, open: boolean): Newcomer[] {
  const [people, setPeople] = useState<Newcomer[]>([]);
  useEffect(() => {
    if (!open) return;
    let gone = false;
    apiFetch<{ people?: Newcomer[] }>(path)
      .then((d) => { if (!gone && Array.isArray(d?.people)) setPeople(d.people); })
      .catch(() => {});
    return () => { gone = true; };
  }, [path, open]);
  return people;
}

interface NewHereProps {
  people: Newcomer[];
  followed: Record<string, boolean>;
  onToggle: (creatorId: string) => void;
}

/** People who joined lately, in a row that scrolls sideways. Nobody new: no row. */
export function NewHere({ people, followed, onToggle }: NewHereProps) {
  if (!people.length) return null;
  return (
    <section aria-labelledby="new-here" className="pb-2 pt-2">
      <h2 id="new-here" className="t-name text-primary">New here</h2>
      <ul data-pager-exempt-x className="scrollbar-hide-touch -mx-4 mt-3 flex gap-3 overflow-x-auto overflow-y-hidden px-4 pb-2" style={{ touchAction: 'pan-x pan-y' }}>
        {people.map((p) => {
          const on = !!followed[p.creatorId];
          return (
            <li key={p.creatorId} className="w-[104px] flex-none text-center">
              <Link href={`/profile/${p.username}`} className="block active:opacity-60">
                <span className="flex h-[76px] justify-center"><RingAvatar name={p.displayName} avatarUrl={p.avatarUrl} hueKey={p.username} size={76} /></span>
                <span className="mt-1.5 block truncate text-label text-primary">{p.displayName}</span>
              </Link>
              <button
                type="button"
                onClick={() => onToggle(p.creatorId)}
                aria-pressed={on}
                aria-label={on ? `Following ${p.displayName}` : `Follow ${p.displayName}`}
                className={`q-btn q-btn-quiet mt-1.5 w-full !px-2 ${on ? '!text-[rgb(var(--fg)/.6)]' : ''}`}
              >
                {on ? 'Following' : 'Follow'}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
