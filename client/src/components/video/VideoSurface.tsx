import { useEffect, useRef, useState } from 'react';
import MuxPlayer from '@mux/mux-player-react';

/** What the viewer sees right now. `blocked`: the phone will not start video without a tap. */
export type VideoState = 'loading' | 'playing' | 'stalled' | 'blocked' | 'failed';

interface VideoSurfaceProps {
  playbackId: string | null;
  streamId?: string;
  streamStatus: string;
  creatorName: string;
  title: string;
  viewerUserId?: string;
  isLive?: boolean;
  onState?: (s: VideoState) => void;
  /** Landscape footage is shown whole, on the ground colour. Told once per source. */
  onLandscape?: (landscape: boolean) => void;
}

/** The real <video> inside the player, or the player itself, which answers to the same calls. */
export function roomVideo(): HTMLVideoElement | null {
  const player = document.querySelector('mux-player') as any;
  return player?.media?.nativeEl ?? player?.shadowRoot?.querySelector('video') ?? player ?? document.querySelector('video');
}

/**
 * The live picture, and only the picture: no player buttons on the person.
 * Fills its box. The room draws the sound button, the words and the still.
 */
export function VideoSurface({ playbackId, creatorName, title, viewerUserId, isLive, onState, onLandscape }: VideoSurfaceProps) {
  const [landscape, setLandscape] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const state = useRef<VideoState>('loading');
  const say = useRef(onState);
  say.current = onState;
  const set = (s: VideoState) => {
    if (state.current === s) return;
    state.current = s;
    say.current?.(s);
  };

  useEffect(() => { state.current = 'loading'; say.current?.('loading'); }, [playbackId]);

  // Coming back to the app: the phone paused the picture, so start it again.
  useEffect(() => {
    if (!playbackId) return;
    const wake = () => {
      if (document.hidden) return;
      const v = roomVideo();
      if (v?.paused) v.play()?.catch(() => set('blocked'));
    };
    // Low power mode refuses autoplay without an error. Notice it ourselves.
    const t = setTimeout(() => {
      const v = roomVideo();
      if (v && v.paused && v.readyState >= 2 && !document.hidden) set('blocked');
    }, 3000);
    document.addEventListener('visibilitychange', wake);
    return () => { clearTimeout(t); document.removeEventListener('visibilitychange', wake); };
  }, [playbackId, attempt]);

  // A live picture that failed is usually a host changing networks: try again.
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (retry.current) clearTimeout(retry.current); }, []);

  if (!playbackId) return <div className="h-full w-full bg-ink-900" />;

  return (
    <MuxPlayer
      key={`${playbackId}-${attempt}`}
      playbackId={playbackId}
      streamType={isLive ? 'live' : 'on-demand'}
      metadata={{ video_id: playbackId, video_title: title, viewer_user_id: viewerUserId || 'anonymous' }}
      title={`${creatorName}, live`}
      autoPlay="muted"
      playsInline
      nohotkeys
      {...(isLive ? { targetLiveWindow: 6 } : {})}
      onLoadedMetadata={() => {
        const v = roomVideo();
        if (!v?.videoWidth) return;
        const wide = v.videoWidth > v.videoHeight;
        setLandscape(wide);
        onLandscape?.(wide);
      }}
      onPlaying={() => set('playing')}
      onTimeUpdate={() => { if (!roomVideo()?.paused) set('playing'); }}
      onWaiting={() => { if (state.current === 'playing') set('stalled'); }}
      onPause={() => { if (!document.hidden && state.current === 'playing') set('blocked'); }}
      onError={() => {
        set('failed');
        if (!isLive || retry.current) return;
        retry.current = setTimeout(() => { retry.current = null; setAttempt((n) => n + 1); }, 8000);
      }}
      style={{
        width: '100%', height: '100%', display: 'block',
        '--controls': 'none', '--dialog': 'none', '--loading-indicator': 'none',
        '--media-object-fit': landscape ? 'contain' : 'cover',
        '--media-object-position': 'center',
        '--media-background-color': 'transparent',
      } as any}
    />
  );
}
