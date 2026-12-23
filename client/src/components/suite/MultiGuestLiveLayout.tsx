import { useEffect, useRef, useState } from 'react';
import {
  LiveKitRoom, RoomAudioRenderer, useAudioPlayback, useConnectionState, useLocalParticipant,
} from '@livekit/components-react';
import { ConnectionState, createLocalTracks, DisconnectReason } from 'livekit-client';
import { VolumeX } from 'lucide-react';
import { RoomChat } from '@/components/chat/RoomChat';
import { RoomComposer } from '@/components/chat/RoomComposer';
import { Stage } from '@/components/stage/Stage';
import { tapHeart } from '@/components/ui/HeartTapOverlay';
import { useVisibleHeight } from '@/hooks/useVisibleHeight';
import { inOrder, OnCameraTiles, personFrom, useOthersOnCamera } from './OnCamera';
import { cameraOptions, SuiteControlBar, type Facing } from './SuiteControlBar';
import { SuiteNotice } from './SuiteInviteModal';

/** Why a guest is no longer on camera. `lost` can come back; the rest cannot. */
export type OffCamera = 'left' | 'removed' | 'over' | 'no-host' | 'elsewhere' | 'lost' | 'no-camera';

interface GuestRoomProps {
  streamId: string;
  token: string;
  wsUrl: string;
  host: { username: string; displayName: string };
  onOff: (why: OffCamera) => void;
}

/** A guest's screen: they are in the host's own broadcast room. */
export default function GuestRoom({ streamId, token, wsUrl, host, onOff }: GuestRoomProps) {
  return (
    <LiveKitRoom
      token={token}
      serverUrl={wsUrl}
      connect
      audio={false}
      video={false}
      onDisconnected={(reason) => {
        if (reason === DisconnectReason.CLIENT_INITIATED) return; // we did that
        onOff(reason === DisconnectReason.PARTICIPANT_REMOVED ? 'removed'
          : reason === DisconnectReason.ROOM_DELETED || reason === DisconnectReason.ROOM_CLOSED ? 'over'
            : reason === DisconnectReason.DUPLICATE_IDENTITY ? 'elsewhere' : 'lost');
      }}
      onError={(err) => { console.error('[Suite] LiveKit error:', err); }}
    >
      <RoomAudioRenderer />
      <OnAir streamId={streamId} host={host} onOff={onOff} />
    </LiveKitRoom>
  );
}

/** Off after this long without the host, or without a connection. */
const NO_HOST_MS = 60_000;
const NO_CONNECTION_MS = 20_000;

function OnAir({ streamId, host, onOff }: Pick<GuestRoomProps, 'streamId' | 'host' | 'onOff'>) {
  const connection = useConnectionState();
  const connected = connection === ConnectionState.Connected;
  const { localParticipant } = useLocalParticipant();
  const others = useOthersOnCamera();
  const { canPlayAudio, startAudio } = useAudioPlayback();
  const v = useVisibleHeight();
  const [facing, setFacing] = useState<Facing>('user');
  const [everConnected, setEverConnected] = useState(false);
  const off = useRef(onOff);
  off.current = onOff;

  useEffect(() => {
    if (connected) { setEverConnected(true); return; }
    const t = setTimeout(() => off.current('lost'), NO_CONNECTION_MS);
    return () => clearTimeout(t);
  }, [connected]);

  const hostHere = others.some((p) => p.host);
  useEffect(() => {
    if (hostHere || !everConnected) return;
    const t = setTimeout(() => off.current('no-host'), NO_HOST_MS);
    return () => clearTimeout(t);
  }, [hostHere, everConnected]);

  const published = useRef(false);
  useEffect(() => {
    if (!connected || published.current) return;
    published.current = true;
    (async () => {
      const tracks = await createLocalTracks({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: cameraOptions('user'),
      });
      for (const track of tracks) await localParticipant.publishTrack(track);
    })().catch((err) => {
      console.error('[Suite] Could not send the picture:', err);
      off.current('no-camera');
    });
  }, [connected, localParticipant]);

  if (!everConnected) return <SuiteNotice title="Connecting" other={{ label: 'Leave', onClick: () => onOff('left') }} />;

  const people = inOrder([...others, personFrom(localParticipant)]);
  const typing = v.keyboard;
  return (
    <Stage
      mode={typing ? 'keyboard' : 'room'}
      largest="room"
      focusY={0.3}
      media={<OnCameraTiles people={people} me={{ id: localParticipant.identity, mirror: facing === 'user' }} />}
      top={
        <div className="flex min-h-[44px] items-center justify-between gap-3 text-[#fff]">
          <p role="status" className="t-name">{connected ? "You're on camera" : 'Reconnecting'}</p>
          {!canPlayAudio && (
            <button type="button" onClick={() => { startAudio().catch(() => {}); }} className="q-btn q-btn-video">
              <VolumeX aria-hidden className="h-6 w-6" strokeWidth={1.9} /> Tap for sound
            </button>
          )}
        </div>
      }
      apron={
        <div className="flex min-h-0 flex-1 flex-col" style={{ paddingBottom: typing ? 10 : 'max(12px, env(safe-area-inset-bottom, 0px))' }}>
          <RoomChat streamId={streamId} hostUsername={host.username} className="min-h-0 flex-1" />
          <div className="flex-none pt-2"><RoomComposer streamId={streamId} hostName={host.displayName} onHeart={() => tapHeart(streamId)} /></div>
          {!typing && <SuiteControlBar facing={facing} onFacing={setFacing} onLeave={() => onOff('left')} />}
        </div>
      }
    />
  );
}
