import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { useTracks, VideoTrack, type TrackReference } from '@livekit/components-react';
import { ParticipantKind, Track, type Participant } from 'livekit-client';
import { MicOff } from 'lucide-react';
import { Face } from '@/components/ui/Face';

// Everyone on camera, drawn the same way in three places: the picture viewers
// get (pages/egress), the host's own screen and a guest's screen.

export interface OnCameraPerson {
  id: string;
  name: string;
  host: boolean;
  joinedAt: number;
  micOff: boolean;
  /** Missing while their camera is off or still starting. */
  camera?: TrackReference;
}

function roleOf(p: Participant): string {
  try { return JSON.parse(p.metadata || '{}').role ?? ''; } catch { return ''; }
}

export function personFrom(p: Participant): OnCameraPerson {
  // Flipping the camera can leave two for a moment: the newest one is it.
  const pub = Array.from(p.videoTrackPublications.values()).filter((t) => t.source === Track.Source.Camera && t.track && !t.isMuted).pop();
  return {
    id: p.identity,
    name: p.name || 'Guest',
    host: roleOf(p) === 'host',
    joinedAt: p.joinedAt?.getTime() ?? Number.MAX_SAFE_INTEGER,
    micOff: !p.isMicrophoneEnabled,
    camera: pub && { participant: p, publication: pub, source: Track.Source.Camera },
  };
}

/** Host first, then in the order they came. */
export const inOrder = (people: OnCameraPerson[]) =>
  [...people].sort((a, b) => Number(b.host) - Number(a.host) || a.joinedAt - b.joinedAt);

/** The other people in the room who are sending something. */
export function useOthersOnCamera(): OnCameraPerson[] {
  // Read for its updates: it redraws on every join, leave, mute and new track.
  const tracks = useTracks([Track.Source.Camera, Track.Source.Microphone], { onlySubscribed: false });
  const people = new Map<string, Participant>();
  for (const { participant: p } of tracks) {
    if (!p.isLocal && p.kind === ParticipantKind.STANDARD) people.set(p.identity, p);
  }
  return inOrder(Array.from(people.values(), personFrom));
}

/** Left, top, width and height in percent, for 1 to 4 people. */
const PLACES: number[][][] = [
  [[0, 0, 100, 100]],
  [[0, 0, 100, 50], [0, 50, 100, 50]],
  [[0, 0, 100, 50], [0, 50, 50, 50], [50, 50, 50, 50]],
  [[0, 0, 50, 50], [50, 0, 50, 50], [0, 50, 50, 50], [50, 50, 50, 50]],
];

interface TilesProps {
  people: OnCameraPerson[];
  /** Your own tile: draw this instead (the host's preview), or mirror it. */
  me?: { id: string; picture?: ReactNode; mirror?: boolean };
  /** For the outgoing picture: a lone tall camera is shown whole, and sizes suit 720 lines. */
  broadcast?: boolean;
}

/** Fills its box, which must be positioned. */
export function OnCameraTiles({ people, me, broadcast }: TilesProps) {
  const shown = people.slice(0, 4);
  const many = shown.length > 1;
  return (
    <>
      {shown.map((p, i) => {
        const [left, top, width, height] = PLACES[shown.length - 1][i];
        const mine = p.id === me?.id;
        const ownPicture = mine ? me?.picture : undefined;
        return (
          <div
            key={mine ? 'me' : p.id}
            data-tile={p.host ? 'host' : 'guest'}
            className="absolute overflow-hidden"
            style={{ left: `${left}%`, top: `${top}%`, width: `${width}%`, height: `${height}%`, padding: many ? 1 : 0 }}
          >
            <div className={`relative h-full w-full overflow-hidden ${broadcast && !many ? '' : 'bg-ink-900'}`}>
              {ownPicture ?? (p.camera ? (
                <Camera camera={p.camera} whole={!!broadcast && !many} many={many} mirror={mine && !!me?.mirror} />
              ) : (
                // Not at once: a camera being switched is away for a moment.
                <span className="absolute inset-0 flex items-center justify-center" style={{ animation: 'stageFade 160ms linear 1s both' }}>
                  <span style={{ transform: `scale(${broadcast ? 2 : 1.3})` }}><Face name={p.name} size={52} /></span>
                </span>
              ))}
              {many && (
                // Beside the line between the rows: the top and bottom of the
                // picture are under the show's own header and faces.
                <span
                  className={`absolute left-2 flex max-w-[calc(100%-16px)] items-center gap-1 rounded-full bg-[rgb(7_6_14/.58)] px-2.5 py-0.5 text-[#fff] ${top === 0 ? 'bottom-2' : 'top-2'}`}
                  style={broadcast ? { fontSize: 20, lineHeight: '27px' } : { fontSize: 15, lineHeight: '20px' }}
                >
                  <span className="truncate font-semibold">{mine ? 'You' : p.name}</span>
                  {p.micOff && !broadcast && <MicOff aria-label="Mic off" className="h-4 w-4 flex-none" strokeWidth={2.2} />}
                </span>
              )}
            </div>
          </div>
        );
      })}
    </>
  );
}

function Camera({ camera, whole, many, mirror }: { camera: TrackReference; whole: boolean; many: boolean; mirror: boolean }) {
  const [el, setEl] = useState<HTMLVideoElement | null>(null);
  const [wide, setWide] = useState(false);
  useEffect(() => {
    if (!el || !whole) return;
    const read = () => setWide(el.videoWidth > el.videoHeight);
    read();
    el.addEventListener('resize', read);
    el.addEventListener('loadedmetadata', read);
    return () => { el.removeEventListener('resize', read); el.removeEventListener('loadedmetadata', read); };
  }, [el, whole]);
  // Inline, because LiveKit's own style sheet has rules for the same element.
  const style: CSSProperties = {
    width: '100%', height: '100%', backgroundColor: 'transparent',
    objectFit: whole && !wide ? 'contain' : 'cover',
    objectPosition: many ? '50% 30%' : '50% 50%', // a face sits above the middle
    transform: mirror ? 'scaleX(-1)' : 'none',
  };
  return <VideoTrack ref={setEl} trackRef={camera} style={style} />;
}
