import { ReactNode, useEffect, useState } from 'react';
import { Face } from '@/components/ui/Face';
import { ShowPoster } from '@/components/stage/ShowPoster';
import { firstName, shareShow, showState, type Show } from '@/lib/shows';
import { apiFetch } from '@/utils/api';

export interface YesPerson { id: string; username: string; displayName: string; avatarUrl: string | null }

/** Who asked to be reminded about this show. Only its owner gets names. Null until the first answer. */
export function useYes(showId: string | null | undefined): { count: number; people: YesPerson[] } | null {
  const [yes, setYes] = useState<{ count: number; people: YesPerson[] } | null>(null);
  useEffect(() => {
    setYes(null);
    if (!showId) return;
    let live = true;
    const read = () => apiFetch<{ count: number; people?: YesPerson[] }>(`/api/streams/${showId}/rsvps`)
      .then((d) => { if (live) setYes({ count: d.count, people: d.people ?? [] }); })
      .catch(() => {}); // say nothing rather than zero
    read();
    const t = setInterval(() => { if (!document.hidden) read(); }, 30_000);
    return () => { live = false; clearInterval(t); };
  }, [showId]);
  return yes;
}

type Shared = Awaited<ReturnType<typeof shareShow>>;

/** Share sheet for any other link (a recording, your own page), or a copy where there is none. */
export async function shareLink(text: string, url: string): Promise<Shared> {
  if (typeof navigator.share === 'function') {
    try { await navigator.share({ title: 'Be With Me', text, url }); return 'shared'; } catch (err) {
      if ((err as Error)?.name === 'AbortError') return 'cancelled';
    }
  }
  try { await navigator.clipboard.writeText(url); return 'copied'; } catch { return 'failed'; }
}

/** Runs a share and gives back a short note for the label of the button that did it. */
export function useShare(run: () => Promise<Shared>) {
  const [note, setNote] = useState('');
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(''), 2500);
    return () => clearTimeout(t);
  }, [note]);
  const share = async () => {
    const r = await run();
    if (r === 'copied') setNote('Link copied');
    if (r === 'failed') setNote("Couldn't share. Try again.");
  };
  return { share, note };
}

const GOAL = 3;

/** Three places, filled only by people who really said yes. */
export function YesPlaces({ showId }: { showId: string }) {
  const yes = useYes(showId);
  const count = yes?.count ?? 0;
  const people = yes?.people ?? [];
  const more = count - Math.min(people.length, count > GOAL ? 4 : GOAL);

  return (
    <div>
      <h2 className="t-h2">{count >= GOAL ? `${count} people said yes` : 'Get 3 people to say yes'}</h2>
      <p className="mt-1 text-body text-secondary">
        {count === 0 ? 'They tap Remind me on your show, and we tell them when it starts.'
          : count < GOAL ? `${count} so far. We tell them when it starts.` : 'We tell them when it starts.'}
      </p>
      {count <= GOAL ? (
        <ul className="mt-4 grid grid-cols-3 gap-2" aria-label={`${count} of ${GOAL} places taken`}>
          {Array.from({ length: GOAL }, (_, i) => {
            const p = people[i];
            const taken = i < count;
            return (
              <li key={p?.id ?? i} aria-hidden={!taken || undefined} className="flex min-h-[104px] flex-col items-center justify-center gap-2 rounded-2xl bg-ink-900 px-2">
                {taken ? (
                  <>
                    <Face hueKey={p?.username} name={p?.displayName ?? '?'} src={p?.avatarUrl} size={52} />
                    <span className="w-full truncate text-center text-label font-medium">{p ? firstName(p.displayName) : 'Said yes'}</span>
                  </>
                ) : (
                  <>
                    <span className="h-[52px] w-[52px] rounded-full bg-ink-800" />
                    <span className="text-label text-tertiary">Open</span>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <ul className="mt-4 flex flex-wrap gap-x-3 gap-y-3">
          {people.slice(0, 4).map((p) => (
            <li key={p.id} className="w-[60px]">
              <span className="flex justify-center"><Face hueKey={p.username} name={p.displayName} src={p.avatarUrl} size={52} /></span>
              <span className="mt-1.5 block truncate text-center text-label font-medium text-secondary">{firstName(p.displayName)}</span>
            </li>
          ))}
          {more > 0 && <li className="flex h-[52px] items-center text-body text-secondary">and {more} more</li>}
        </ul>
      )}
    </div>
  );
}

/** A booked show, for its creator: the poster, the three places, and Share. In the last hour, Go live comes first. */
export function BookedShow({ show, top, onGoLive, inset = false }: { show: Show; top?: ReactNode; onGoLive: () => void; /** Under the studio's table: a small poster. */ inset?: boolean }) {
  const { share, note } = useShare(() => shareShow(show));
  const [state, setState] = useState(() => showState(show));
  useEffect(() => {
    setState(showState(show));
    const t = setInterval(() => setState(showState(show)), 15_000);
    return () => clearInterval(t);
  }, [show]);
  const due = state === 'soon' || state === 'starting' || state === 'missed';

  return (
    <section aria-label="Your next show">
      <div className={`relative ${inset ? 'px-4' : ''}`}>
        <ShowPoster show={show} own size={inset ? 'card' : 'full'} topGap={inset ? 0 : 64} />
        {top && <div className="absolute inset-x-4 z-10" style={{ top: 'calc(env(safe-area-inset-top, 0px) + 7px)' }}>{top}</div>}
      </div>
      <div className="px-4 pt-5">
        <YesPlaces showId={show.id} />
        <div className="mt-4 flex flex-wrap gap-3">
          {due && <button type="button" onClick={onGoLive} className="q-btn q-btn-gold q-btn-lg flex-1">Go live</button>}
          <button type="button" onClick={share} className={`q-btn q-btn-lg flex-1 ${due ? 'q-btn-quiet' : 'q-btn-gold'}`}>{note || 'Share your show'}</button>
        </div>
        <p aria-live="polite" className="sr-only">{note}</p>
      </div>
    </section>
  );
}
