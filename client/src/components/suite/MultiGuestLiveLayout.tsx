import { useState, useEffect, useCallback, useRef } from 'react';
import {
  LiveKitRoom,
  VideoTrack,
  AudioTrack,
  useParticipants,
  useTracks,
  useRoomContext,
  useConnectionState,
  useLocalParticipant,
} from '@livekit/components-react';
import { Track, ConnectionState, RoomEvent, DisconnectReason, createLocalTracks } from 'livekit-client';
import { MicOff, VolumeX } from 'lucide-react';
import { Face } from '@/components/ui/Face';
import { SuiteControlBar } from './SuiteControlBar';
import { SuiteChatOverlay } from './SuiteChatOverlay';
import { SuiteNotice } from './SuiteInviteModal';

interface MultiGuestLiveLayoutProps {
  token: string;
  wsUrl: string;
  role: 'host' | 'selected_guest' | 'audience';
  onLeave: () => void;
  onReconnect: () => void;
  suiteId: string;
  streamId: string;
}

export default function MultiGuestLiveLayout({ token, wsUrl, role, onLeave, onReconnect, suiteId, streamId }: MultiGuestLiveLayoutProps) {
  const [roomReady, setRoomReady] = useState(false);
  const [roomError, setRoomError] = useState<string | null>(null);

  if (roomError) {
    return (
      <SuiteNotice
        title="Couldn't connect"
        detail={roomError}
        other={{ label: 'Leave', onClick: onLeave }}
        action={{ label: 'Try again', onClick: () => { setRoomError(null); onReconnect(); } }}
      />
    );
  }

  return (
    <LiveKitRoom
      token={token}
      serverUrl={wsUrl}
      connect={true}
      audio={false}
      video={false}
      onConnected={() => setRoomReady(true)}
      onDisconnected={() => setRoomReady(false)}
      onError={(err) => {
        console.error('[Suite] LiveKitRoom error:', err);
        setRoomError(err?.message || 'Check your connection and try again.');
      }}
    >
      {roomReady ? (
        <SuiteRoomInner role={role} onLeave={onLeave} onReconnect={onReconnect} suiteId={suiteId} streamId={streamId} />
      ) : (
        <ConnectingCover onLeave={onLeave} />
      )}
    </LiveKitRoom>
  );
}

function SuiteRoomInner({
  role,
  onLeave,
  onReconnect,
  suiteId,
  streamId,
}: {
  role: 'host' | 'selected_guest' | 'audience';
  onLeave: () => void;
  onReconnect: () => void;
  suiteId: string;
  streamId: string;
}) {
  const participants = useParticipants();
  const connectionState = useConnectionState();
  const room = useRoomContext();
  const { localParticipant } = useLocalParticipant();
  const [removedByHost, setRemovedByHost] = useState(false);
  const [disconnected, setDisconnected] = useState(false);
  // A connection that sits away from Connected for 20s straight (dead socket
  // after backgrounding, expired token) is treated as lost — the user gets
  // the Reconnect/Leave screen instead of an endless "Reconnecting..." banner
  // on a full-screen page with no tab bar and no way out.
  const [staleConn, setStaleConn] = useState(false);
  useEffect(() => {
    if (connectionState === ConnectionState.Connected) {
      setStaleConn(false);
      return;
    }
    const t = setTimeout(() => setStaleConn(true), 20000);
    return () => clearTimeout(t);
  }, [connectionState]);
  const [trackError, setTrackError] = useState<string | null>(null);
  const [tracksPublished, setTracksPublished] = useState(false);
  const [audioEnabled, setAudioEnabled] = useState(false);
  const publishedRef = useRef(false);

  // Resume audio context on user interaction (browser autoplay policy)
  const enableAudio = useCallback(() => {
    setAudioEnabled(true);
    document.querySelectorAll('audio, video').forEach((el: any) => {
      el.muted = false;
      el.play?.().catch(() => {});
    });
    if (typeof AudioContext !== 'undefined') {
      const ctx = new AudioContext();
      if (ctx.state === 'suspended') ctx.resume();
      ctx.close();
    }
  }, []);

  const tracks = useTracks(
    [
      { source: Track.Source.Camera, withPlaceholder: true },
      { source: Track.Source.Microphone, withPlaceholder: true },
    ],
    { onlySubscribed: false }
  );

  // Explicitly publish tracks after connecting (host + guest only)
  useEffect(() => {
    if (connectionState !== ConnectionState.Connected) return;
    if (role === 'audience') { setTracksPublished(true); return; }
    if (publishedRef.current) return;
    publishedRef.current = true;

    async function publishTracks() {
      let tracks: any[] = [];
      try {
        console.log('[Suite] Creating local tracks...');
        tracks = await createLocalTracks({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          video: { facingMode: 'user', resolution: { width: 720, height: 1280, frameRate: 24 } },
        });
      } catch (err: any) {
        console.error('[Suite] Track creation failed:', err);
        setTrackError(
          err.name === 'NotAllowedError'
            ? 'Allow the camera and microphone for this app, then join again.'
            : err.name === 'NotFoundError'
              ? 'No camera or microphone found.'
              : `The camera didn't start: ${err.message}`
        );
        return;
      }

      if (!tracks || tracks.length === 0) {
        setTrackError('Check your camera and microphone, then join again.');
        return;
      }

      try {
        for (const track of tracks) {
          await localParticipant.publishTrack(track);
          console.log(`[Suite] Published ${track.kind} track`);
        }
        setTracksPublished(true);
      } catch (err: any) {
        console.error('[Suite] Track publish failed:', err);
        setTrackError(`Your picture couldn't be sent: ${err.message}`);
      }
    }
    publishTracks();
  }, [connectionState, role, localParticipant]);

  // Listen for disconnect reason (removed by host vs network)
  useEffect(() => {
    const handleDisconnect = (reason?: DisconnectReason) => {
      if (reason === DisconnectReason.PARTICIPANT_REMOVED) {
        setRemovedByHost(true);
      } else {
        setDisconnected(true);
      }
    };
    room.on(RoomEvent.Disconnected, handleDisconnect);
    return () => { room.off(RoomEvent.Disconnected, handleDisconnect); };
  }, [room]);

  // Show track error screen
  if (trackError) {
    return <SuiteNotice title="No camera or microphone" detail={trackError} action={{ label: 'Back to the show', onClick: onLeave }} />;
  }

  // Show "removed by host" screen
  if (removedByHost) {
    return <SuiteNotice title="You're off camera" detail="The host ended your turn. You can keep watching." action={{ label: 'Back to the show', onClick: onLeave }} />;
  }

  // Show "disconnected" screen (also when the connection is stuck-stale)
  if (disconnected || staleConn || connectionState === ConnectionState.Disconnected) {
    return (
      <SuiteNotice
        title="Connection lost"
        detail="Check your connection and try again."
        other={{ label: 'Leave', onClick: onLeave }}
        action={{ label: 'Reconnect', onClick: onReconnect }}
      />
    );
  }

  // Group tracks by participant
  const participantTracks = new Map<string, { name?: string; video?: any; audio?: any; metadata?: any }>();
  for (const track of tracks) {
    const identity = track.participant.identity;
    if (!participantTracks.has(identity)) {
      participantTracks.set(identity, { name: track.participant.name, metadata: track.participant.metadata });
    }
    const entry = participantTracks.get(identity)!;
    if (track.source === Track.Source.Camera) entry.video = track;
    if (track.source === Track.Source.Microphone) entry.audio = track;
  }

  // Separate host from guests
  let hostEntry: { identity: string; name?: string; video?: any; audio?: any } | null = null;
  const guestEntries: { identity: string; name?: string; video?: any; audio?: any }[] = [];

  for (const [identity, data] of participantTracks) {
    let participantRole = 'selected_guest';
    try {
      const meta = JSON.parse(data.metadata || '{}');
      participantRole = meta.role || 'selected_guest';
    } catch {}

    if (participantRole === 'host') {
      hostEntry = { identity, ...data };
    } else {
      guestEntries.push({ identity, ...data });
    }
  }

  const totalOnScreen = (hostEntry ? 1 : 0) + guestEntries.length;

  return (
    <div className="fixed inset-0 z-10 mx-auto flex max-w-[430px] flex-col bg-ground text-primary">
      {/* The people on camera */}
      <div className="relative min-h-0 flex-1 overflow-hidden rounded-b-[28px] bg-ink-900">
        {totalOnScreen === 0 && (
          <p className="absolute inset-0 flex items-center justify-center text-body text-secondary">Nobody is on camera yet.</p>
        )}

        {/* Layout: 1 person = full screen, 2 = split, 3 = 1 big + 2 small, 4 = 2x2 grid */}
        {totalOnScreen === 1 && (
          <div className="absolute inset-0">
            <ParticipantTile
              entry={hostEntry || guestEntries[0]}
              isHost={!!hostEntry}
              className="w-full h-full"
            />
          </div>
        )}

        {totalOnScreen === 2 && (
          <div className="absolute inset-0 flex flex-col gap-0.5">
            {hostEntry && (
              <ParticipantTile
                entry={hostEntry}
                isHost={true}
                className="w-full h-1/2"
              />
            )}
            {guestEntries.slice(0, hostEntry ? 1 : 2).map((entry, i) => (
              <ParticipantTile
                key={entry.identity}
                entry={entry}
                isHost={false}
                className="w-full h-1/2"
              />
            ))}
          </div>
        )}

        {totalOnScreen === 3 && (
          <div className="absolute inset-0 flex flex-col gap-0.5">
            {/* Host gets 60% height */}
            {hostEntry && (
              <ParticipantTile
                entry={hostEntry}
                isHost={true}
                className="w-full"
                style={{ height: '60%' }}
              />
            )}
            {/* Guests share remaining 40% */}
            <div className="flex gap-0.5" style={{ height: hostEntry ? '40%' : '100%' }}>
              {guestEntries.slice(0, 2).map((entry) => (
                <ParticipantTile
                  key={entry.identity}
                  entry={entry}
                  isHost={false}
                  className="w-1/2 h-full"
                />
              ))}
            </div>
          </div>
        )}

        {totalOnScreen >= 4 && (
          <div className="absolute inset-0 grid grid-cols-2 grid-rows-2 gap-0.5">
            {hostEntry && (
              <ParticipantTile
                entry={hostEntry}
                isHost={true}
                className="w-full h-full"
              />
            )}
            {guestEntries.slice(0, 3).map((entry) => (
              <ParticipantTile
                key={entry.identity}
                entry={entry}
                isHost={false}
                className="w-full h-full"
              />
            ))}
          </div>
        )}

        <div className="scrim-top" />
        <div className="absolute inset-x-4 z-30 flex min-h-[44px] items-center justify-between text-[#fff]" style={{ top: 'calc(env(safe-area-inset-top, 0px) + 7px)' }}>
          <p role="status" className="t-name tabular-nums">
            {connectionState === ConnectionState.Connecting ? 'Connecting' : connectionState !== ConnectionState.Connected ? 'Reconnecting' : `${totalOnScreen} on camera`}
          </p>
          {/* Browsers keep sound off until the first tap. */}
          {!audioEnabled && totalOnScreen > 1 && (
            <button type="button" onClick={enableAudio} className="q-btn q-btn-video">
              <VolumeX aria-hidden className="h-6 w-6" strokeWidth={1.9} /> Tap for sound
            </button>
          )}
        </div>
      </div>

      <SuiteChatOverlay suiteId={suiteId} />

      {role !== 'audience' ? (
        <SuiteControlBar role={role} onLeave={onLeave} suiteId={suiteId} streamId={streamId} />
      ) : (
        <div className="flex-none px-4 pt-3" style={{ paddingBottom: 'max(12px, env(safe-area-inset-bottom, 0px))' }}>
          <button type="button" onClick={onLeave} className="q-btn q-btn-quiet w-full">Leave</button>
        </div>
      )}
    </div>
  );
}

function isTrackReady(trackRef: any): boolean {
  if (!trackRef) return false;
  // Must have a real publication with a real track (not a placeholder)
  if (!trackRef.publication) return false;
  if (!trackRef.publication.track) return false;
  // Check it's not a placeholder
  if (trackRef.publication.track.mediaStreamTrack?.readyState === 'ended') return false;
  return true;
}

function ParticipantTile({
  entry,
  isHost,
  className = '',
  style,
}: {
  entry: { identity: string; name?: string; video?: any; audio?: any };
  isHost: boolean;
  className?: string;
  style?: React.CSSProperties;
}) {
  const hasVideo = isTrackReady(entry.video);
  const hasAudio = isTrackReady(entry.audio);

  const name = entry.name || entry.identity;

  return (
    <div className={`relative overflow-hidden bg-ink-900 ${className}`} style={style}>
      {hasVideo ? (
        <VideoTrack trackRef={entry.video} className="h-full w-full object-cover" />
      ) : (
        <div className="flex h-full w-full items-center justify-center"><Face name={name} size={52} /></div>
      )}
      {hasAudio && <AudioTrack trackRef={entry.audio} />}

      <div className="pointer-events-none absolute bottom-3 left-3 right-3 z-10 flex">
        <span className="flex min-w-0 items-center gap-1.5 rounded-full bg-[rgb(7_6_14/.58)] px-3 py-1 text-[#fff]">
          <span className="truncate text-body font-[650]">{name}</span>
          {isHost && <span className="flex-none text-label">Host</span>}
          {!hasAudio && <MicOff aria-label="Muted" className="h-4 w-4 flex-none" strokeWidth={2.2} />}
        </span>
      </div>
    </div>
  );
}

// Full-screen connect cover. The Suite hides the tab bar, so if the initial
// connect hangs (cold network, expired token) the user would be sealed in a
// spinner — after 6s a Leave button appears so there is always a way out.
function ConnectingCover({ onLeave }: { onLeave: () => void }) {
  const [showLeave, setShowLeave] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setShowLeave(true), 6000);
    return () => clearTimeout(t);
  }, []);
  return <SuiteNotice title="Connecting" other={showLeave ? { label: 'Leave', onClick: onLeave } : undefined} />;
}
