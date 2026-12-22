import { useState, useCallback } from 'react';
import {
  useLocalParticipant,
  useRoomContext,
} from '@livekit/components-react';
import { Track, createLocalVideoTrack, facingModeFromLocalTrack } from 'livekit-client';
import { Mic, MicOff, SwitchCamera, Video, VideoOff } from 'lucide-react';

interface SuiteControlBarProps {
  role: 'host' | 'selected_guest';
  onLeave: () => void;
  suiteId: string;
  streamId: string;
}

export function SuiteControlBar({ role, onLeave, suiteId, streamId }: SuiteControlBarProps) {
  const { localParticipant } = useLocalParticipant();
  const room = useRoomContext();
  const [flipping, setFlipping] = useState(false);

  // Derive mic/cam state from actual LiveKit track state (not local-only)
  const micPub = localParticipant.getTrackPublication(Track.Source.Microphone);
  const camPub = localParticipant.getTrackPublication(Track.Source.Camera);
  const micEnabled = !micPub?.isMuted;
  const camEnabled = !camPub?.isMuted;

  const toggleMic = useCallback(async () => {
    try {
      await localParticipant.setMicrophoneEnabled(!micEnabled);
    } catch (err) {
      console.error('Failed to toggle mic:', err);
    }
  }, [localParticipant, micEnabled]);

  const toggleCam = useCallback(async () => {
    try {
      await localParticipant.setCameraEnabled(!camEnabled);
    } catch (err) {
      console.error('Failed to toggle camera:', err);
    }
  }, [localParticipant, camEnabled]);

  const flipCamera = useCallback(async () => {
    if (flipping) return;
    setFlipping(true);
    try {
      const cameraPub = localParticipant.getTrackPublication(Track.Source.Camera);
      if (!cameraPub?.track) return;

      const currentFacing = facingModeFromLocalTrack(cameraPub.track);
      const newFacing = currentFacing?.facingMode === 'environment' ? 'user' : 'environment';

      const newTrack = await createLocalVideoTrack({
        facingMode: newFacing,
        resolution: { width: 720, height: 1280, frameRate: 30 },
      });

      await localParticipant.publishTrack(newTrack, { name: 'camera' });
    } catch (err) {
      console.error('Failed to flip camera:', err);
    } finally {
      setFlipping(false);
    }
  }, [localParticipant, flipping]);

  const handleLeave = useCallback(async () => {
    if (role === 'host') {
      // Host ending suite
      try {
        const token = localStorage.getItem('token');
        await fetch(`${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001'}/api/streams/${streamId}/suite/end`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        });
      } catch {}
    }
    await room.disconnect();
    onLeave();
  }, [room, onLeave, role, streamId]);

  return (
    <div className="flex flex-none items-center gap-2.5 bg-ground px-4 pt-3" style={{ paddingBottom: 'max(12px, env(safe-area-inset-bottom, 0px))' }}>
      <ControlButton icon={micEnabled ? Mic : MicOff} on={micEnabled} onClick={toggleMic} label={micEnabled ? 'Mute' : 'Unmute'} />
      <ControlButton icon={camEnabled ? Video : VideoOff} on={camEnabled} onClick={toggleCam} label={camEnabled ? 'Turn camera off' : 'Turn camera on'} />
      <ControlButton icon={SwitchCamera} on onClick={flipCamera} label="Switch camera" disabled={flipping} />
      <button type="button" onClick={handleLeave} className="q-btn q-btn-live ml-auto">{role === 'host' ? 'End' : 'Leave'}</button>
    </div>
  );
}

/** Off is shown as a filled light button with a crossed icon, never by colour alone. */
function ControlButton({ icon: Icon, on, onClick, label, disabled }: {
  icon: typeof Mic; on: boolean; onClick: () => void; label: string; disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className={`flex h-12 w-12 flex-none items-center justify-center rounded-full active:opacity-60 disabled:opacity-50 ${on ? 'bg-ink-800 text-primary' : 'bg-[rgb(var(--fg))] text-ground'}`}
    >
      <Icon aria-hidden className="h-6 w-6" strokeWidth={1.9} />
    </button>
  );
}
