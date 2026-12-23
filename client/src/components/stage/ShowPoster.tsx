import { ReactNode, useEffect, useState } from 'react';
import { Bell, BellRing } from 'lucide-react';
import { Face } from '@/components/ui/Face';
import { FitText } from '@/components/ui/FitText';
import { LiveTag } from '@/components/ui/LiveTag';
import { personHue } from '@/lib/hue';
import { firstName, formatShow, showState, type Show } from '@/lib/shows';
import { getStoredUser } from '@/utils/authUser';

export type PosterSize = 'full' | 'editable' | 'card' | 'strip';

interface ShowPosterProps {
  show: Show;
  /** full: Home and the show page. editable: the creator's next show. card: in a message. strip: one line. */
  size?: PosterSize;
  /** Tap on Remind me, or on Reminder set to undo it. Use useReminder().toggle. */
  onRemind?: () => void;
  onShare?: () => void;
  /** Join a live show, or open the show's page. */
  onOpen?: () => void;
  /** The viewer already asked to be reminded. */
  mine?: boolean;
  remindBusy?: boolean;
  /** The viewer hosts this show. Worked out from the signed-in user when left out. */
  own?: boolean;
  /** `editable` only: the up and down buttons, drawn above AM/PM. */
  controls?: ReactNode;
  /** `full` only: room for a header drawn over the top of the poster (px, notch not included). */
  topGap?: number;
  className?: string;
}

const CLOCK = { full: 198, editable: 186, card: 112, strip: 22 } as const;

/** Re-renders on the second in the last hour, twice a minute before that. Null on the server. */
function useNow(show: Show): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const tick = () => {
      const n = Date.now();
      setNow(n);
      t = setTimeout(tick, showState(show, n) === 'soon' ? 1000 - (n % 1000) + 5 : 30_000);
    };
    tick();
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show.id, show.status, show.scheduledFor]);
  return now;
}

function Digits({ left, right }: { left: string; right: string }) {
  return <>{left}<i className="clock-colon" />{right}</>;
}

/** A booked or live show as a poster: the start time, set huge. */
export function ShowPoster({
  show, size = 'full', onRemind, onShare, onOpen, mine = false, remindBusy = false, own, controls, topGap = 0, className = '',
}: ShowPosterProps) {
  const now = useNow(show);
  const [me, setMe] = useState<string | null>(null);
  useEffect(() => setMe(getStoredUser()?.id ?? null), []);
  const isOwn = own ?? (!!me && me === show.creator.userId);

  const hue = personHue(show.creator.username);

  // Local time is only known on the phone, so the server draws an empty poster of the right shape.
  if (now === null || (!show.scheduledFor && show.status !== 'LIVE')) {
    return <div data-hue={hue} className={`${size === 'strip' ? 'h-16 bg-ink-900' : size === 'card' ? 'on-deep h-[230px] rounded-2xl' : 'on-deep h-[430px] rounded-b-[28px]'} ${className}`} aria-hidden />;
  }

  const state = showState(show, now);
  const host = show.creator.displayName;
  const first = firstName(host);
  const when = show.scheduledFor ? formatShow(show.scheduledFor, new Date(now)) : null;
  const left = show.scheduledFor ? Math.max(0, Math.ceil((new Date(show.scheduledFor).getTime() - now) / 1000)) : 0;
  const by = `${host}${show.weekly ? ', every week' : ''}`;
  const live = state === 'live';
  const ended = state === 'ended';
  const missed = state === 'missed' || ended; // over, one way or the other
  const over = ended ? 'Ended' : 'Did not start';

  const spoken = live
    ? `${host} is live now${show.title ? `: ${show.title}` : ''}`
    : `${host}, ${when!.spokenDay} at ${when!.time}${missed ? `, ${over.toLowerCase()}` : ''}`;

  // ── Buttons. One gold at most: Join, Remind me, or Share on your own show. ──
  const canRemind = !live && !missed && !isOwn && !!onRemind;
  const btn = size === 'full' || size === 'editable' ? 'q-btn q-btn-lg' : 'q-btn';
  const remind = canRemind && (
    <button
      type="button"
      onClick={onRemind}
      aria-pressed={mine}
      aria-busy={remindBusy || undefined}
      className={`${size === 'strip' ? 'q-btn q-btn-sm q-btn-quiet' : `${btn} flex-1 ${mine ? 'q-btn-quiet' : 'q-btn-gold'}`}`}
    >
      {size !== 'strip' && (mine ? <BellRing aria-hidden className="h-5 w-5" strokeWidth={1.9} /> : <Bell aria-hidden className="h-5 w-5" strokeWidth={1.9} />)}
      {mine ? 'Reminder set' : 'Remind me'}
    </button>
  );
  const join = live && onOpen && (
    <button type="button" onClick={onOpen} className={size === 'strip' ? 'q-btn q-btn-sm q-btn-gold' : `${btn} q-btn-gold flex-1`}>Join</button>
  );
  const share = onShare && !missed && size !== 'strip' && (
    <button type="button" onClick={onShare} className={`${btn} ${isOwn && !live && size === 'full' ? 'q-btn-gold flex-1' : 'q-btn-quiet'}`}>Share</button>
  );

  if (size === 'strip') {
    const words = (
      <>
        <Face name={host} src={show.creator.avatarUrl} hueKey={show.creator.username} size={44} live={live} />
        <span className="min-w-0 flex-1 text-left">
          <span className="t-h2 block truncate">{live ? `${first} is live` : missed ? over : `${when!.distance === 'today' ? 'Today' : when!.weekday} ${when!.time}`}</span>
          <span className="block truncate text-body text-secondary">
            {live ? show.title : `${first}, ${missed ? when!.short : state === 'starting' ? 'starting any minute' : state === 'soon' ? 'within the hour' : when!.distance === 'today' ? 'today' : `${when!.short}, ${when!.distance}`}`}
          </span>
        </span>
      </>
    );
    return (
      <div className={`flex min-h-[64px] items-center gap-3 ${className}`}>
        {onOpen ? (
          <button type="button" onClick={onOpen} aria-label={spoken} className="flex min-w-0 flex-1 items-center gap-3 active:opacity-60">{words}</button>
        ) : (
          <div role="group" aria-label={spoken} className="flex min-w-0 flex-1 items-center gap-3">{words}</div>
        )}
        {join || remind}
      </div>
    );
  }

  const picture = show.thumbnailUrl;
  const small = size === 'card';
  const max = CLOCK[size];

  const headline = live ? (
    small || first.length > 9 ? (
      <FitText max={small ? 44 : 72} min={28}><span className="t-moment !text-[1em] !leading-[.86]">{first.length > 9 ? 'On now' : `${first} is live`}</span></FitText>
    ) : (
      <FitText max={72} min={48}><span className="t-moment !text-[1em] !leading-[.86]">{first} is live</span></FitText>
    )
  ) : (
    <div className="flex items-end gap-2.5">
      <FitText max={max} min={small ? 48 : 56} className="flex-1">
        <span className="t-show flex items-baseline pr-[.03em]">
          <span>{state === 'soon' && left < 3600 ? (
            <Digits left={String(Math.floor(left / 60))} right={String(left % 60).padStart(2, '0')} />
          ) : (
            <Digits left={when!.hour} right={when!.minute} />
          )}</span>
          {/* Sits on the digits' foot. Never under 22px, however small the clock gets. */}
          {when!.period && state !== 'soon' && !controls && (
            <span className="pl-[.35em] tracking-[-.01em]" style={{ fontSize: 'max(.21em, 22px)' }}>{when!.period}</span>
          )}
        </span>
      </FitText>
      {controls && (
        <div className="flex flex-none flex-col items-end gap-2">
          {controls}
          {when!.period && <span className="t-show text-[40px]">{when!.period}</span>}
        </div>
      )}
    </div>
  );

  const words = (
    <>
      {/* The big digits are for the eye; the label above says the whole thing. */}
      <div aria-hidden>
        {live && <LiveTag className="mb-3" />}
        {headline}
      </div>
      {!live && (
        <p className={`t-h2 ${small ? 'mt-3' : 'mt-5'}`} aria-hidden>
          {missed ? over : state === 'starting' ? 'Starting any minute' : state === 'soon' ? `Starts at ${when!.time}` : when!.day}{' '}
          <span className="whitespace-nowrap text-[15px] font-normal tracking-normal text-secondary" style={{ fontFamily: 'var(--font-inter)' }}>
            {missed ? `${when!.day}, ${when!.time}` : state === 'upcoming' ? when!.distance : ''}
          </span>
        </p>
      )}
    </>
  );

  return (
    <article
      aria-label={spoken}
      data-hue={hue}
      className={`on-field relative overflow-hidden text-primary ${small ? 'rounded-2xl' : 'rounded-b-[28px]'} ${className}`}
    >
      {picture ? (
        // With a picture the clock stands at its foot, on the scrim.
        <div className={`on-ground relative flex flex-col justify-end ${small ? 'h-[200px] p-3' : 'h-[clamp(300px,50dvh,420px)] p-4'}`}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={picture} alt="" className="absolute inset-0 h-full w-full object-cover" draggable={false} />
          {topGap > 0 && <div className="scrim-top" />}
          <div className="scrim-bottom" />
          <div className="relative">{words}</div>
        </div>
      ) : (
        <div
          className={small ? 'px-4 pt-5' : 'px-4 pt-6'}
          style={topGap ? { paddingTop: `calc(env(safe-area-inset-top, 0px) + ${topGap}px)` } : undefined}
        >
          {words}
        </div>
      )}
      <div className={`px-4 ${small ? 'pb-4' : 'pb-[18px]'} ${picture ? 'pt-3.5' : small ? 'pt-2' : 'pt-2.5'}`}>
        {show.title && <p className="t-name line-clamp-2 break-words">{show.title}</p>}
        <p className="truncate text-body text-secondary">{by}</p>
        {(join || remind || share) && (
          <div className={`flex gap-3 ${small ? 'mt-3' : 'mt-[22px]'}`}>{join}{remind}{share}</div>
        )}
      </div>
    </article>
  );
}
