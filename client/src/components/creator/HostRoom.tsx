import { useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { Mic, MicOff, MoreHorizontal, SwitchCamera, X } from 'lucide-react';
import { RoomChat } from '@/components/chat/RoomChat';
import { RoomComposer } from '@/components/chat/RoomComposer';
import { CameraDropped } from '@/components/creator/CameraDropped';
import { MoneyMomentPrompts } from '@/components/creator/MoneyMomentPrompts';
import { SwitchRow } from '@/components/creator/ScheduleEditor';
import { useShare, useYes } from '@/components/creator/YesPlaces';
import { MoneyMomentLayer } from '@/components/live-effects/MoneyMomentLayer';
import { personHue } from '@/lib/hue';
import { GiftMoment } from '@/components/room/GiftMoment';
import { PeopleEdge } from '@/components/room/PeopleEdge';
import { RoomSentence } from '@/components/room/RoomSentence';
import { Stage } from '@/components/stage/Stage';
import { GuestPicker } from '@/components/suite/GuestPicker';
import { Face } from '@/components/ui/Face';
import { GlassBottomSheet } from '@/components/ui/GlassBottomSheet';
import { HeartTapOverlay, tapHeart } from '@/components/ui/HeartTapOverlay';
import { LiveStreamMetrics } from '@/components/ui/LiveStreamMetrics';
import { LiveTag } from '@/components/ui/LiveTag';
import { Row } from '@/components/ui/Row';
import type { Publisher } from '@/components/video/BrowserPublisher';
import { useRoomPeople, type RoomPeople } from '@/hooks/useRoomPeople';
import { useVisibleHeight } from '@/hooks/useVisibleHeight';
import type { Drop } from '@/lib/cameraDrop';
import { firstName, shareShow, type Show } from '@/lib/shows';
import { apiFetch } from '@/utils/api';

// ── Who came. Names are only known while the room is open, so the phone keeps
// them for the recap. Signed-in people the server already said we may see. ──

export interface Came { names: Record<string, string>; guests: number }
const CAME_KEY = 'bwm:came';

export function readCame(streamId: string): Came | null {
  try { return (JSON.parse(localStorage.getItem(CAME_KEY) || '[]') as [string, Came][]).find(([id]) => id === streamId)?.[1] ?? null; } catch { return null; }
}

function useRememberWhoCame(streamId: string, room: RoomPeople) {
  useEffect(() => {
    if (!room.ready) return;
    const was = readCame(streamId) ?? { names: {}, guests: 0 };
    const next: Came = { names: { ...was.names }, guests: Math.max(was.guests, room.guests) };
    room.people.forEach((p) => { next.names[p.id] = p.displayName; });
    try {
      const all = (JSON.parse(localStorage.getItem(CAME_KEY) || '[]') as [string, Came][]).filter(([id]) => id !== streamId);
      localStorage.setItem(CAME_KEY, JSON.stringify([[streamId, next], ...all].slice(0, 5)));
    } catch { /* storage full or off: the recap falls back to counts */ }
  }, [streamId, room]);
}

export function duration(seconds: number): string {
  const h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60), s = Math.floor(seconds % 60);
  if (h) return m ? `${h} h ${m} min` : `${h} h`;
  if (m) return s && m < 10 ? `${m} min ${s} s` : `${m} min`;
  return `${s} s`;
}

/** Time on air. Its own component, so a second ticking by redraws only itself. */
function OnAir({ since }: { since: number }) {
  const [now, setNow] = useState(since);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [since]);
  const s = Math.max(0, Math.floor((now - since) / 1000));
  const h = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  return <span className="text-body font-semibold tabular-nums">{h ? `${h}:${String(mm).padStart(2, '0')}` : mm}:{String(s % 60).padStart(2, '0')}</span>;
}

export interface SuiteActions {
  open: boolean;
  maxGuests: number;
  busy: boolean;
  start: () => void;
  close: () => void;
}

interface HostRoomProps {
  pub: Publisher;
  show: Show;
  /** The server says the show is live. Until then nothing here claims it is. */
  live: boolean;
  /** Going live or something in the room failed; plain words. */
  error: string;
  onRetry?: () => void;
  onDismissError: () => void;
  /** The booked show this one answers, if there was one: its people said yes. */
  bookedId: string | null;
  suite: SuiteActions;
  /** No picture is going out: when the server will end the show for it, and whether the fault is ours. */
  noPicture: { endsAt: number; ours: boolean } | null;
}

const OURS: Drop = { since: 0, kind: 'ours', fixing: false, note: '' };

/** The creator's own room while they are on air. */
export function HostRoom({ pub, show, live, error, onRetry, onDismissError, bookedId, suite, noPicture }: HostRoomProps) {
  const id = show.id;
  const v = useVisibleHeight();
  const room = useRoomPeople(live ? id : null, show.creator.userId);
  useRememberWhoCame(id, room);
  const yes = useYes(bookedId);
  const { share, note } = useShare(() => shareShow(show));
  const [sheet, setSheet] = useState<'more' | 'end' | 'camera' | null>(null);
  const [bigGift, setBigGift] = useState(false);
  const [since, setSince] = useState(0);
  useEffect(() => { if (live) setSince((s) => s || Date.parse(show.startedAt ?? '') || Date.now()); }, [live]); // eslint-disable-line react-hooks/exhaustive-deps

  // Say it only once the server has the recording.
  const [recording, setRecording] = useState(false);
  useEffect(() => {
    if (!live || recording) return;
    const read = () => { apiFetch(`/api/streams/${id}`).then((d) => { if (d.stream?.replayUrl) setRecording(true); }).catch(() => {}); };
    read();
    const t = setInterval(read, 10_000);
    return () => clearInterval(t);
  }, [id, live, recording]);

  // Only a server that puts guests in the show itself says so. An older one
  // would open a separate room that no viewer ever sees.
  const [guestsWork, setGuestsWork] = useState(false);
  useEffect(() => {
    if (!live || guestsWork) return;
    const read = () => { apiFetch(`/api/streams/${id}/suite/status`).then((d) => setGuestsWork(!!d.guestsOnCamera)).catch(() => {}); };
    read();
    const t = setInterval(read, 30_000);
    return () => clearInterval(t);
  }, [id, live, guestsWork]);

  // "Dee is here. Say hi." for the latest arrival, then back to the plain sentence.
  const known = useRef<Set<string> | null>(null);
  const [arrived, setArrived] = useState('');
  useEffect(() => {
    if (!room.ready) return;
    const fresh = known.current ? room.people.filter((p) => !known.current!.has(p.id)) : room.people;
    known.current = new Set([...(known.current ?? []), ...room.people.map((p) => p.id)]);
    if (fresh.length) setArrived(firstName(fresh[fresh.length - 1].displayName));
  }, [room]);
  useEffect(() => {
    if (!arrived) return;
    const t = setTimeout(() => setArrived(''), 8000);
    return () => clearTimeout(t);
  }, [arrived]);

  const here = room.total + room.guests;
  const everHad = useRef(false);
  if (here > 0 || pub.guests.length > 0) everHad.current = true;
  const alone = !everHad.current;
  const typing = v.keyboard;
  const lost = pub.connection !== 'connected';
  const notYet = (yes?.people ?? []).filter((p) => !room.people.some((r) => r.id === p.id));

  const alert = error || (lost && pub.lostSeconds >= 8 ? 'The connection is weak. You can wait, or end the show and start again.' : pub.warning);
  const status = pub.micOff && pub.micReady ? 'Your mic is off'
    : lost ? (pub.connection === 'reconnecting' ? 'Reconnecting' : pub.connection === 'connecting' ? 'Connecting' : 'Not connected') : null;
  const drop: Drop | null = pub.drop ?? (live && noPicture?.ours ? OURS : null);
  const btn = 'top-action flex-none text-[#fff]';

  const faces = room.people.length > 0 || room.total > 0;

  return (
    <>
      <Stage
        mode={typing ? 'keyboard' : 'room'}
        hue={personHue(show.creator.username)}
        largest="room"
        focusY={0.3}
        media={
          <>
            {pub.picture}
            {!pub.picture && pub.pictureNote && (
              <p className="absolute inset-0 flex items-center justify-center px-8 text-center text-body text-secondary">{pub.pictureNote}</p>
            )}
          </>
        }
        top={
          <>
            <div className="flex min-h-[44px] items-center text-[#fff]">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                {live && <><LiveTag />{since > 0 && <OnAir since={since} />}</>}
              </div>
              <button type="button" onClick={pub.toggleMic} disabled={!pub.micReady} aria-pressed={pub.micOff} aria-label={pub.micOff ? 'Turn mic on' : 'Turn mic off'} className={`${btn} disabled:opacity-50`}>
                {pub.micOff ? <MicOff className="h-6 w-6" strokeWidth={1.9} /> : <Mic className="h-6 w-6" strokeWidth={1.9} />}
              </button>
              <button type="button" onClick={pub.flipCamera} disabled={!pub.cameraReady || pub.cameraOff || pub.flipping} aria-label="Switch camera" className={`${btn} disabled:opacity-50`}>
                <SwitchCamera className="h-6 w-6" strokeWidth={1.9} />
              </button>
              <button type="button" onClick={() => setSheet('more')} aria-label="More" className={btn}>
                <MoreHorizontal className="h-6 w-6" strokeWidth={1.9} />
              </button>
              <button type="button" onClick={() => setSheet('end')} className="q-btn q-btn-sm q-btn-video ml-1.5">End</button>
            </div>
            {live && <GiftMoment streamId={id} hostName={show.creator.displayName} isHost strip={faces && !typing && room.total < 10} compact={typing} onActive={setBigGift} originFor={(u) => 42 + 64 * Math.max(0, room.people.findIndex((p) => p.username === u))} />}
          </>
        }
        onPicture={(alert || status) && !drop && (
          <div className={faces && !typing ? 'pb-11' : ''}>
            {alert ? (
              <div role="alert" className="flex items-start gap-2 rounded-2xl bg-ink-900 py-3 pl-4 pr-1.5">
                <p className="min-w-0 flex-1 text-body text-primary">{alert}</p>
                {error && onRetry ? (
                  <button type="button" onClick={onRetry} className="q-btn q-btn-sm q-btn-quiet mr-1.5 flex-none">Try again</button>
                ) : (error || pub.warning) && !lost && (
                  <button type="button" onClick={error ? onDismissError : pub.dismissWarning} aria-label="Close" className="top-action -my-2.5 flex-none">
                    <X className="h-5 w-5" strokeWidth={1.9} />
                  </button>
                )}
              </div>
            ) : (
              <p role="status" className="inline-flex min-h-[34px] items-center rounded-full bg-[rgb(7_6_14/.58)] px-4 text-body font-semibold text-[#fff]">{status}</p>
            )}
          </div>
        )}
        edge={live && faces && !typing && <PeopleEdge people={room.people} total={room.total} onInvite={room.total < 10 ? share : undefined} />}
        apron={
          <div className="flex min-h-0 flex-1 flex-col" style={{ paddingBottom: typing ? 10 : 'max(12px, env(safe-area-inset-bottom, 0px))' }}>
            {alone ? (
              <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pt-5">
                <h1 className="t-h2">{live ? 'Your room is open. Start talking.' : 'Opening your room.'}</h1>
                {live && notYet.length > 0 && (
                  <ul aria-label="Said yes, not here yet" className="mt-4 flex gap-3">
                    {notYet.slice(0, 5).map((p) => (
                      <li key={p.id} className="w-[56px]">
                        <span className="flex justify-center opacity-45"><Face hueKey={p.username} name={p.displayName} src={p.avatarUrl} size={52} /></span>
                        <span className="mt-1.5 block truncate text-center text-label font-medium text-secondary">{firstName(p.displayName)}</span>
                        <span className="block text-center text-label text-tertiary">not yet</span>
                      </li>
                    ))}
                  </ul>
                )}
                {live && recording && <p className="mt-2 text-body text-secondary">Recording. Anyone late can watch from the start.</p>}
                <div className="mt-auto pt-3">
                  {live && <button type="button" onClick={share} className="q-btn q-btn-gold q-btn-lg w-full">{note || 'Send someone the link'}</button>}
                </div>
              </div>
            ) : !typing && (
              <div className={`flex-none ${faces ? 'pt-9' : 'pt-4'}`}>
                {arrived ? <p className="t-h2" role="status">{arrived} is here. Say hi.</p>
                  : here > 0 ? <RoomSentence room={room} hostName={show.creator.displayName} as="host" />
                    : pub.guests.length > 0 ? <p className="t-h2">{pub.guests.length === 1 ? `${firstName(pub.guests[0].name)} is` : `${pub.guests.length} guests are`} on camera with you.</p>
                      : <p className="t-h2">Nobody is here right now. Your room is still open.</p>}
              </div>
            )}
            {/* One chat for the whole show: it owns the connection, so it is hidden, never removed. */}
            {live && (
              <div className={alone ? 'hidden' : 'flex min-h-0 flex-1 flex-col'}>
                <RoomChat streamId={id} hostUsername={show.creator.username} className="min-h-0 flex-1 pt-1" />
                <div className="flex-none pt-2">
                  <RoomComposer streamId={id} hostName={show.creator.displayName} onHeart={() => tapHeart(id)} isHost />
                </div>
              </div>
            )}
            <p aria-live="polite" className="sr-only">{note}</p>
          </div>
        }
      />
      {live && (
        <div className="pointer-events-none fixed inset-0 z-[11] mx-auto max-w-[430px]">
          <HeartTapOverlay streamId={id} />
          <MoneyMomentLayer streamId={id} hold={bigGift} />
        </div>
      )}

      {drop && (
        <CameraDropped
          drop={drop}
          cameraOff={pub.cameraOff}
          live={live}
          startError={live ? '' : error}
          endsAt={noPicture?.endsAt ?? null}
          compact={typing}
          top={v.offsetTop}
          onFix={pub.fixCamera}
        />
      )}

      <GlassBottomSheet open={sheet === 'more'} onClose={() => setSheet(null)} title="Your room" maxHeight="80vh">
        {live && <MoneyMomentPrompts streamId={id} />}
        {live && <LiveStreamMetrics streamId={id} here={room.ready ? here : undefined} />}
        <div className="border-t border-hairline">
          <SwitchRow title="Camera" on={!pub.cameraOff} disabled={!pub.cameraReady} onToggle={pub.toggleCamera} />
          <Row title={note || 'Send the link'} onClick={share} />
          {guestsWork && live && <Row title="Bring people on camera" detail={pub.guests.length ? `${pub.guests.length} on camera with you` : 'Up to 3 people join you on video.'} onClick={() => setSheet('camera')} />}
          {/* In the app this opens the browser, and the phone then stops the camera. */}
          {live && !Capacitor.isNativePlatform() && <Row title="See it as a viewer" onClick={() => window.open(`/stream/${id}`, '_blank')} />}
        </div>
      </GlassBottomSheet>

      <GlassBottomSheet open={sheet === 'camera'} onClose={() => setSheet(null)} title="Bring people on camera" maxHeight="86vh">
        {error && <p role="alert" className="pb-3 text-body text-live">{error}</p>}
        {!suite.open ? (
          <>
            <p className="pb-4 text-body text-secondary">Invite up to {suite.maxGuests} people. Everyone in your show sees and hears them with you.</p>
            <button type="button" onClick={suite.start} aria-busy={suite.busy || undefined} className="q-btn q-btn-gold q-btn-lg w-full">{suite.busy ? 'Opening' : 'Choose people'}</button>
          </>
        ) : (
          <SuiteOpen streamId={id} suite={suite} people={room.people} />
        )}
      </GlassBottomSheet>

      <GlassBottomSheet open={sheet === 'end'} onClose={() => setSheet(null)} title="End your show?" locked={pub.ending}>
        <p className="pb-5 text-body text-secondary">
          {room.ready && here > 0 ? `${here === 1 ? '1 person is' : `${here} people are`} here. They'll see that it ended.` : 'You can start another one any time.'}
        </p>
        <div className="flex flex-wrap gap-3">
          <button type="button" onClick={() => setSheet(null)} className="q-btn q-btn-quiet q-btn-lg flex-1">Keep going</button>
          <button type="button" onClick={pub.end} aria-busy={pub.ending || undefined} className="q-btn q-btn-live q-btn-lg flex-1">{pub.ending ? 'Ending' : 'End show'}</button>
        </div>
      </GlassBottomSheet>
    </>
  );
}

function SuiteOpen({ streamId, suite, people }: { streamId: string; suite: SuiteActions; people: RoomPeople['people'] }) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <GuestPicker streamId={streamId} maxGuests={suite.maxGuests} people={people} />
      <div className="mt-5 border-t border-hairline pt-1">
        {!asking ? (
          <Row title="Send everyone off camera" danger onClick={() => setAsking(true)} />
        ) : (
          <div className="border-t border-hairline py-4">
            <p className="text-body text-secondary">Your guests leave the picture. Your show goes on.</p>
            <div className="mt-3 flex flex-wrap gap-3">
              <button type="button" onClick={() => setAsking(false)} className="q-btn q-btn-quiet flex-1">Keep them</button>
              <button type="button" onClick={() => { setAsking(false); suite.close(); }} className="q-btn q-btn-live flex-1">Send them off</button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
