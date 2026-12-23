import { useState } from 'react';
import { useLocalParticipant } from '@livekit/components-react';
import type { LocalVideoTrack } from 'livekit-client';
import { Mic, MicOff, SwitchCamera, Video, VideoOff } from 'lucide-react';

export type Facing = 'user' | 'environment';
export const cameraOptions = (facingMode: Facing) => ({ facingMode, resolution: { width: 720, height: 1280, frameRate: 24 } });

interface SuiteControlBarProps {
  facing: Facing;
  onFacing: (f: Facing) => void;
  onLeave: () => void;
}

/** A guest's own mic, camera and way out. */
export function SuiteControlBar({ facing, onFacing, onLeave }: SuiteControlBarProps) {
  const { localParticipant, isMicrophoneEnabled, isCameraEnabled, cameraTrack } = useLocalParticipant();
  const [flipping, setFlipping] = useState(false);

  const failed = (what: string) => (err: unknown) => console.error(`[Suite] ${what} failed:`, err);
  const toggleMic = () => localParticipant.setMicrophoneEnabled(!isMicrophoneEnabled).catch(failed('mic'));
  const toggleCam = () => localParticipant.setCameraEnabled(!isCameraEnabled).catch(failed('camera'));

  // The same track starts again on the other camera. A phone can run only one
  // at a time, and a second track would leave the first on the show.
  async function flipCamera() {
    const track = cameraTrack?.track as LocalVideoTrack | undefined;
    if (!track || flipping) return;
    setFlipping(true);
    const next: Facing = facing === 'user' ? 'environment' : 'user';
    try {
      await track.restartTrack(cameraOptions(next));
      onFacing(next);
    } catch (err) {
      failed('camera switch')(err);
      await track.restartTrack(cameraOptions(facing)).catch(failed('camera restart'));
    } finally {
      setFlipping(false);
    }
  }

  return (
    <div className="flex flex-none items-center gap-2.5 pt-3">
      <ControlButton icon={isMicrophoneEnabled ? Mic : MicOff} on={isMicrophoneEnabled} onClick={toggleMic} label={isMicrophoneEnabled ? 'Turn mic off' : 'Turn mic on'} />
      <ControlButton icon={isCameraEnabled ? Video : VideoOff} on={isCameraEnabled} onClick={toggleCam} label={isCameraEnabled ? 'Turn camera off' : 'Turn camera on'} />
      <ControlButton icon={SwitchCamera} on onClick={flipCamera} label="Switch camera" disabled={flipping || !isCameraEnabled} />
      <button type="button" onClick={onLeave} className="q-btn q-btn-live ml-auto">Leave</button>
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
