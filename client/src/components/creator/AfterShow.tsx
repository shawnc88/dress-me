import Link from 'next/link';
import { ReactNode, useEffect, useState } from 'react';
import { duration, readCame, type Came } from '@/components/creator/HostRoom';
import { shareLink, useShare } from '@/components/creator/YesPlaces';
import { ShowGifts } from '@/components/creator/ShowGifts';
import { Row } from '@/components/ui/Row';
import { creatorUsd } from '@/lib/money';
import { recordingStill } from '@/lib/recordingStill';
import { firstName, formatShow, shareShow, toShow, wasLiveLabel, type Show } from '@/lib/shows';
import { apiFetch } from '@/utils/api';

interface Summary { duration: number; peakViewers: number; giftValueThreads: number }

const names = (list: string[]) => {
  const first = list.map(firstName);
  if (first.length <= 3) return first.length < 2 ? first[0] : `${first.slice(0, -1).join(', ')} and ${first[first.length - 1]}`;
  return `${first.slice(0, 2).join(', ')} and ${first.length - 2} others`;
};

/** Why a show ended by itself. An older server doesn't say. */
const WHY: Record<string, string> = {
  camera: 'Your camera was off for 2 minutes, so the show ended.',
  connection: 'You were gone for 2 minutes, so the show ended.',
  picture: "We couldn't send your picture out, so the show ended. The fault was ours.",
};

interface AfterShowProps {
  streamId: string;
  creatorId: string;
  /** Over the picture, top left: a back button. */
  top?: ReactNode;
  /** The show already booked next, if any: then the gold button shares it. */
  next?: Show | null;
  onSetNext: () => void;
  /** Under the studio's gift table: no picture, smaller words. */
  compact?: boolean;
  /** Show what this one earned, instead of going to Earnings. */
  onEarned?: () => void;
}

/** What happened, right after a show and for two days on the dashboard. True counts, said once, in words. */
export function AfterShow({ streamId, creatorId, top, next, onSetNext, compact = false, onEarned }: AfterShowProps) {
  const [show, setShow] = useState<{ raw: any; show: Show } | null>(null);
  const [sum, setSum] = useState<Summary | null>(null);
  const [failed, setFailed] = useState(false);
  const [came, setCame] = useState<Came | null>(null);
  const [tries, setTries] = useState(0);
  const { share, note } = useShare(() => shareLink(`${show?.show.creator.displayName} on Be With Me: ${show?.show.title}`, `https://bewithme.live/replay/${streamId}`));
  const nextShare = useShare(() => (next ? shareShow(next) : Promise.resolve('cancelled' as const)));

  useEffect(() => setCame(readCame(streamId)), [streamId]);

  // The recording is written after the show ends: ask again for a while.
  useEffect(() => {
    let live = true;
    let t: ReturnType<typeof setTimeout>;
    let n = 0;
    const read = () => apiFetch(`/api/streams/${streamId}`)
      .then((d) => {
        if (!live) return;
        setShow({ raw: d.stream, show: toShow(d.stream) });
        setFailed(false);
        if (!d.stream.replayUrl && ++n < 12) t = setTimeout(read, 10_000);
      })
      .catch(() => { if (live) setFailed(true); });
    read();
    return () => { live = false; clearTimeout(t); };
  }, [streamId, tries]);

  useEffect(() => {
    let live = true;
    if (!creatorId) return;
    apiFetch(`/api/creators/growth/${creatorId}/post-stream-summary?streamId=${streamId}`)
      .then((d) => d.summary)
      .catch(() => apiFetch(`/api/creators/growth/${creatorId}/generate-summary`, { method: 'POST', body: JSON.stringify({ streamId }) }).then((d) => d.summary))
      .then((s) => { if (live && s) setSum(s); })
      .catch(() => {});
    return () => { live = false; };
  }, [streamId, creatorId]);

  const raw = show?.raw;
  const recorded = !!raw?.replayUrl && (raw.status === 'ENDED' || raw.status === 'ARCHIVED');
  const still = recorded ? recordingStill(raw.replayUrl, 'width=860&height=860&fit_mode=crop') : null;
  const [noStill, setNoStill] = useState(false);
  const picture = still && !noStill;

  const seconds = raw?.startedAt && raw?.endedAt ? (Date.parse(raw.endedAt) - Date.parse(raw.startedAt)) / 1000 : sum?.duration ?? 0;
  const never = !!raw && !raw.startedAt;
  const people = Object.values(came?.names ?? {});
  const seen = people.length + (came?.guests ?? 0);
  const peak = Math.max(sum?.peakViewers ?? 0, raw?.peakViewers ?? 0);
  // Without names, "nobody" needs both counts in hand and at zero.
  const nobody = !!raw && !!sum && seen === 0 && peak === 0;

  const headline = never ? "That show didn't start."
    : people.length ? `${names(people)} came by`
      : nobody ? (recorded ? 'Nobody made it this time. The recording is still yours to share.' : 'Nobody made it this time.')
        : seen || peak ? (seen === 1 || (!seen && peak === 1) ? 'Someone came by' : 'People came by')
          : 'Your show ended';
  const watched = seen ? `${seen} watched live` : peak > 1 ? `up to ${peak} at once` : peak === 1 ? '1 watched live' : '';
  const facts = never ? '' : [seconds >= 1 ? duration(seconds) : '', watched].filter(Boolean).join(', ');

  const why = WHY[raw?.endedByItself];

  const setNext = next?.scheduledFor ? (
    <>
      <button type="button" onClick={nextShare.share} className="q-btn q-btn-gold q-btn-lg w-full">{nextShare.note || 'Share your next show'}</button>
      <p className="pt-2.5 text-center text-body text-secondary">{formatShow(next.scheduledFor).day}, {formatShow(next.scheduledFor).time}</p>
    </>
  ) : (
    <button type="button" onClick={onSetNext} className="q-btn q-btn-gold q-btn-lg w-full">Set the next one</button>
  );

  if (compact) {
    return (
      <section aria-label="Your last show" aria-busy={!show || undefined} className="px-4">
        <h2 className="t-h2 text-balance break-words">{show ? headline : 'Your show ended'}</h2>
        {failed && !show ? (
          <p role="alert" className="mt-1 text-body text-secondary">Can&apos;t load how it went right now. <button type="button" onClick={() => setTries((n) => n + 1)} className="min-h-[44px] font-semibold text-primary underline">Try again</button></p>
        ) : (
          <p className="mt-1 min-h-[20px] break-words text-body text-secondary">{show ? `${facts ? `${facts}. ` : ''}${show.show.title}${raw.endedAt ? `. ${wasLiveLabel(raw.endedAt)}.` : ''}` : ''}</p>
        )}
        {why && <p className="mt-1 text-body text-secondary">{why}</p>}
        <div className="pt-3.5">{setNext}</div>
        {recorded && (
          <div className="flex flex-wrap gap-2 pt-2">
            <Link href={`/replay/${streamId}`} className="q-btn q-btn-quiet flex-1">Watch the recording</Link>
            <button type="button" onClick={share} className="q-btn q-btn-quiet flex-1">{note || 'Share'}</button>
          </div>
        )}
        {show && !never && <ShowGifts streamId={streamId} />}
        {!!sum?.giftValueThreads && <div className="pt-1"><Row title="Earned" value={creatorUsd(sum.giftValueThreads)} {...(onEarned ? { onClick: onEarned } : { href: '/dashboard/earnings' })} /></div>}
      </section>
    );
  }

  if (failed && !show) {
    return (
      <section className="px-4 pb-4" style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 7px)' }}>
        {top}
        <h1 className="t-h1 pt-6">Your show ended</h1>
        <p role="alert" className="mt-2 text-body text-secondary">Can&apos;t load how it went right now.</p>
        <button type="button" onClick={() => setTries((n) => n + 1)} className="q-btn q-btn-quiet mt-4">Try again</button>
      </section>
    );
  }

  return (
    <section aria-label="Your last show" aria-busy={!show || undefined}>
      <div
        className="relative flex flex-col overflow-hidden rounded-b-[28px] bg-ink-900 text-primary"
        style={{ minHeight: picture ? 'clamp(330px, 50vh, 430px)' : 'clamp(230px, 36vh, 310px)' }}
      >
        {picture && (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={still} alt="" onError={() => setNoStill(true)} className="absolute inset-0 h-full w-full object-cover" draggable={false} />
            <div className="scrim-top" />
            <div className="scrim-bottom" />
          </>
        )}
        <div className={`relative px-4 ${picture ? 'text-[#fff]' : ''}`} style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 7px)' }}>{top}</div>
        {show && (
          <div className={`relative mt-auto px-4 pb-5 pt-8 ${picture ? 'text-[#fff]' : ''}`}>
            <h1 className="t-h1 text-balance break-words">{headline}</h1>
            {facts && <p className="mt-2 text-body tabular-nums opacity-80">{facts}</p>}
            <p className="mt-0.5 break-words text-body opacity-80">{show.show.title}{raw.endedAt ? `. ${wasLiveLabel(raw.endedAt)}.` : ''}</p>
            {why && <p className="mt-2 text-body">{why}</p>}
          </div>
        )}
      </div>
      <div className="px-4 pt-4">
        {setNext}
        {show && !never && <ShowGifts streamId={streamId} />}
        {show && (recorded || !!sum?.giftValueThreads) && (
          <div className="pt-3">
            {recorded && <Row title="Watch the recording" href={`/replay/${streamId}`} />}
            {recorded && <Row title={note || 'Share'} onClick={share} />}
            {!!sum?.giftValueThreads && <Row title="Earned" value={creatorUsd(sum.giftValueThreads)} href="/dashboard/earnings" />}
          </div>
        )}
      </div>
    </section>
  );
}
