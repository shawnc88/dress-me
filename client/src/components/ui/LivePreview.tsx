import { useEffect, useRef, useState } from 'react';
import type HlsPlayer from 'hls.js';

const RETRY_MS = 800;
const STALLED_MS = 1000; // back to the photo
const LOST_MS = 3500; // give up on the picture

function savesData(): boolean {
  const c = (navigator as any).connection;
  return !!c?.saveData || /2g/.test(c?.effectiveType || '') || window.matchMedia('(prefers-reduced-data: reduce)').matches;
}

/** iPhone and Safari play HLS themselves. Android says it does, badly. */
function playsHlsNatively(video: HTMLVideoElement): boolean {
  return !!video.canPlayType('application/vnd.apple.mpegurl') && !/android/i.test(navigator.userAgent);
}

/** The letter for someone with no photo. Skips a leading emoji or symbol. */
function initialOf(name: string): string {
  return (name.match(/[\p{L}\p{N}]/u)?.[0] ?? [...name.trim()][0] ?? '').toUpperCase();
}

export function LiveLabel() {
  return <span className="rounded bg-live px-2 py-1 text-micro text-paper">LIVE</span>;
}

interface LivePreviewProps {
  /** Null = not known yet, or this person may not watch: photo only. */
  url: string | null;
  name: string;
  photo: string | null;
  onFirstFrame: () => void;
  /** No picture is coming (refused, data saver, unsupported). */
  onNoVideo: () => void;
  /** It was playing and stopped: the live may be over. */
  onLost: () => void;
}

/**
 * The creator's live picture, silent, over their photo. A bare <video> and not
 * the room's MuxPlayer: that one reports a view to Mux for every play, and
 * other screens look for it on the page by tag to change its sound.
 */
export function LivePreview({ url, name, photo, onFirstFrame, onNoVideo, onLost }: LivePreviewProps) {
  const ref = useRef<HTMLVideoElement>(null);
  const [visible, setVisible] = useState(false);
  const [photoBroken, setPhotoBroken] = useState(false);
  const on = useRef({ onFirstFrame, onNoVideo, onLost });
  on.current = { onFirstFrame, onNoVideo, onLost };

  useEffect(() => {
    const video = ref.current;
    if (!url || !video) return;
    if (savesData()) { on.current.onNoVideo(); return; }

    let over = false;
    let started = false;
    let hls: HlsPlayer | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let watch: ReturnType<typeof setInterval> | undefined;

    function unload() {
      hls?.destroy();
      hls = null;
      video!.pause();
      video!.removeAttribute('src');
      video!.load();
    }
    function stop() {
      if (over) return;
      over = true;
      clearTimeout(retry);
      clearInterval(watch);
      video!.removeEventListener('error', failed);
      video!.removeEventListener('ended', lost);
      video!.removeEventListener('volumechange', staySilent);
      video!.removeEventListener('resize', frame);
      document.removeEventListener('visibilitychange', onVisibility);
      setVisible(false);
      unload();
    }
    function refuse() { if (over) return; stop(); on.current.onNoVideo(); }
    function lost() { if (over) return; stop(); on.current.onLost(); }
    // Just after going live the stream may not be ready to play yet.
    function failed() {
      if (over) return;
      if (started) { lost(); return; }
      clearTimeout(retry);
      retry = setTimeout(() => { unload(); load(); }, RETRY_MS);
    }
    function staySilent() { if (!video!.muted) video!.muted = true; }
    function onVisibility() { if (document.hidden) stop(); }
    // An upright camera picture keeps the face: crop the bottom, not the top.
    function frame() {
      video!.style.objectPosition = video!.videoHeight > video!.videoWidth ? '50% 15%' : '50% 50%';
    }
    function play() {
      video!.play().catch((err) => { if (err?.name === 'NotAllowedError') refuse(); });
    }
    function firstFrame() {
      if (over || started) return;
      started = true;
      frame();
      setVisible(true);
      on.current.onFirstFrame();
      // A picture that stops moving is worse than the photo.
      let at = video!.currentTime;
      let movedAt = Date.now();
      watch = setInterval(() => {
        if (video!.currentTime !== at) { at = video!.currentTime; movedAt = Date.now(); }
        const still = Date.now() - movedAt;
        if (still > LOST_MS) lost();
        else setVisible(still < STALLED_MS);
      }, 250);
    }
    function load() {
      if (over) return;
      if (playsHlsNatively(video!)) {
        video!.src = url!;
        play();
        return;
      }
      import('hls.js').then(({ default: Hls }) => {
        if (over) return;
        if (!Hls.isSupported()) { refuse(); return; }
        hls = new Hls({ capLevelToPlayerSize: true, abrEwmaDefaultEstimate: 1_500_000, maxBufferLength: 6, backBufferLength: 0 });
        hls.on(Hls.Events.ERROR, (_e, data) => { if (data.fatal) failed(); });
        hls.on(Hls.Events.MANIFEST_PARSED, play);
        hls.loadSource(url!);
        hls.attachMedia(video!);
      }).catch(refuse);
    }

    // Set before any source: React does not write `muted` to the element.
    video.muted = true;
    video.defaultMuted = true;
    video.addEventListener('error', failed);
    video.addEventListener('ended', lost);
    video.addEventListener('volumechange', staySilent);
    video.addEventListener('resize', frame);
    document.addEventListener('visibilitychange', onVisibility);
    if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(firstFrame);
    else video.addEventListener('timeupdate', firstFrame, { once: true });
    load();
    return stop;
  }, [url]);

  return (
    <span className="relative block aspect-[4/3] max-h-[38vh] w-full overflow-hidden bg-ink-700" aria-hidden>
      {photo && !photoBroken ? (
        <img
          src={photo}
          alt=""
          draggable={false}
          onError={() => setPhotoBroken(true)}
          className="absolute inset-0 h-full w-full object-cover object-[50%_15%]"
        />
      ) : (
        // Set as a poster: one letter filling the frame, cut off by its edge.
        <span className="absolute -bottom-[0.16em] right-3 font-display text-[min(46vh,20rem)] font-extrabold leading-[0.8] tracking-tighter text-white/20">
          {initialOf(name)}
        </span>
      )}
      <video
        ref={ref}
        muted
        playsInline
        disableRemotePlayback
        disablePictureInPicture
        tabIndex={-1}
        className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-200 ${visible ? 'opacity-100' : 'opacity-0'}`}
      />
      <span className="absolute left-3 top-3 flex"><LiveLabel /></span>
    </span>
  );
}
