import { ReactNode, UIEvent, useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { ChevronRight, Ellipsis } from 'lucide-react';
import { EmptyLine } from '@/components/ui/EmptyLine';
import { FitText } from '@/components/ui/FitText';
import { LiveTag } from '@/components/ui/LiveTag';
import { PeopleEdge } from '@/components/room/PeopleEdge';
import { RoomSentence } from '@/components/room/RoomSentence';
import { ShowPoster } from '@/components/stage/ShowPoster';
import { Stage } from '@/components/stage/Stage';
import { useReminder } from '@/hooks/useReminder';
import { useRoomPeople, type RoomPeople } from '@/hooks/useRoomPeople';
import { personHue } from '@/lib/hue';
import { firstName, formatShow, shareShow, wasLiveLabel, type Show, type WasLive } from '@/lib/shows';
import { lengthLabel } from './ClipApron';
import { previewStart, recordingStill, skipOpening } from '@/lib/recordingStill';

const MuxPlayer = dynamic(() => import('@mux/mux-player-react'), { ssr: false });

/** "with Nia and Sam", said from outside the room. Null when there is nothing true to say. */
function withWords(room: RoomPeople): string | null {
  if (!room.ready) return null;
  const names = room.people.filter((p) => !p.isMe).map((p) => firstName(p.displayName));
  const total = room.total - (room.people.length - names.length);
  // Signed out: a number, because names are for people who are signed in.
  if (!names.length && total > 0) {
    const n = total + room.guests;
    return `with ${n} ${n === 1 ? 'person' : 'people'}`;
  }
  const parts = total <= 2 ? names.slice(0, 2) : [...names.slice(0, 2), total === 3 ? '1 other' : `${total - 2} others`];
  if (room.guests > 0) parts.push(room.guests === 1 ? 'a guest' : `${room.guests} guests`);
  if (!parts.length) return null;
  return `with ${parts.length < 2 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`}`;
}

interface LivePreviewProps {
  show: Show;
  /** On screen now: only then does it ask who is in the room. */
  active: boolean;
  media: ReactNode;
  /** No picture yet: the name stands in for it. */
  blank?: boolean;
  sound?: ReactNode;
  /** The heart and the gift, beside the title. */
  hearts?: ReactNode;
  /** The next booked show, one line under Join. */
  next?: Show | null;
  onJoin: () => void;
  onMore: () => void;
}

/** A live room seen from outside: the picture, who is in there, and one way in. */
export function LivePreview({ show, active, media, blank, sound, hearts, next, onJoin, onMore }: LivePreviewProps) {
  const room = useRoomPeople(active ? show.id : null, show.creator.userId);
  const people = room.people.filter((p) => !p.isMe);
  const total = room.total - (room.people.length - people.length);
  const words = withWords(room);
  const when = next?.scheduledFor ? formatShow(next.scheduledFor) : null;

  return (
    <Stage
      mode="preview"
      hue={personHue(show.creator.username)}
      tabBar
      media={media}
      onPicture={
        <div className="flex items-end gap-3">
          {blank && (
            <FitText max={72} min={36} className="flex-1 pb-6">
              <span className="t-moment !text-[1em] !leading-[.86]">{firstName(show.creator.displayName)} is live</span>
            </FitText>
          )}
          {sound}
        </div>
      }
      edge={people.length > 0 ? <PeopleEdge people={people} total={total} /> : undefined}
      apron={
        <div className={`flex min-h-0 flex-1 flex-col ${people.length > 0 && total < 10 ? 'pt-[30px]' : 'pt-4'}`}>
          <div className="flex items-center">
            <h2 className="t-h2 min-w-0 flex-1 truncate">{show.title || `${show.creator.displayName} is live`}</h2>
            {hearts && <div className="-my-3 flex flex-none items-center">{hearts}</div>}
            <button type="button" onClick={onMore} aria-label="More" className="top-action -my-3 -mr-3 flex-none"><Ellipsis aria-hidden size={24} strokeWidth={1.9} /></button>
          </div>
          <div className="mt-1.5 flex items-center gap-2">
            <LiveTag />
            <span className="t-name min-w-0 flex-none truncate !text-[16px]" style={{ maxWidth: '55%' }}>{show.creator.displayName}</span>
            {words && <span aria-hidden className="min-w-0 truncate text-body text-secondary">{words}</span>}
            <RoomSentence room={room} hostName={show.creator.displayName} as="preview" className="hidden" />
          </div>
          <button type="button" onClick={onJoin} className="q-btn q-btn-lg q-btn-gold mt-2.5 w-full flex-none">
            {people.length > 0 ? 'Join them' : 'Join'}
          </button>
          {next && when && (
            <Link href={`/class/${next.id}`} className="flex min-h-[44px] flex-none items-center text-body text-secondary active:opacity-60">
              <span className="min-w-0 truncate">Next: {firstName(next.creator.displayName)}, {when.distance === 'today' ? 'today' : when.day} at {when.time}</span>
              <ChevronRight aria-hidden className="ml-auto h-5 w-5 flex-none text-tertiary" strokeWidth={1.9} />
            </Link>
          )}
        </div>
      }
    />
  );
}

/** A full poster that remembers whether you asked to be reminded. */
export function RemindPoster({ show, topGap, onNote, onOpen, className }: {
  show: Show; topGap?: number; onNote: (text: string) => void; onOpen?: () => void; className?: string;
}) {
  const router = useRouter();
  const { mine, busy, error, toggle } = useReminder(show.id);
  return (
    <div className={className}>
      <ShowPoster
        show={show}
        mine={mine}
        remindBusy={busy}
        onRemind={toggle}
        onOpen={onOpen ?? (() => router.push(`/stream/${show.id}`))}
        topGap={topGap}
        onShare={async () => {
          const r = await shareShow(show);
          if (r === 'copied') onNote('Link copied');
          if (r === 'failed') onNote("The link didn't copy. Try again.");
        }}
      />
      {error && <p role="alert" className="px-4 pt-3 text-body text-secondary">{error}</p>}
    </div>
  );
}

export interface Tile {
  id: string;
  href: string;
  name: string;
  still: string | null;
  /** Set on a recording: "Was live Dec 18". */
  label?: string;
}

/** Clips and recordings as small posters, three across. */
export function PosterGrid({ tiles, names = true }: { tiles: Tile[]; names?: boolean }) {
  return (
    <ul className="grid grid-cols-3 gap-x-2.5 gap-y-4">
      {tiles.map((t) => (
        <li key={t.id} className="min-w-0">
          <Link href={t.href} aria-label={t.label ? `${t.name}, ${t.label}` : t.name} className="block active:opacity-60">
            <span className="relative block aspect-[106/160] overflow-hidden rounded-2xl bg-ink-900">
              {t.still && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={t.still} alt="" loading="lazy" draggable={false} className="h-full w-full object-cover" onError={(e) => { e.currentTarget.style.display = 'none'; }} />
              )}
            </span>
            {names && <span className="mt-1.5 block truncate text-body text-secondary">{t.name}</span>}
            {t.label && <span className="block truncate text-label font-normal text-tertiary">{t.label}</span>}
          </Link>
        </li>
      ))}
    </ul>
  );
}

interface LiveTabProps {
  /** Booked shows, soonest first, the ones that did not start last. */
  shows: Show[];
  /** Newest recording: takes the stage when nothing is booked. */
  wasLive: WasLive | null;
  /** What sits on and under that recording: sound, heart and gift. */
  sound?: ReactNode;
  hearts?: ReactNode;
  onMedia?: (e: any) => void;
  tiles: Tile[];
  creator: boolean;
  /** The pager is showing this page: a recording may play. */
  active: boolean;
  onScrolled: (yes: boolean) => void;
  onNote: (text: string) => void;
}

/** The Live tab while nobody is live: the next start time as a poster, then things to watch. */
export function LiveTab({ shows, wasLive, sound, hearts, onMedia, tiles, creator, active, onScrolled, onNote }: LiveTabProps) {
  const [at, setAt] = useState(0);
  const booked = shows.length > 0;
  // The pager is as tall as the poster you are looking at, so a tall neighbour
  // never leaves a gap under a short one.
  const pager = useRef<HTMLDivElement>(null);
  const [tall, setTall] = useState<number | null>(null);
  useEffect(() => {
    const poster = pager.current?.children[at];
    if (!poster || shows.length < 2) { setTall(null); return; }
    const measure = () => setTall(poster.getBoundingClientRect().height || null);
    const ro = new ResizeObserver(measure);
    ro.observe(poster);
    measure();
    return () => ro.disconnect();
  }, [at, shows]);
  useEffect(() => () => onScrolled(false), [onScrolled]);

  return (
    <div
      className="absolute inset-0 overflow-y-auto overscroll-contain bg-ground"
      style={{ touchAction: 'pan-y', paddingBottom: 'calc(var(--tabbar-h) + 20px)' }}
      onScroll={(e: UIEvent<HTMLDivElement>) => { if (e.target === e.currentTarget) onScrolled(e.currentTarget.scrollTop > 6); }}
    >
      <div className="mx-auto max-w-[430px]">
        {booked ? (
          <>
            <div
              ref={pager}
              data-pager-exempt-x={shows.length > 1 ? true : undefined}
              className={`flex items-start ${shows.length > 1 ? 'scrollbar-hide snap-x snap-mandatory overflow-x-auto overflow-y-hidden' : ''}`}
              style={shows.length > 1 ? { touchAction: 'pan-x pan-y', height: tall ?? undefined, transition: tall ? 'height 200ms cubic-bezier(.2,.8,.2,1)' : undefined } : undefined}
              onScroll={(e) => setAt(Math.round(e.currentTarget.scrollLeft / e.currentTarget.clientWidth))}
            >
              {shows.map((s) => <RemindPoster key={s.id} show={s} topGap={71} onNote={onNote} className="w-full flex-none snap-center" />)}
            </div>
            {shows.length > 1 && (
              <p className="flex justify-center gap-2 pt-3" aria-label={`Show ${at + 1} of ${shows.length}`}>
                {shows.map((s, i) => <span key={s.id} aria-hidden className={`h-1.5 w-1.5 rounded-full ${i === at ? 'bg-[rgb(var(--fg))]' : 'bg-ink-600'}`} />)}
              </p>
            )}
          </>
        ) : wasLive ? (
          <WasLiveStage show={wasLive} active={active} sound={sound} hearts={hearts} onMedia={onMedia} />
        ) : (
          <div style={{ height: 'calc(env(safe-area-inset-top, 0px) + 58px)' }} />
        )}

        <div className="px-4">
          {booked ? (
            tiles.length > 0 && <h2 className="t-h2 pb-2.5 pt-4">Until then</h2>
          ) : (
            <EmptyLine
              title="Nobody is live"
              detail="Follow someone and we'll tell you when they start."
              action={creator ? { label: 'Schedule a show', href: '/dashboard/go-live?schedule=1', gold: true } : undefined}
              className="!pb-5 !pt-5"
            />
          )}
          <PosterGrid tiles={tiles} />
        </div>
      </div>
    </div>
  );
}

function WasLiveStage({ show, active, sound, hearts, onMedia }: { show: WasLive; active: boolean; sound?: ReactNode; hearts?: ReactNode; onMedia?: (e: any) => void }) {
  const still = show.thumbnailUrl || recordingStill(show.playbackId);
  const [failed, setFailed] = useState(false);
  const player = useRef<any>(null);
  useEffect(() => {
    if (!active) player.current?.pause?.();
    else player.current?.play?.()?.catch?.(() => {});
  }, [active]);
  return (
    // Counted as the feed's first card, so the one sound switch reaches it too.
    <section data-feed-idx={0} aria-label={`${show.creator.displayName}, ${wasLiveLabel(show.endedAt)}`} className="relative h-[430px] overflow-hidden rounded-b-[28px] bg-ink-900">
      {still && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={still} alt="" className="absolute inset-0 h-full w-full object-cover" draggable={false} />
      )}
      {show.playbackId && !failed && (
        <MuxPlayer
          ref={player}
          playbackId={show.playbackId}
          streamType="on-demand"
          startTime={previewStart(show.seconds)}
          onTimeUpdate={skipOpening(previewStart(show.seconds))}
          autoPlay={active ? 'muted' : false}
          loop
          playsInline
          onPlaying={onMedia}
          onVolumeChange={onMedia}
          onError={() => setFailed(true)}
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', '--media-object-fit': 'cover', '--controls': 'none', '--media-background-color': 'transparent', pointerEvents: 'none' } as any}
        />
      )}
      <div className="scrim-top" />
      <div className="scrim-bottom" />
      <div className="absolute inset-x-4 bottom-4 flex items-end gap-3 text-[#fff]">
        <div className="min-w-0 flex-1">
          <p className="t-h2">{wasLiveLabel(show.endedAt)}</p>
          <p className="truncate text-body">{show.creator.displayName}</p>
          <p className="truncate text-body">{show.title}, {lengthLabel(show.seconds)}</p>
        </div>
        <div className="flex flex-none flex-col items-end gap-2">
          <div className="flex items-center">{hearts}</div>
          {!failed && sound}
          <Link href={`/replay/${show.id}`} className="q-btn q-btn-video">Watch full</Link>
        </div>
      </div>
    </section>
  );
}
